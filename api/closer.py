"""Closer by HS Finest: write a quote at the door, get it signed on screen, record the deposit.

A rep writes a quote (`quotes`: customer, line items, discount, tax, deposit due, terms, valid until, and their own
commission, which the customer never sees). The customer signs at closer.hsfinest.com/q/?c=CODE: on the rep's phone
handed across the table, or from a texted link. Signing stores the typed name, the drawn signature (a small PNG), the
time and a fingerprint (SHA-256) of exactly what was signed, so later edits can't change it. Then the lead is marked
Won in FirstKnock (`prospect_id`, or a new `quote-<id>` lead) and the sale is logged in Payday (main.py does that, so
the rep's payout rule applies). The deposit is recorded by the rep (cash, check, card, financing...): Closer takes
no payments. Stored in Supabase (migrations/036_closer.sql), service key only.
"""
from __future__ import annotations

import base64
import hashlib
import html
import json
import logging
import re
import secrets
from datetime import date, datetime, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api import pipeline as pipe
from api.auth import User
from api.settings import Settings

log = logging.getLogger("closer")

FREE_QUOTES_PER_MONTH = 5
CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
CODE_RE = re.compile(r"^[abcdefghjkmnpqrstuvwxyz23456789]{16}$")
CLOSER_URL = "https://closer.hsfinest.com"
METHODS = ["cash", "check", "card", "bank transfer", "financing", "other"]
MAX_SIGNATURE_BYTES = 150_000
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
QUOTE_FIELDS = ("id,code,status,title,customer_name,customer_email,customer_phone,address,prospect_id,items,discount,"
                "tax_rate,deposit_due,terms,valid_until,commission,subtotal,tax,total,signed_name,signed_at,signed_hash,"
                "deposit_amount,deposit_method,deposit_on,deposit_note,payday_sale_id,created_at,updated_at")
PROFILE_FIELDS = "company,rep_name,phone,terms,tax_rate,deposit_percent"
DEFAULT_PROFILE = {"company": "", "rep_name": "", "phone": "", "tax_rate": 0.0, "deposit_percent": 0.0,
                   "terms": "Work starts after the deposit is received. The balance is due when the job is finished. "
                            "You can cancel within 3 business days of signing for a full refund of your deposit."}


def new_code(n: int = 16) -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(n))


def _money(value, label: str, high: float = 10_000_000) -> float:
    try:
        v = round(float(value or 0), 2)
    except (TypeError, ValueError) as exc:
        raise HTTPException(422, f"{label} must be a number.") from exc
    if v < 0 or v > high:
        raise HTTPException(422, f"{label} must be between $0 and ${high:,.0f}.")
    return v


# --------------------------------------------------------------------------- #
# Pure logic
# --------------------------------------------------------------------------- #
def clean_items(items) -> list[dict]:
    out = []
    for it in items or []:
        desc = str(it.get("desc") or "").strip()[:200]
        if not desc:
            continue
        try:
            qty = round(float(it.get("qty") or 1), 2)
        except (TypeError, ValueError) as exc:
            raise HTTPException(422, f"Quantity for “{desc}” must be a number.") from exc
        if qty <= 0 or qty > 100_000:
            raise HTTPException(422, f"Quantity for “{desc}” must be more than 0.")
        out.append({"desc": desc, "qty": qty, "price": _money(it.get("price"), f"Price for “{desc}”")})
    if len(out) > 40:
        raise HTTPException(422, "A quote can have up to 40 lines.")
    return out


def totals(items: list[dict], discount: float, tax_rate: float) -> dict:
    """Subtotal, then the discount, then tax on what's left."""
    subtotal = round(sum(i["qty"] * i["price"] for i in items), 2)
    discount = min(discount, subtotal)
    tax = round((subtotal - discount) * tax_rate / 100, 2)
    return {"subtotal": subtotal, "discount": discount, "tax": tax, "total": round(subtotal - discount + tax, 2)}


