"""Payday late-payment alerts: an email when a commission payment is past its expected date and hasn't landed.

Runs with the morning emails (POST /internal/digest/run). For every rep with a late payment it sends one
email the first time a payment goes late, then a reminder once a week while anything is still missing.
What was already emailed lives on the rep's `payday_settings` row (migrations/031), where they can also
turn the alerts off (Goal & taxes in Payday). Everything but the Supabase/email calls is pure for tests.
"""
from __future__ import annotations

import html
import os
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api import supa_http as requests

from api import payday
from api.auth import User
from api.payday_rules import payments
from api.settings import Settings

PAYDAY_URL = os.environ.get("PAYDAY_URL", "https://payday.hsfinest.com").rstrip("/")
LOCAL_TZ = ZoneInfo("America/Los_Angeles")
REMIND_EVERY = timedelta(days=7)
KEYS_CAP = 500
SHOWN = 15


def payment_key(p: dict) -> str:
    """Stable id for a payment (a scheduled payout, or a whole sale without a schedule) and its due date,
    so a payment re-dated (say, after the install date is entered) counts as new if it goes late again."""
    ident = f"p{p['payout_id']}" if p.get("payout_id") else f"s{p['sale_id']}"
    return f"{ident}@{p.get('expected_on')}"


def late_payments(sales: list[dict], payouts: list[dict], today: date) -> list[dict]:
    """Pending payments whose expected date is before today, oldest first."""
    late = [p for p in payments(sales, payouts)
            if p["status"] == "pending" and p.get("expected_on") and str(p["expected_on"])[:10] < today.isoformat()]
    return sorted(late, key=lambda p: (str(p["expected_on"]), p["customer"]))


def decide(late: list[dict], state: dict, today: date) -> tuple[bool, list[str]]:
    """(send?, keys newly late). Send when a payment went late since the last email, or as a weekly reminder
    while anything is still late. Never when the rep turned alerts off."""
    if not late or state.get("late_alerts") is False:
        return False, []
    seen = set(state.get("late_alert_keys") or [])
    new = [payment_key(p) for p in late if payment_key(p) not in seen]
    last = state.get("late_alerted_on")
    reminder = not last or date.fromisoformat(str(last)[:10]) <= today - REMIND_EVERY
    return bool(new) or reminder, new


def _money(v: float) -> str:
    return f"${v:,.2f}".replace(".00", "")


def _day(iso: str) -> str:
    d = date.fromisoformat(str(iso)[:10])
    return f"{d.strftime('%a %b')} {d.day}"


def build_email(late: list[dict], new_keys: list[str], today: date) -> tuple[str, str, str]:
    """(subject, text, html)."""
    total = round(sum(p["amount"] for p in late), 2)
    new = [p for p in late if payment_key(p) in set(new_keys)]
    n = len(late)
    if new and len(new) == 1:
        p = new[0]
        subject = f"Payday: {_money(p['amount'])} from {p['customer'] or 'a sale'} is late"
    elif new:
        subject = f"Payday: {len(new)} commission payments just went late ({_money(sum(p['amount'] for p in new))})"
    else:
        subject = f"Payday reminder: {_money(total)} in commission still hasn't landed"
    lead = (f"{n} payment{'s' if n != 1 else ''} totaling {_money(total)} {'are' if n != 1 else 'is'} past the expected "
            f"pay date and not marked as received.")
    rows = late[:SHOWN]

    def line(p):
        ref = f" #{p['deal_ref']}" if p.get("deal_ref") else ""
        tag = " (new)" if payment_key(p) in set(new_keys) else ""
        days = (today - date.fromisoformat(str(p["expected_on"])[:10])).days
        return (f"{p['customer'] or 'Sale'}{ref}: {p['label']}, {_money(p['amount'])}, due {_day(p['expected_on'])} "
                f"({days} day{'s' if days != 1 else ''} ago){tag}")

    audit = f"{PAYDAY_URL}/audit/"
    text = "\n".join([
        lead, "",
        *[f"- {line(p)}" for p in rows],
        *([f"- …and {n - SHOWN} more"] if n > SHOWN else []),
        "",
        f"Got paid? Tap \"Got it\" on the dashboard: {PAYDAY_URL}/",
        f"Still missing? The paycheck audit makes a list to show your manager: {audit}",
        "",
        f"Turn these emails off on Goal & taxes: {PAYDAY_URL}/settings/",
    ])
    esc = html.escape
    new_tag = ' <span style="color:#b3261e;font-size:12px">NEW</span>'
    cell = "padding:8px 0;border-top:1px solid #e2e6e3"

    def row_html(p):
        ref = esc(" #" + p["deal_ref"]) if p.get("deal_ref") else ""
        tag = new_tag if payment_key(p) in set(new_keys) else ""
        return (f"<tr><td style='{cell}'><b>{esc(p['customer'] or 'Sale')}</b>{ref}{tag}"
                f"<br><span style='color:#5f6b66;font-size:13px'>{esc(p['label'])} · due {esc(_day(p['expected_on']))}</span></td>"
                f"<td style='{cell};text-align:right;white-space:nowrap'><b>{esc(_money(p['amount']))}</b></td></tr>")
    items = "".join(row_html(p) for p in rows)
    more = f"<p style='color:#5f6b66'>…and {n - SHOWN} more.</p>" if n > SHOWN else ""
    body = f"""<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:auto;color:#17201c">
<h2 style="margin:0 0 6px">💵 {esc(_money(total))} hasn't landed</h2>
<p style="margin:0 0 14px;color:#5f6b66">{esc(lead)}</p>
<table style="width:100%;border-collapse:collapse">{items}</table>{more}
<p style="margin:18px 0 8px"><a href="{PAYDAY_URL}/" style="background:#1f7a4d;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Got paid? Mark it</a>
&nbsp; <a href="{audit}" style="color:#1f7a4d;font-weight:600">Make a paycheck audit</a></p>
<p style="color:#5f6b66;font-size:12px;margin-top:24px">Payday by HS Finest · <a href="{PAYDAY_URL}/settings/" style="color:#5f6b66">Turn these emails off</a></p>
</div>"""
    return subject, text, body


