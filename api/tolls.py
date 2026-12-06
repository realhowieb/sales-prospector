"""Tolls in Miles: toll charges, parking, toll-violation notices and parking tickets, with due dates.

The rep logs what they owe (or snaps a photo of a notice and `read_notice` fills it in). Unpaid ones with a due date
get a reminder email three days before and again once overdue, from the daily email job (`send_reminders`), so a
$7 toll doesn't turn into a $100 penalty. Paid business tolls and parking count as driving expenses in Miles' tax
summary (`deductible`); fines and late fees don't, because the IRS doesn't allow deducting them.
Stored in Supabase (migrations/037_miles_tolls.sql), service key only. The TollGuard desktop app is separate and
stays for drivers and fleets.
"""
from __future__ import annotations

import html
import logging
from datetime import date, datetime, timedelta, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

log = logging.getLogger("tolls")

KINDS = {"toll": "Toll", "parking": "Parking", "violation": "Toll violation notice", "ticket": "Parking ticket"}
STATUSES = ["unpaid", "paid", "disputed", "dismissed"]
REMIND_DAYS = 3
MILES_URL = "https://miles.hsfinest.com"
TOLL_FIELDS = "id,kind,occurred_on,agency,plate,notice_no,amount,penalty,due_on,status,paid_on,business,note,created_at"


def _d(v) -> date | None:
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _money(v) -> float:
    try:
        return round(float(v or 0), 2)
    except (TypeError, ValueError):
        return 0.0


# --------------------------------------------------------------------------- #
# Pure logic
# --------------------------------------------------------------------------- #
def clean_toll(body: dict, today: date | None = None) -> dict:
    today = today or date.today()
    kind = body.get("kind") if body.get("kind") in KINDS else "toll"
    amount = _money(body.get("amount"))
    if not 0 < amount <= 100_000:
        raise HTTPException(422, "Amount should be more than $0.")
    penalty = _money(body.get("penalty"))
    if penalty < 0 or penalty > amount:
        raise HTTPException(422, "The late fee or fine is part of the amount, so it can't be more than the amount.")
    status = body.get("status") if body.get("status") in STATUSES else "unpaid"
    paid_on = _d(body.get("paid_on"))
    if status == "paid" and not paid_on:
        paid_on = today
    if status != "paid":
        paid_on = None
    due = _d(body.get("due_on"))
    return {"kind": kind, "occurred_on": (_d(body.get("occurred_on")) or today).isoformat(),
            "agency": str(body.get("agency") or "").strip()[:120] or None, "plate": str(body.get("plate") or "").strip().upper()[:20] or None,
            "notice_no": str(body.get("notice_no") or "").strip()[:60] or None, "amount": amount, "penalty": penalty,
            "due_on": due.isoformat() if due else None, "status": status, "paid_on": paid_on.isoformat() if paid_on else None,
            "business": bool(body.get("business", True)), "note": str(body.get("note") or "").strip()[:300] or None}


def deductible(t: dict) -> float:
    """What a paid toll adds to the tax summary: business tolls and parking, minus any fine or late fee.
    Parking tickets are fines, so they never count."""
    if t.get("status") != "paid" or not t.get("business") or t.get("kind") == "ticket":
        return 0.0
    return round(max(_money(t.get("amount")) - _money(t.get("penalty")), 0), 2)


def year_totals(tolls: list[dict], year: int) -> dict:
    paid = [t for t in tolls if t.get("status") == "paid" and (d := _d(t.get("paid_on") or t.get("occurred_on"))) and d.year == year]
    fines = round(sum(_money(t["amount"]) if t.get("kind") == "ticket" else _money(t.get("penalty")) for t in paid), 2)
    return {"deductible": round(sum(deductible(t) for t in paid), 2), "fines": fines, "paid": round(sum(_money(t["amount"]) for t in paid), 2)}


def stage(t: dict, today: date) -> str | None:
    """Which reminder an unpaid toll is due for: "soon" (due within REMIND_DAYS), "overdue", or none."""
    due = _d(t.get("due_on"))
    if t.get("status") != "unpaid" or not due:
        return None
    if due < today:
        return "overdue"
    return "soon" if due <= today + timedelta(days=REMIND_DAYS) else None