def clean_quote(body: dict) -> dict:
    items = clean_items(body.get("items"))
    if not items:
        raise HTTPException(422, "Add at least one line with a description.")
    name = str(body.get("customer_name") or "").strip()[:120]
    if not name:
        raise HTTPException(422, "Add the customer's name.")
    email = str(body.get("customer_email") or "").strip()[:160] or None
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(422, "That email doesn't look right.")
    tax_rate = float(body.get("tax_rate") or 0)
    if tax_rate < 0 or tax_rate > 25:
        raise HTTPException(422, "Tax must be between 0% and 25%.")
    t = totals(items, _money(body.get("discount"), "Discount"), round(tax_rate, 3))
    deposit = _money(body.get("deposit_due"), "Deposit")
    if deposit > t["total"]:
        raise HTTPException(422, "The deposit can't be more than the total.")
    valid = body.get("valid_until")
    if valid:
        try:
            valid = date.fromisoformat(str(valid)).isoformat()
        except ValueError as exc:
            raise HTTPException(422, "Pick a valid “good until” date.") from exc
    prospect = str(body.get("prospect_id") or "").strip()[:200] or None
    return {"title": str(body.get("title") or "").strip()[:120] or "Quote", "customer_name": name, "customer_email": email,
            "customer_phone": str(body.get("customer_phone") or "").strip()[:40] or None,
            "address": str(body.get("address") or "").strip()[:200] or None, "prospect_id": prospect, "items": items,
            "discount": t["discount"], "tax_rate": round(tax_rate, 3), "deposit_due": deposit,
            "terms": str(body.get("terms") or "").strip()[:4000], "valid_until": valid or None,
            "commission": _money(body.get("commission"), "Commission"),
            "subtotal": t["subtotal"], "tax": t["tax"], "total": t["total"]}


def clean_profile(body: dict) -> dict:
    tax = float(body.get("tax_rate") or 0)
    dep = float(body.get("deposit_percent") or 0)
    if not 0 <= tax <= 25 or not 0 <= dep <= 100:
        raise HTTPException(422, "Tax must be 0–25% and the deposit 0–100%.")
    return {"company": str(body.get("company") or "").strip()[:80], "rep_name": str(body.get("rep_name") or "").strip()[:80],
            "phone": str(body.get("phone") or "").strip()[:40], "terms": str(body.get("terms") or "").strip()[:4000],
            "tax_rate": round(tax, 3), "deposit_percent": round(dep, 1)}