# --------------------------------------------------------------------------- #
# Supabase (service key) and the daily run
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    return payday._headers(settings, extra)  # noqa: SLF001


def _owners_with_late(settings: Settings, today: date) -> set[str]:
    """Reps with something pending and past due: scheduled payments, or whole sales without a schedule."""
    owners: set[str] = set()
    base = f"{settings.supabase_url}/rest/v1"
    for table, col in (("payday_payouts", "expected_on"), ("payday_sales", "expected_pay_date")):
        r = requests.get(f"{base}/{table}", headers=_headers(settings),
                         params={"select": "owner_user_id", "status": "eq.pending", col: f"lt.{today.isoformat()}",
                                 "limit": "20000"}, timeout=30)
        if r.status_code >= 400:
            continue  # e.g. payday_payouts before migration 029: the other table still works
        owners |= {row["owner_user_id"] for row in r.json() if row.get("owner_user_id")}
    return owners


def get_state(settings: Settings, user_id: str) -> dict | None:
    """The rep's alert settings, or None before migration 031."""
    r = requests.get(f"{settings.supabase_url}/rest/v1/payday_settings", headers=_headers(settings),
                     params={"select": "late_alerts,late_alert_keys,late_alerted_on", "user_id": f"eq.{user_id}"}, timeout=20)
    if payday._missing_column(r):  # noqa: SLF001
        return None
    payday._check(r)  # noqa: SLF001
    rows = r.json()
    return rows[0] if rows else {"late_alerts": True, "late_alert_keys": [], "late_alerted_on": None}


def save_state(settings: Settings, user_id: str, keys: list[str], today: date) -> None:
    row = {"user_id": user_id, "late_alert_keys": keys[-KEYS_CAP:], "late_alerted_on": today.isoformat(),
           "updated_at": datetime.now(timezone.utc).isoformat()}
    r = requests.post(f"{settings.supabase_url}/rest/v1/payday_settings",
                      headers=_headers(settings, {"Prefer": "resolution=merge-duplicates"}),
                      params={"on_conflict": "user_id"}, json=[row], timeout=20)
    payday._check(r)  # noqa: SLF001


def user_email(settings: Settings, user_id: str) -> str:
    r = requests.get(f"{settings.supabase_url}/auth/v1/admin/users/{user_id}", headers=_headers(settings), timeout=15)
    return (r.json().get("email") or "") if r.status_code == 200 else ""


def run_all(settings: Settings, now: datetime | None = None, dry_run: bool = False) -> dict:
    from api import digest  # local import: digest imports a lot; only its send_email is needed here

    today = (now or datetime.now(timezone.utc)).astimezone(LOCAL_TZ).date()
    report = {"sent": 0, "skipped": 0, "failed": 0, "errors": []}
    for owner in sorted(_owners_with_late(settings, today)):
        try:
            state = get_state(settings, owner)
            if state is None:
                report["errors"].append("Run migrations/031_payday_late_alerts.sql to turn on late-payment emails.")
                break
            user = User(id=owner, email="")
            late = late_payments(payday.list_sales(settings, user), payday.list_payouts(settings, user), today)
            send, new_keys = decide(late, state, today)
            email = user_email(settings, owner) if send else ""
            if not send or not email:
                report["skipped"] += 1
                continue
            subject, text, body = build_email(late, new_keys, today)
            if not dry_run:
                digest.send_email(settings, email, subject, text, body)
                save_state(settings, owner, list(state.get("late_alert_keys") or []) + new_keys, today)
            report["sent"] += 1
        except Exception as exc:  # noqa: BLE001 — keep going for the other reps
            report["failed"] += 1
            report["errors"].append(f"{owner[:8]}: {getattr(exc, 'detail', type(exc).__name__)}")
    return report