def overview(tolls: list[dict], today: date) -> dict:
    unpaid = [t for t in tolls if t.get("status") == "unpaid"]
    soon = [t for t in unpaid if stage(t, today) == "soon"]
    late = [t for t in unpaid if stage(t, today) == "overdue"]
    return {"unpaid": round(sum(_money(t["amount"]) for t in unpaid), 2), "unpaid_count": len(unpaid),
            "due_soon": len(soon), "overdue": len(late), **year_totals(tolls, today.year)}


def reminder_email(items: list[dict], today: date) -> tuple[str, str, str]:
    late = [t for t in items if stage(t, today) == "overdue"]
    subj = (f"{len(late)} toll{'s' if len(late) != 1 else ''} overdue" if late
            else f"{len(items)} toll{'s' if len(items) != 1 else ''} due soon") + ": pay before the penalty grows"
    lines = []
    for t in sorted(items, key=lambda x: x["due_on"]):
        what = " · ".join(x for x in (KINDS.get(t.get("kind"), "Toll"), t.get("agency"), f"#{t['notice_no']}" if t.get("notice_no") else None) if x)
        when = "was due" if stage(t, today) == "overdue" else "due"
        lines.append(f"{what}: ${_money(t['amount']):,.2f}, {when} {_d(t['due_on']).strftime('%b %-d')}")
    text = "\n".join(lines) + f"\n\nMark them paid in Miles once they're done: {MILES_URL}/tolls/\n"
    body = "<ul>" + "".join(f"<li>{html.escape(x)}</li>" for x in lines) + f"</ul><p><a href=\"{MILES_URL}/tolls/\">Open your tolls in Miles</a></p>"
    return subj, text, body


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Miles is not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and "miles_tolls" in r.text and ("does not exist" in r.text or "PGRST205" in r.text)):
        raise HTTPException(503, "Tolls aren't set up yet: run migrations/037_miles_tolls.sql in Supabase.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings) -> str:
    return f"{settings.supabase_url}/rest/v1/miles_tolls"


def list_tolls(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_url(settings), headers=_headers(settings),
                     params={"select": TOLL_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "occurred_on.desc,id.desc", "limit": "2000"}, timeout=20)
    _check(r)
    return r.json()


def count_since(settings: Settings, user: User, since: date) -> int:
    try:
        r = requests.get(_url(settings), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                         params={"select": "id", "owner_user_id": f"eq.{user.id}", "created_at": f"gte.{since.isoformat()}"}, timeout=20)
    except requests.RequestException:
        return 0
    if r.status_code >= 400:   # not set up yet: nothing to count
        return 0
    n = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(n) if n.isdigit() else len(r.json())


def create_toll(settings: Settings, user: User, row: dict) -> dict:
    r = requests.post(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**row, "owner_user_id": user.id, "owner_email": user.email}], timeout=20)
    _check(r)
    return {k: r.json()[0].get(k) for k in TOLL_FIELDS.split(",")}