def fingerprint(q: dict, company: str, rep: str) -> str:
    """SHA-256 of exactly what the customer saw and signed."""
    signed = {k: q.get(k) for k in ("title", "customer_name", "address", "items", "discount", "tax_rate", "subtotal", "tax",
                                    "total", "deposit_due", "terms", "valid_until")}
    signed.update(company=company, rep=rep)
    return hashlib.sha256(json.dumps(signed, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def check_signature(data_url: str) -> str:
    """A drawn signature: a PNG data URL, not empty, not huge."""
    prefix = "data:image/png;base64,"
    if not isinstance(data_url, str) or not data_url.startswith(prefix):
        raise HTTPException(422, "Sign in the box first.")
    try:
        raw = base64.b64decode(data_url[len(prefix):], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That signature didn't come through. Try again.") from exc
    if not raw.startswith(PNG_MAGIC) or len(raw) > MAX_SIGNATURE_BYTES:
        raise HTTPException(422, "That signature didn't come through. Try again.")
    return data_url


def public_view(q: dict, profile: dict) -> dict:
    """What the customer sees: no commission, no contact details, no internal ids."""
    out = {k: q.get(k) for k in ("status", "title", "customer_name", "address", "items", "discount", "tax_rate", "subtotal", "tax",
                                 "total", "deposit_due", "terms", "valid_until", "signed_name", "signed_at", "signed_hash")}
    out.update(company=profile.get("company") or "", rep=profile.get("rep_name") or "", rep_phone=profile.get("phone") or "")
    if q.get("status") == "signed":
        out["signature"] = q.get("signature")
        out["deposit_recorded"] = bool(q.get("deposit_amount"))
    return out


def lead_for(q: dict, existing: dict | None, when: datetime) -> dict:
    """The FirstKnock lead after signing: Won, keeping what the rep already wrote on it."""
    existing = existing or {}
    line = f"Signed quote “{q.get('title')}” for ${q.get('total'):,.2f} on {when.date().isoformat()} (Closer)."
    note = (existing.get("note") or "").strip()
    entry = {"name": existing.get("name") or q["customer_name"], "category": existing.get("category") or f"Closer: {q.get('title')}",
             "stage": "Won", "note": (note + "\n" if note else "") + line, "next_follow_up": existing.get("next_follow_up"),
             "outcome": existing.get("outcome") or "Signed", "won_at": when.isoformat()}
    if q.get("address") and not existing.get("address"):
        entry["address"] = q["address"]
    if q.get("customer_phone") and not existing.get("phone"):
        entry["phone"] = q["customer_phone"]
    return entry


def sale_for(q: dict, sold_on: date) -> dict:
    """The Payday sale for a signed quote (cleaned by payday.clean_sale in main.py)."""
    return {"sold_on": sold_on.isoformat(), "customer": q["customer_name"], "product": q.get("title") or "",
            "sale_amount": q.get("total") or 0, "commission": q.get("commission") or 0, "status": "pending",
            "deal_ref": f"Q-{q['id']}", "note": "From a signed quote in Closer."}


def signed_day(q: dict) -> date:
    """The day it was signed, in Pacific time (the server runs on UTC)."""
    from zoneinfo import ZoneInfo

    at = datetime.fromisoformat(str(q.get("signed_at")).replace("Z", "+00:00"))
    return at.astimezone(ZoneInfo("America/Los_Angeles")).date()


def emails(q: dict, profile: dict, link: str, status_url: str | None = None) -> dict:
    """The customer's copy (with their install status page, when Payday Jobs made one) and the rep's heads-up."""
    who = profile.get("rep_name") or "your rep"
    company = profile.get("company") or ""
    subj = f"Your signed quote{f' with {company}' if company else ''}"
    sign_off = who + (f", {company}" if company else "") + (f" · {profile['phone']}" if profile.get("phone") else "")
    text = (f"Hi {q['customer_name'].split()[0]},\n\nThanks for signing “{q.get('title')}” (${q.get('total'):,.2f}). "
            f"Your copy, with your signature, is here:\n{link}\n\n"
            + (f"Check where your install stands anytime, or send {who} a question:\n{status_url}\n\n" if status_url else "")
            + f"{sign_off}\n")
    body = (f"<p>Hi {html.escape(q['customer_name'].split()[0])},</p><p>Thanks for signing <b>{html.escape(q.get('title') or '')}</b> "
            f"(${q.get('total'):,.2f}).</p><p><a href=\"{html.escape(link)}\">See your signed copy</a></p>"
            + (f"<p>Check where your install stands anytime, or send {html.escape(who)} a question: "
               f"<a href=\"{html.escape(status_url)}\">Your install status</a></p>" if status_url else "")
            + 
            f"<p>{html.escape(who)}{html.escape(f', {company}' if company else '')}</p>")
    rep_subj = f"Signed: {q['customer_name']}, ${q.get('total'):,.2f}"
    rep_text = (f"{q['customer_name']} signed “{q.get('title')}” for ${q.get('total'):,.2f}.\n"
                f"Deposit due: ${q.get('deposit_due') or 0:,.2f}. Record it in Closer when you have it.\n\n"
                f"It's marked Won in FirstKnock and logged in Payday.\n{CLOSER_URL}/quote/?id={q['id']}\n")
    return {"customer": (q.get("customer_email"), subj, text, body), "rep": (rep_subj, rep_text)}


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Closer is not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and ("quote" in r.text or "closer" in r.text)
                                and ("does not exist" in r.text or "PGRST205" in r.text)):
        raise HTTPException(503, "Closer isn't set up yet: run migrations/036_closer.sql in Supabase.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


def get_profile(settings: Settings, user_id: str) -> dict:
    r = requests.get(_url(settings, "closer_profiles"), headers=_headers(settings),
                     params={"select": PROFILE_FIELDS, "user_id": f"eq.{user_id}"}, timeout=20)
    _check(r)
    rows = r.json()
    return {**DEFAULT_PROFILE, **{k: v for k, v in (rows[0] if rows else {}).items() if v is not None}}


def save_profile(settings: Settings, user: User, profile: dict) -> dict:
    r = requests.post(_url(settings, "closer_profiles"), headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                      params={"on_conflict": "user_id"}, json=[{**profile, "user_id": user.id, "updated_at": datetime.now(timezone.utc).isoformat()}],
                      timeout=20)
    _check(r)
    return get_profile(settings, user.id)


def list_quotes(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_url(settings, "quotes"), headers=_headers(settings),
                     params={"select": QUOTE_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "updated_at.desc", "limit": "300"}, timeout=20)
    _check(r)
    return r.json()


def get_quote(settings: Settings, user: User, quote_id: int, with_signature: bool = False) -> dict:
    r = requests.get(_url(settings, "quotes"), headers=_headers(settings),
                     params={"select": QUOTE_FIELDS + (",signature" if with_signature else ""), "owner_user_id": f"eq.{user.id}",
                             "id": f"eq.{quote_id}"}, timeout=20)
    _check(r)
    if not r.json():
        raise HTTPException(404, "Quote not found.")
    return r.json()[0]


def count_month(settings: Settings, user: User, today: date) -> int:
    r = requests.get(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "count=exact"}),
                     params={"select": "id", "owner_user_id": f"eq.{user.id}", "created_at": f"gte.{today.replace(day=1).isoformat()}"}, timeout=20)
    _check(r)
    n = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(n) if n.isdigit() else len(r.json())


def create_quote(settings: Settings, user: User, q: dict) -> dict:
    r = requests.post(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**q, "owner_user_id": user.id, "owner_email": user.email, "code": new_code(), "status": "open"}], timeout=20)
    _check(r)
    return {k: r.json()[0].get(k) for k in QUOTE_FIELDS.split(",")}


def update_quote(settings: Settings, user: User, quote_id: int, q: dict) -> dict:
    current = get_quote(settings, user, quote_id)
    if current["status"] == "signed":
        raise HTTPException(409, "This quote is signed, so it can't change. Write a new one instead.")
    r = requests.patch(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{quote_id}", "owner_user_id": f"eq.{user.id}", "status": "neq.signed"},
                       json={**q, "status": "open", "updated_at": datetime.now(timezone.utc).isoformat()}, timeout=20)
    _check(r)
    if not r.json():
        raise HTTPException(409, "This quote was just signed, so it can't change.")
    return {k: r.json()[0].get(k) for k in QUOTE_FIELDS.split(",")}


def set_status(settings: Settings, user: User, quote_id: int, status: str) -> dict:
    current = get_quote(settings, user, quote_id)
    if current["status"] == "signed":
        raise HTTPException(409, "A signed quote can't be voided here. Record a cancellation in Payday instead.")
    r = requests.patch(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{quote_id}", "owner_user_id": f"eq.{user.id}", "status": "neq.signed"},
                       json={"status": status, "updated_at": datetime.now(timezone.utc).isoformat()}, timeout=20)
    _check(r)
    return {k: r.json()[0].get(k) for k in QUOTE_FIELDS.split(",")} if r.json() else current


def delete_quote(settings: Settings, user: User, quote_id: int) -> None:
    current = get_quote(settings, user, quote_id)
    if current["status"] == "signed":
        raise HTTPException(409, "A signed quote is a record of what was agreed, so it stays.")
    r = requests.delete(_url(settings, "quotes"), headers=_headers(settings),
                        params={"id": f"eq.{quote_id}", "owner_user_id": f"eq.{user.id}", "status": "neq.signed"}, timeout=20)
    _check(r)