def update_toll(settings: Settings, user: User, toll_id: int, row: dict) -> dict:
    r = requests.patch(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{toll_id}", "owner_user_id": f"eq.{user.id}"}, json={**row, "reminded_stage": None}, timeout=20)
    _check(r)
    if not r.json():
        raise HTTPException(404, "Toll not found.")
    return {k: r.json()[0].get(k) for k in TOLL_FIELDS.split(",")}


def delete_toll(settings: Settings, user: User, toll_id: int) -> None:
    r = requests.delete(_url(settings), headers=_headers(settings), params={"id": f"eq.{toll_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def send_reminders(settings: Settings, today: date | None = None, dry_run: bool = False) -> dict:
    """Email each rep about unpaid tolls due within REMIND_DAYS or overdue: once when due soon, once more when overdue."""
    from api import digest

    today = today or datetime.now(timezone.utc).date()
    report = {"emailed": 0, "tolls": 0, "failed": 0, "errors": []}
    try:
        r = requests.get(_url(settings), headers=_headers(settings),
                         params={"select": TOLL_FIELDS + ",owner_user_id,owner_email,reminded_stage", "status": "eq.unpaid",
                                 "due_on": f"lte.{(today + timedelta(days=REMIND_DAYS)).isoformat()}", "limit": "5000"}, timeout=30)
        _check(r)
    except HTTPException as exc:
        return {**report, "errors": [exc.detail]}
    by_owner: dict[str, list[dict]] = {}
    for t in r.json():
        s = stage(t, today)
        if s and t.get("reminded_stage") != s and t.get("owner_email"):
            by_owner.setdefault(t["owner_email"], []).append({**t, "_stage": s})
    for email, items in by_owner.items():
        report["tolls"] += len(items)
        if dry_run:
            continue
        try:
            digest.send_email(settings, email, *reminder_email(items, today))
            report["emailed"] += 1
            for t in items:
                requests.patch(_url(settings), headers=_headers(settings), params={"id": f"eq.{t['id']}"},
                               json={"reminded_stage": t["_stage"]}, timeout=20)
        except Exception as exc:  # noqa: BLE001
            report["failed"] += 1
            report["errors"].append(str(getattr(exc, "detail", type(exc).__name__)))
    return report


# --------------------------------------------------------------------------- #
# Reading a notice (optional: needs ANTHROPIC_API_KEY; the photo isn't kept)
# --------------------------------------------------------------------------- #
NOTICE_SCHEMA = {
    "type": "object",
    "properties": {
        "is_notice": {"type": "boolean", "description": "False if the photo isn't a toll bill, toll violation notice, parking receipt or ticket."},
        "kind": {"type": "string", "enum": list(KINDS)},
        "agency": {"type": "string", "description": "Who sent it or who is owed (toll agency, city, parking company), or empty."},
        "notice_no": {"type": "string", "description": "The notice, invoice, violation or citation number, or empty."},
        "plate": {"type": "string", "description": "The license plate, or empty."},
        "amount": {"type": "number", "description": "The total amount due now, including any penalty; 0 if not readable."},
        "penalty": {"type": "number", "description": "The part of the amount that is a penalty, late fee or fine; 0 if none shown."},
        "occurred_on": {"type": "string", "description": "When the toll, parking or violation happened, YYYY-MM-DD, or empty."},
        "due_on": {"type": "string", "description": "The pay-by date, YYYY-MM-DD, or empty."},
    },
    "required": ["is_notice", "kind", "agency", "notice_no", "plate", "amount", "penalty", "occurred_on", "due_on"],
    "additionalProperties": False,
}
NOTICE_SYSTEM = ("You read photos of toll bills, toll violation notices, parking receipts and parking tickets for a sales rep "
                 "who drives for work. Copy numbers and dates exactly as printed. Never guess a value that isn't visible: use 0 "
                 "and empty strings instead. kind: a toll charge or toll invoice -> toll; a toll violation or 'notice of toll "
                 "evasion' -> violation; a parking receipt or meter -> parking; a parking citation -> ticket. For a ticket, the "
                 "whole fine is the penalty.")


def read_notice(image: bytes, media_type: str) -> dict | None:
    import base64
    import json
    import os

    if not os.environ.get("ANTHROPIC_API_KEY"):
        return None
    try:
        import anthropic
    except ImportError:
        return None
    client = anthropic.Anthropic(timeout=45.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=2000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=NOTICE_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": NOTICE_SCHEMA}},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(image).decode()}},
                {"type": "text", "text": "Read this notice."},
            ]}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Notice reader failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("is_notice"):
        return None
    amount = _money(data.get("amount"))
    penalty = min(_money(data.get("penalty")), amount)
    occurred, due = _d(data.get("occurred_on")), _d(data.get("due_on"))
    return {"kind": data.get("kind") if data.get("kind") in KINDS else "toll", "agency": (data.get("agency") or "").strip()[:120],
            "notice_no": (data.get("notice_no") or "").strip()[:60], "plate": (data.get("plate") or "").strip().upper()[:20],
            "amount": amount or None, "penalty": penalty, "occurred_on": occurred.isoformat() if occurred else None,
            "due_on": due.isoformat() if due else None}