def record_deposit(settings: Settings, user: User, quote_id: int, amount: float, method: str, on: date, note: str) -> dict:
    current = get_quote(settings, user, quote_id)
    if current["status"] != "signed":
        raise HTTPException(409, "Get the quote signed first, then record the deposit.")
    if method not in METHODS:
        raise HTTPException(422, "Pick how they paid.")
    fields = {"deposit_amount": amount or None, "deposit_method": method if amount else None, "deposit_on": on.isoformat() if amount else None,
              "deposit_note": note[:300] or None, "updated_at": datetime.now(timezone.utc).isoformat()}
    r = requests.patch(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{quote_id}", "owner_user_id": f"eq.{user.id}"}, json=fields, timeout=20)
    _check(r)
    return {k: r.json()[0].get(k) for k in QUOTE_FIELDS.split(",")}


def by_code(settings: Settings, code: str) -> dict:
    if not CODE_RE.match(code or ""):
        raise HTTPException(404, "This quote link isn't working. Ask the person who sent it for a new one.")
    r = requests.get(_url(settings, "quotes"), headers=_headers(settings),
                     params={"select": QUOTE_FIELDS + ",signature,owner_user_id,owner_email", "code": f"eq.{code}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows or rows[0]["status"] == "void":
        raise HTTPException(404, "This quote link isn't working. Ask the person who sent it for a new one.")
    return rows[0]


def _existing_lead(settings: Settings, owner_id: str, prospect_id: str) -> dict | None:
    try:
        r = requests.get(_url(settings, "pipeline_entries"), headers=_headers(settings),
                         params={"select": "*", "owner_user_id": f"eq.{owner_id}", "prospect_id": f"eq.{prospect_id}"}, timeout=20)
        return r.json()[0] if r.status_code == 200 and r.json() else None
    except Exception:  # noqa: BLE001
        return None


def _send(settings: Settings, to: str, subject: str, text: str, body: str) -> bool:
    from api import digest

    try:
        digest.send_email(settings, to, subject, text, body)
        return True
    except Exception as exc:  # noqa: BLE001
        log.warning("Closer email to %s failed: %s", to.split("@")[-1], getattr(exc, "detail", exc))
        return False


def sign(settings: Settings, code: str, name: str, signature: str, ip: str, now: datetime | None = None,
         after=None) -> tuple[dict, User]:
    """Sign a quote: store the signature and fingerprint, mark the lead Won and email both sides.
    `after(quote, owner)` runs before the emails (main.py logs the Payday sale and starts the job there) and may
    return the customer's install status link, which goes in their email. Returns the signed quote and its owner."""
    now = now or datetime.now(timezone.utc)
    q = by_code(settings, code)
    if q["status"] == "signed":
        raise HTTPException(409, "This quote is already signed.")
    name = (name or "").strip()[:120]
    if len(name) < 2:
        raise HTTPException(422, "Type your full name.")
    check_signature(signature)
    if q.get("valid_until") and date.fromisoformat(q["valid_until"]) < now.date():
        raise HTTPException(409, "This quote has expired. Ask for an updated one.")
    profile = get_profile(settings, q["owner_user_id"])
    fields = {"status": "signed", "signed_name": name, "signature": signature, "signed_at": now.isoformat(),
              "signed_ip": (ip or "")[:64], "signed_hash": fingerprint(q, profile.get("company") or "", profile.get("rep_name") or ""),
              "updated_at": now.isoformat()}
    r = requests.patch(_url(settings, "quotes"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"code": f"eq.{code}", "status": "eq.open"}, json=fields, timeout=20)
    _check(r)
    if not r.json():
        raise HTTPException(409, "This quote changed or was already signed. Reload to see the latest.")
    q = {**q, **fields}
    owner = User(id=q["owner_user_id"], email=q.get("owner_email") or "")
    prospect_id = q.get("prospect_id") or f"quote-{q['id']}"
    try:
        pipe.upsert_entry(settings, owner, prospect_id, lead_for(q, _existing_lead(settings, owner.id, prospect_id), now))
        if not q.get("prospect_id"):
            requests.patch(_url(settings, "quotes"), headers=_headers(settings), params={"id": f"eq.{q['id']}"},
                           json={"prospect_id": prospect_id}, timeout=20)
            q["prospect_id"] = prospect_id
    except Exception as exc:  # noqa: BLE001 — the signature stands even if the pipeline is unreachable
        log.warning("Closer: lead not marked Won: %s", getattr(exc, "detail", exc))
    status_url = None
    if after:
        try:
            status_url = after(q, owner)
        except Exception as exc:  # noqa: BLE001 — the signature and emails go ahead without it
            log.warning("Closer: after-signing step failed: %s", getattr(exc, "detail", exc))
    mail = emails(q, profile, f"{CLOSER_URL}/q/?c={code}", status_url)
    if q.get("customer_email"):
        _send(settings, *mail["customer"])
    if owner.email:
        _send(settings, owner.email, mail["rep"][0], mail["rep"][1], "<pre style='font-family:inherit'>" + html.escape(mail["rep"][1]) + "</pre>")
    return q, owner


def link_sale(settings: Settings, quote_id: int, sale_id: int) -> None:
    requests.patch(_url(settings, "quotes"), headers=_headers(settings), params={"id": f"eq.{quote_id}"},
                   json={"payday_sale_id": sale_id}, timeout=20)
