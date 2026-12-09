"""Aftercare: the Jobs tab in Payday (payday.hsfinest.com/jobs/). From signed to installed and safe.

Every sold job gets a row in `aftercare_jobs` (migrations/038): made automatically when a Closer quote is signed,
from a Payday sale ("Track job"), or by hand. Its stage is worked out from its dates, never stored:

  Cancelled  cancelled_on is set
  Safe       installed, and past the sale's clawback window (or installed with no window)
  Installed  installed_on is set
  On hold    on_hold
  Scheduled  install_on is set
  Cooling-off  today is on or before cancel_window_ends
  Sold       none of the above: signed, out of cooling-off, no install date yet

Risk flags are simple rules (`risks`), so a rep can see why a job is flagged. The money stays in Payday: marking a
job installed sets the sale's installed_on (main.py re-dates its payouts), cancelling cancels or claws back the sale.
The customer gets a status page with no sign-in at /s/?c=CODE that shows the rep's company and the job's progress,
never Payday or any commission. Everything above the Supabase section is pure, for tests.
"""
from __future__ import annotations

import html
import logging
import os
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

log = logging.getLogger("aftercare")

PAYDAY_URL = os.environ.get("PAYDAY_URL", "https://payday.hsfinest.com").rstrip("/")
LOCAL_TZ = ZoneInfo("America/Los_Angeles")
FREE_OPEN_JOBS = 5
CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
CODE_RE = re.compile(r"^[abcdefghjkmnpqrstuvwxyz23456789]{16}$")

STAGES = ["cooling_off", "sold", "scheduled", "on_hold", "installed", "safe", "cancelled"]
STAGE_LABEL = {"cooling_off": "Cooling-off", "sold": "Needs scheduling", "scheduled": "Scheduled", "on_hold": "On hold",
               "installed": "Installed", "safe": "Safe", "cancelled": "Cancelled"}
OPEN_STAGES = {"cooling_off", "sold", "scheduled", "on_hold", "installed"}
CANCEL_REASONS = ["Changed their mind", "Financing fell through", "Failed site survey", "Moved or sold the home",
                  "Went with someone else", "Couldn't reach them", "Other"]
EVENT_KINDS = {"created", "scheduled", "installed", "hold", "resume", "cancelled", "reopened", "contact",
               "customer_question", "customer_reschedule", "link_sent", "note", "referral_asked", "review_asked", "step"}
REFERRAL_URL = os.environ.get("FIRSTKNOCK_URL", "https://firstknock.hsfinest.com").rstrip("/")
DEFAULT_SETTINGS = {"cancel_business_days": 3, "unscheduled_days": 7, "hold_days": 14, "email_alerts": True, "review_url": "",
                    "trade": "general"}

JOB_FIELDS = ("id,quote_id,payday_sale_id,prospect_id,customer_name,customer_phone,customer_email,address,product,signed_on,"
              "cancel_window_ends,install_on,installed_on,on_hold,held_at,cancelled_on,cancel_reason,status_code,status_seen_at,"
              "last_contact_at,customer_request_at,note,created_at,updated_at")
JOB_EXTRA_039 = ",referrer_id,referral_asked_at"   # migrations/039: the referral asked for once a job is Safe
JOB_EXTRA_040 = JOB_EXTRA_039 + ",review_asked_at"  # migrations/040: the review asked for once a job is Safe
JOB_EXTRA_041 = JOB_EXTRA_040 + ",trade,steps"      # migrations/041: steps per trade
_JOB_TIERS = (JOB_EXTRA_041, JOB_EXTRA_040, JOB_EXTRA_039, "")  # newest first, so a database a migration behind keeps working
# Settings columns added by later migrations, newest first: (select suffix, keys it adds, their defaults)
_SETTINGS_TIERS = ((",review_url,trade", ("review_url", "trade")), (",review_url", ("review_url",)), ("", ()))

# Steps per trade: (key, what the rep sees, what the customer sees). "install" is the job's installed_on, so it
# drives Safe and the clawback math as before; the other steps are days kept in the job's `steps`.
TRADES: dict[str, dict] = {
    "general": {"label": "General", "steps": [("install", "Installed", "Installed")]},
    "security": {"label": "Home security", "steps": [("install", "Installed", "System installed"),
                                                      ("activated", "Activated", "Monitoring is live")]},
    "solar": {"label": "Solar", "steps": [("survey", "Site survey", "Site survey done"), ("permit", "Permit approved", "Permit approved"),
                                          ("install", "Installed", "Panels installed"), ("inspection", "Inspection passed", "Inspection passed"),
                                          ("pto", "Permission to operate", "System turned on")]},
    "roofing": {"label": "Roofing", "steps": [("measure", "Measured", "Measurements taken"), ("permit", "Permit approved", "Permit approved"),
                                              ("install", "Installed", "New roof installed"), ("inspection", "Final inspection", "Final inspection passed")]},
    "hvac": {"label": "HVAC", "steps": [("survey", "Home assessment", "Home assessment done"), ("install", "Installed", "System installed"),
                                        ("inspection", "Inspection passed", "Inspection passed")]},
    "windows": {"label": "Windows & doors", "steps": [("measure", "Measured", "Measurements taken"), ("ordered", "Ordered", "Order placed"),
                                                      ("install", "Installed", "Installed")]},
    "pest": {"label": "Pest control", "steps": [("install", "First service", "First service done"),
                                                ("follow_up", "Follow-up service", "Follow-up service done")]},
    "internet": {"label": "Internet & TV", "steps": [("install", "Installed", "Installed"), ("activated", "Service active", "Service is active")]},
}
DEFAULT_TRADE = "general"
STEP_OVERDUE_DAYS = 7  # a step after the install still not done this long after it: the job needs the rep


def new_code(n: int = 16) -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(n))


def _d(value) -> date | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value.astimezone(LOCAL_TZ).date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _dt(value) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def _local_day(value) -> date | None:
    """The Pacific-time day of a timestamp (the server runs on UTC)."""
    at = _dt(value)
    return at.astimezone(LOCAL_TZ).date() if at else None


# --------------------------------------------------------------------------- #
# Pure logic
# --------------------------------------------------------------------------- #
def add_business_days(start: date, n: int) -> date:
    """The last day of an n-business-day window after `start`. Business days are Monday to Saturday, as in the
    FTC's door-to-door Cooling-Off Rule (Sundays skipped; holidays aren't, so reps can lengthen the window)."""
    d, left = start, max(0, int(n))
    while left:
        d += timedelta(days=1)
        if d.weekday() != 6:
            left -= 1
    return d


def cancel_window_end(signed_on: date, business_days: int) -> date | None:
    return add_business_days(signed_on, business_days) if business_days > 0 else None


def clean_settings(body: dict) -> dict:
    def num(key, low, high):
        try:
            v = int(body.get(key) if body.get(key) is not None else DEFAULT_SETTINGS[key])
        except (TypeError, ValueError) as exc:
            raise HTTPException(422, "Days must be whole numbers.") from exc
        if not low <= v <= high:
            raise HTTPException(422, f"Pick {low} to {high} days.")
        return v
    return {"cancel_business_days": num("cancel_business_days", 0, 30), "unscheduled_days": num("unscheduled_days", 1, 90),
            "hold_days": num("hold_days", 1, 180), "email_alerts": body.get("email_alerts") is not False,
            "review_url": clean_review_url(body.get("review_url")), "trade": clean_trade(body.get("trade")) or DEFAULT_TRADE}


def clean_trade(value) -> str | None:
    """A trade key, or None for blank (a job then uses the rep's default)."""
    t = str(value or "").strip()
    if not t:
        return None
    if t not in TRADES:
        raise HTTPException(422, "Pick a trade from the list.")
    return t


def trade_of(job: dict, prefs: dict) -> str:
    t = job.get("trade") or prefs.get("trade") or DEFAULT_TRADE
    return t if t in TRADES else DEFAULT_TRADE


def job_steps(job: dict, trade: str) -> list[dict]:
    """The trade's steps with the day each was done. Steps before the install count as done once it's installed."""
    done = job.get("steps") if isinstance(job.get("steps"), dict) else {}
    installed = job.get("installed_on")
    keys = [k for k, _, _ in TRADES[trade]["steps"]]
    before = keys[:keys.index("install")]
    out = []
    for key, label, customer in TRADES[trade]["steps"]:
        on = installed if key == "install" else done.get(key)
        out.append({"key": key, "label": label, "customer_label": customer, "done_on": on,
                    "done": bool(on) or (key in before and bool(installed)), "after_install": key not in before and key != "install"})
    return out


def next_step(steps: list[dict]) -> dict | None:
    return next((st for st in steps if not st["done"]), None)


def clean_step(trade: str, key: str) -> dict:
    step = next((st for st in TRADES[trade]["steps"] if st[0] == key), None)
    if not step:
        raise HTTPException(422, "That step isn't part of this job's trade.")
    if key == "install":
        raise HTTPException(422, "Use Mark installed for the install.")
    return {"key": step[0], "label": step[1]}


def clean_review_url(value) -> str:
    """Where the rep wants reviews: their Google Business review link, Yelp, the company's page... Any web address."""
    url = str(value or "").strip()
    if not url:
        return ""
    if not re.match(r"^https?://[^\s/$.?#][^\s]*$", url) or len(url) > 500:
        raise HTTPException(422, "The review link should be a web address starting with https://.")
    return url


def clean_job(body: dict, partial: bool = False) -> dict:
    """The fields a rep can type. `partial`: only those present (an edit)."""
    out: dict = {}

    def text(key, n):
        if key in body or not partial:
            out[key] = str(body.get(key) or "").strip()[:n] or None
    for key, n in (("customer_phone", 40), ("customer_email", 160), ("address", 200)):
        text(key, n)
    if "product" in body or not partial:
        out["product"] = str(body.get("product") or "").strip()[:200]
    if "note" in body or not partial:
        out["note"] = str(body.get("note") or "").strip()[:4000]
    if "trade" in body:
        out["trade"] = clean_trade(body.get("trade"))
    if "customer_name" in body or not partial:
        name = str(body.get("customer_name") or "").strip()[:120]
        if not name:
            raise HTTPException(422, "Add the customer's name.")
        out["customer_name"] = name
    if out.get("customer_email") and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", out["customer_email"]):
        raise HTTPException(422, "That email doesn't look right.")
    for key in ("signed_on", "install_on"):
        if key in body or (not partial and key == "signed_on"):
            raw = body.get(key)
            if raw in (None, "") and key == "signed_on":
                raise HTTPException(422, "Pick the day it was signed.")
            out[key] = _d(raw).isoformat() if raw not in (None, "") and _d(raw) else None
            if raw not in (None, "") and not out[key]:
                raise HTTPException(422, "Pick a valid date.")
    return out


def safe_on(job: dict, sale: dict | None) -> date | None:
    """When the commission is safe from clawback: the end of the sale's clawback window (counted from the sale date,
    as Payday's timeline does), or the install date when there's no window. None until it's installed."""
    installed = _d(job.get("installed_on"))
    if not installed:
        return None
    window = int((sale or {}).get("clawback_days") or 0)
    sold = _d((sale or {}).get("sold_on")) or _d(job.get("signed_on"))
    return max(installed, sold + timedelta(days=window)) if window and sold else installed


def stage(job: dict, today: date, sale: dict | None = None) -> str:
    if job.get("cancelled_on"):
        return "cancelled"
    if job.get("installed_on"):
        s = safe_on(job, sale)
        return "safe" if s and s <= today else "installed"
    if job.get("on_hold"):
        return "on_hold"
    if job.get("install_on"):
        return "scheduled"
    end = _d(job.get("cancel_window_ends"))
    if end and today <= end:
        return "cooling_off"
    return "sold"


def _days(n: int) -> str:
    return f"{n} day{'s' if n != 1 else ''}"


def _day(d: date) -> str:
    return f"{d.strftime('%a %b')} {d.day}"


def risks(job: dict, today: date, prefs: dict, sale: dict | None = None) -> list[dict]:
    """Why a job needs the rep, most urgent first: [{code, text}]. Empty means it's on track."""
    st = stage(job, today, sale)
    if st in ("cancelled", "safe"):
        return []
    out = []
    contact = _local_day(job.get("last_contact_at"))
    asked = _dt(job.get("customer_request_at"))
    if asked and (not _dt(job.get("last_contact_at")) or _dt(job["last_contact_at"]) < asked):
        out.append({"code": "customer_waiting", "text": "The customer sent a question on their status page. Get back to them."})
    signed = _d(job.get("signed_on")) or today
    if st == "cooling_off" and not (contact and contact >= signed):
        end = _d(job["cancel_window_ends"])
        when = "today" if end == today else _day(end)
        out.append({"code": "cooling_off_no_contact", "text": f"They can still cancel until {when}. Check in so they stay excited."})
    if st == "scheduled" and (inst := _d(job.get("install_on"))) and inst < today:
        out.append({"code": "install_passed", "text": f"The install was set for {_day(inst)}. Did it happen? Mark it installed or reschedule."})
    if st == "sold" and (today - signed).days >= int(prefs.get("unscheduled_days") or 7):
        out.append({"code": "unscheduled", "text": f"Signed {_days((today - signed).days)} ago and still no install date."})
    held = _local_day(job.get("held_at"))
    if st == "on_hold" and held and (today - held).days >= int(prefs.get("hold_days") or 14):
        out.append({"code": "long_hold", "text": f"On hold for {_days((today - held).days)}. Jobs left on hold tend to cancel."})
    installed = _d(job.get("installed_on"))
    if st == "installed" and installed and "steps" in job and (today - installed).days >= STEP_OVERDUE_DAYS:
        waiting = next_step(job_steps(job, trade_of(job, prefs)))
        if waiting and waiting["after_install"]:
            out.append({"code": f"step_overdue:{waiting['key']}",
                        "text": f"Installed {_days((today - installed).days)} ago and {waiting['label']} isn't checked off yet."})
    return out


def referral_ready(job: dict, st: str) -> bool:
    """Safe from clawback and no referral asked yet: the moment to ask a happy customer for friends."""
    return st == "safe" and not job.get("referral_asked_at")


def review_ready(job: dict, st: str) -> bool:
    """Safe and no review asked yet (False before migration 040, when the job has no review_asked_at)."""
    return st == "safe" and "review_asked_at" in job and not job.get("review_asked_at")


def review_message(job: dict, url: str) -> str:
    first = (job.get("customer_name") or "").split()[0] if job.get("customer_name") else ""
    what = f" for {job['product']}" if job.get("product") else ""
    return (f"Hi {first}, thanks again for choosing me{what}! If you have a minute, would you leave a quick review? "
            f"It really helps me and takes about 30 seconds: {url}").replace("Hi ,", "Hi,")


def referral_link(code: str) -> str:
    return f"{REFERRAL_URL}/r/?c={code}"


def referral_message(job: dict, link: str, reward: str | None = None) -> str:
    """The text the rep sends (they can edit it before it goes)."""
    first = (job.get("customer_name") or "").split()[0] if job.get("customer_name") else ""
    what = job.get("product") or "everything"
    thanks = f" As a thank-you, I'll send you {reward} for each friend who signs up." if reward else ""
    return (f"Hi {first}, glad {what} is all set up and working well! If you know anyone who'd like the same, "
            f"would you pass along my link? They'll get the same care you did.{thanks} {link}").replace("Hi ,", "Hi,")


def enrich(job: dict, today: date, prefs: dict, sale: dict | None) -> dict:
    st = stage(job, today, sale)
    s = safe_on(job, sale)
    commission = round(float((sale or {}).get("commission") or 0), 2) if (sale or {}).get("status") in ("pending", "paid", None) else 0.0
    trade = trade_of(job, prefs)
    steps = job_steps(job, trade) if "steps" in job else None   # None before migration 041
    nxt = next_step(steps) if steps and st not in ("cancelled",) else None
    return {**job, "stage": st, "stage_label": STAGE_LABEL[st], "risks": risks(job, today, prefs, sale),
            "trade_used": trade, "step_list": steps, "next_step": nxt["label"] if nxt else None,
            "safe_on": s.isoformat() if s else None, "commission": commission if sale else None,
            "sale_status": (sale or {}).get("status"), "status_url": f"{PAYDAY_URL}/s/?c={job['status_code']}",
            "referral_ready": referral_ready(job, st), "review_ready": review_ready(job, st)}


def board(jobs: list[dict], sales: list[dict], today: date, prefs: dict) -> dict:
    by_sale = {s["id"]: s for s in sales}
    rows = [enrich(j, today, prefs, by_sale.get(j.get("payday_sale_id"))) for j in jobs]
    flagged = [r for r in rows if r["risks"]]
    ready = [r for r in rows if r["referral_ready"]]
    review = [r for r in rows if r["review_ready"]]
    counts = {st: sum(1 for r in rows if r["stage"] == st) for st in STAGES}
    return {"jobs": rows, "counts": counts,
            "at_risk": {"jobs": len(flagged), "commission": round(sum(r["commission"] or 0 for r in flagged), 2)},
            "open": sum(1 for r in rows if r["stage"] in OPEN_STAGES),
            "referral_ready": len(ready), "review_ready": len(review),
            "installs_this_week": sum(1 for r in rows if r["stage"] == "scheduled" and (d := _d(r.get("install_on")))
                                      and today <= d <= today + timedelta(days=6))}


def open_count(jobs: list[dict], sales: list[dict], today: date) -> int:
    by_sale = {s["id"]: s for s in sales}
    return sum(1 for j in jobs if stage(j, today, by_sale.get(j.get("payday_sale_id"))) in OPEN_STAGES)


def job_from_quote(q: dict, signed_on: date, sale_id: int | None, prefs: dict) -> dict:
    return {"quote_id": q["id"], "payday_sale_id": sale_id, "prospect_id": q.get("prospect_id"),
            "customer_name": q["customer_name"], "customer_phone": q.get("customer_phone"),
            "customer_email": q.get("customer_email"), "address": q.get("address"), "product": q.get("title") or "",
            "signed_on": signed_on.isoformat(),
            "cancel_window_ends": _iso(cancel_window_end(signed_on, int(prefs.get("cancel_business_days") or 0)))}


def job_from_sale(sale: dict, prefs: dict) -> dict:
    signed = _d(sale.get("sold_on")) or date.today()
    return {"payday_sale_id": sale["id"], "prospect_id": sale.get("prospect_id"), "customer_name": sale.get("customer") or "Customer",
            "product": sale.get("product") or "", "signed_on": signed.isoformat(), "installed_on": sale.get("installed_on"),
            "cancel_window_ends": _iso(cancel_window_end(signed, int(prefs.get("cancel_business_days") or 0)))}


def _iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


def cancel_status(sale: dict, payouts: list[dict]) -> str:
    """What the Payday sale becomes when its job is cancelled: clawed back if any of it was paid, else cancelled."""
    if sale.get("status") == "paid" or any(p.get("status") == "paid" for p in payouts):
        return "clawed_back"
    return "cancelled"


def public_view(job: dict, profile: dict, prefs: dict | None = None) -> dict:
    """What the customer sees: progress, install date and who to call. No money, no Payday. With migration 041 the
    steps follow the job's trade (solar: survey, permit, install, inspection, turned on)."""
    installed = bool(job.get("installed_on"))
    scheduled = ("Install scheduled", bool(job.get("install_on")) or installed)
    if "steps" in job:
        trade_steps = job_steps(job, trade_of(job, prefs or {}))
        steps = [("Signed", True)]
        for st in trade_steps:
            if st["key"] == "install":
                steps.append(scheduled)
            steps.append((st["customer_label"], st["done"]))
    else:
        steps = [("Signed", True), scheduled, ("Installed", installed)]
    first = (job.get("customer_name") or "").split()[0] if job.get("customer_name") else ""
    return {"customer_first_name": first, "product": job.get("product") or "", "signed_on": job.get("signed_on"),
            "install_on": job.get("install_on"), "installed_on": job.get("installed_on"),
            "cancelled": bool(job.get("cancelled_on")), "on_hold": bool(job.get("on_hold")),
            "steps": [{"label": label, "done": done} for label, done in steps],
            "company": profile.get("company") or "", "rep": profile.get("rep_name") or "", "rep_phone": profile.get("phone") or ""}


def clean_message(body: dict) -> dict:
    kind = body.get("kind")
    if kind not in ("question", "reschedule"):
        raise HTTPException(422, "Pick question or reschedule.")
    text = str(body.get("text") or "").strip()[:1000]
    if len(text) < 2:
        raise HTTPException(422, "Write a short message.")
    reply = str(body.get("reply_to") or "").strip()[:160]
    return {"kind": kind, "text": text, "reply_to": reply}


def message_email(job: dict, msg: dict) -> tuple[str, str, str]:
    """(subject, text, html) for the rep when a customer writes from the status page."""
    what = "wants to reschedule" if msg["kind"] == "reschedule" else "has a question"
    subject = f"{job['customer_name']} {what}"
    link = f"{PAYDAY_URL}/jobs/?job={job['id']}"
    contact = " · ".join(x for x in (msg.get("reply_to"), job.get("customer_phone"), job.get("customer_email")) if x)
    text = (f"{job['customer_name']} {what} (from their install status page):\n\n{msg['text']}\n\n"
            f"{('Reach them: ' + contact) if contact else ''}\n\nOpen the job: {link}\n")
    esc = html.escape
    body = (f"<p><b>{esc(job['customer_name'])}</b> {esc(what)} (from their install status page):</p>"
            f"<blockquote style='border-left:3px solid #1f7a4d;margin:0;padding:4px 12px'>{esc(msg['text'])}</blockquote>"
            f"{f'<p>Reach them: {esc(contact)}</p>' if contact else ''}<p><a href='{esc(link)}'>Open the job in Payday</a></p>")
    return subject, text, body


# ---- Morning email: jobs that need the rep ----------------------------------------------------------
def alert_items(rows: list[dict], today: date, prefs: dict | None = None) -> list[dict]:
    """Flagged jobs, installs today and Safe jobs to ask, each with a stable key so the same thing isn't emailed twice.
    A job ready for both a referral and a review is one line (its review key is marked as sent with it). Review asks
    are only emailed once the rep has set a review link."""
    items = []
    for r in rows:
        for rk in r["risks"]:
            items.append({"key": f"{r['id']}:{rk['code']}", "job": r, "text": rk["text"]})
        if r["stage"] == "scheduled" and _d(r.get("install_on")) == today:
            items.append({"key": f"{r['id']}:install_today:{today.isoformat()}", "job": r, "text": "Install is today."})
        review = bool(r.get("review_ready") and (prefs or {}).get("review_url"))
        if r.get("referral_ready"):
            items.append({"key": f"{r['id']}:referral_ready", "job": r,
                          "extra_keys": [f"{r['id']}:review_ready"] if review else [],
                          "text": "Safe from clawback now. A good time to ask for a referral" + (" and a review." if review else ".")})
        elif review:
            items.append({"key": f"{r['id']}:review_ready", "job": r, "text": "Safe from clawback now. A good time to ask for a review."})
    return items


def decide(items: list[dict], state: dict) -> list[dict]:
    """The items not emailed before. Nothing when the rep turned the emails off."""
    if state.get("email_alerts") is False:
        return []
    seen = set(state.get("alert_keys") or [])
    return [i for i in items if i["key"] not in seen]


def build_email(new: list[dict], at_risk_commission: float) -> tuple[str, str, str]:
    n = len(new)
    subject = (f"Jobs: {new[0]['job']['customer_name']}: {new[0]['text'].split('.')[0]}" if n == 1
               else f"Jobs: {n} things need you today")
    link = f"{PAYDAY_URL}/jobs/"
    money = f"${at_risk_commission:,.0f}"
    lead = f"{money} of commission is on jobs that need attention." if at_risk_commission else "Here's what needs you today."
    text = "\n".join([lead, "", *[f"- {i['job']['customer_name']}: {i['text']}" for i in new[:20]], "",
                      f"Open your jobs: {link}", f"Turn these emails off on the Jobs page: {link}#settings"])
    esc = html.escape
    rows = "".join(f"<tr><td style='padding:8px 0;border-top:1px solid #e2e6e3'><b>{esc(i['job']['customer_name'])}</b><br>"
                   f"<span style='color:#5f6b66;font-size:13px'>{esc(i['text'])}</span></td></tr>" for i in new[:20])
    body = f"""<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:auto;color:#17201c">
<h2 style="margin:0 0 6px">🔧 Your jobs today</h2>
<p style="margin:0 0 14px;color:#5f6b66">{esc(lead)}</p>
<table style="width:100%;border-collapse:collapse">{rows}</table>
<p style="margin:18px 0 8px"><a href="{link}" style="background:#1f7a4d;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Open your jobs</a></p>
<p style="color:#5f6b66;font-size:12px;margin-top:24px">Payday by HS Finest · <a href="{link}#settings" style="color:#5f6b66">Turn these emails off</a></p>
</div>"""
    return subject, text, body


# --------------------------------------------------------------------------- #
# Supabase (service key)
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Payday is not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and "aftercare" in r.text
                                and ("does not exist" in r.text or "PGRST205" in r.text)):
        raise HTTPException(503, "Jobs aren't set up yet: run migrations/038_aftercare.sql in Supabase.")
    if r.status_code == 409:
        raise HTTPException(409, "That sale already has a job.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


_extra = {"tier": 0, "checked": 0.0}


def _missing_column(r) -> bool:
    return r.status_code == 400 and ("column" in r.text.lower() or "42703" in r.text or "PGRST204" in r.text)


def _with_fields(call):
    """Run `call(select)` with the newest job columns (migrations 039, 040), stepping back to older ones while a
    migration isn't run (checked again every 10 minutes, so running it needs no restart)."""
    import time  # noqa: PLC0415

    if _extra["tier"] and time.time() - _extra["checked"] > 600:
        _extra["tier"] = 0
    while True:
        r = call(JOB_FIELDS + _JOB_TIERS[_extra["tier"]])
        if not _missing_column(r) or _extra["tier"] == len(_JOB_TIERS) - 1:
            return r
        _extra.update(tier=_extra["tier"] + 1, checked=time.time())


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_prefs(settings: Settings, user_id: str, with_state: bool = False) -> dict:
    cols = "cancel_business_days,unscheduled_days,hold_days,email_alerts" + (",alert_keys,alerted_on" if with_state else "")

    for extra, _keys in _SETTINGS_TIERS:  # newest columns first, older ones while a migration isn't run
        r = requests.get(_url(settings, "aftercare_settings"), headers=_headers(settings),
                         params={"select": cols + extra, "user_id": f"eq.{user_id}"}, timeout=20)
        if not _missing_column(r):
            break
    _check(r)
    rows = r.json()
    return {**DEFAULT_SETTINGS, **({"alert_keys": [], "alerted_on": None} if with_state else {}), **(rows[0] if rows else {})}


def save_prefs(settings: Settings, user_id: str, prefs: dict) -> dict:
    def post(row):
        return requests.post(_url(settings, "aftercare_settings"), headers=_headers(settings, {"Prefer": "resolution=merge-duplicates"}),
                             params={"on_conflict": "user_id"}, json=[{**row, "user_id": user_id, "updated_at": now_iso()}], timeout=20)
    newest = set(_SETTINGS_TIERS[0][1])
    r = post(prefs)
    for _extra, keys in _SETTINGS_TIERS[1:]:
        if not (_missing_column(r) and newest & prefs.keys()):
            break
        dropped = {k for k in newest - set(keys) if k in prefs}   # columns a migration behind doesn't have yet
        if prefs.get("trade", DEFAULT_TRADE) != DEFAULT_TRADE and "trade" in dropped:
            raise HTTPException(503, "Run migrations/041_aftercare_trade_steps.sql in Supabase to pick a trade.")
        if prefs.get("review_url") and "review_url" in dropped:
            raise HTTPException(503, "Run migrations/040_aftercare_reviews.sql in Supabase to save a review link.")
        r = post({k: v for k, v in prefs.items() if k not in dropped})
    _check(r)
    return get_prefs(settings, user_id)


def save_alert_state(settings: Settings, user_id: str, keys: list[str], today: date) -> None:
    save_prefs(settings, user_id, {"alert_keys": keys[-500:], "alerted_on": today.isoformat()})


def list_jobs(settings: Settings, user: User) -> list[dict]:
    r = _with_fields(lambda f: requests.get(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                                            params={"select": f, "owner_user_id": f"eq.{user.id}", "order": "signed_on.desc,id.desc",
                                                    "limit": "2000"}, timeout=20))
    _check(r)
    return r.json()


def get_job(settings: Settings, user: User, job_id: int) -> dict:
    r = _with_fields(lambda f: requests.get(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                                            params={"select": f, "owner_user_id": f"eq.{user.id}", "id": f"eq.{job_id}"}, timeout=20))
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Job not found.")
    return rows[0]


def job_for_sale(settings: Settings, user: User, sale_id: int) -> dict | None:
    """The job tracking a Payday sale, or None (also when Jobs can't be reached: the sale itself still saves)."""
    try:
        r = _with_fields(lambda f: requests.get(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                                                params={"select": f, "owner_user_id": f"eq.{user.id}",
                                                        "payday_sale_id": f"eq.{sale_id}"}, timeout=20))
        if r.status_code >= 400:
            return None  # before migration 038: there are no jobs to keep in step
        rows = r.json()
        return rows[0] if rows else None
    except Exception as exc:  # noqa: BLE001
        log.warning("Aftercare: job for sale %s not read: %s", sale_id, exc)
        return None


def create_job(settings: Settings, user: User, job: dict) -> dict:
    row = {**job, "owner_user_id": user.id, "owner_email": user.email or "", "status_code": new_code()}
    r = _with_fields(lambda f: requests.post(_url(settings, "aftercare_jobs"),
                                             headers=_headers(settings, {"Prefer": "return=representation"}),
                                             params={"select": f}, json=[row], timeout=20))
    _check(r)
    created = r.json()[0]
    add_event(settings, user, created["id"], "created", {"from": "closer" if job.get("quote_id") else
                                                         "payday" if job.get("payday_sale_id") else "manual"})
    return created


def update_job(settings: Settings, user: User, job_id: int, fields: dict) -> dict:
    r = _with_fields(lambda f: requests.patch(_url(settings, "aftercare_jobs"),
                                              headers=_headers(settings, {"Prefer": "return=representation"}),
                                              params={"id": f"eq.{job_id}", "owner_user_id": f"eq.{user.id}", "select": f},
                                              json={**fields, "updated_at": now_iso()}, timeout=20))
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Job not found.")
    return rows[0]


def delete_job(settings: Settings, user: User, job_id: int) -> None:
    r = requests.delete(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                        params={"id": f"eq.{job_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def add_event(settings: Settings, user: User | str, job_id: int, kind: str, detail: dict | None = None) -> None:
    owner = user if isinstance(user, str) else user.id
    try:
        requests.post(_url(settings, "aftercare_events"), headers=_headers(settings),
                      json=[{"owner_user_id": owner, "job_id": job_id, "kind": kind, "detail": detail or {}}], timeout=20)
    except Exception as exc:  # noqa: BLE001 — the history is nice to have; the change itself already saved
        log.warning("Aftercare event not saved: %s", exc)


def list_events(settings: Settings, user: User, job_id: int) -> list[dict]:
    r = requests.get(_url(settings, "aftercare_events"), headers=_headers(settings),
                     params={"select": "id,kind,detail,at", "owner_user_id": f"eq.{user.id}", "job_id": f"eq.{job_id}",
                             "order": "at.desc", "limit": "100"}, timeout=20)
    _check(r)
    return r.json()


def _in(ids: list[str]) -> str:
    return f"in.({','.join(ids)})"


def team_jobs(settings: Settings, owner_ids: list[str], since: date) -> list[dict]:
    """Crew's manager view: the team's open jobs plus any signed, installed or cancelled since `since`."""
    if not owner_ids:
        return []
    s = since.isoformat()
    r = _with_fields(lambda fields: requests.get(
        _url(settings, "aftercare_jobs"), headers=_headers(settings),
        params={"select": fields + ",owner_user_id", "owner_user_id": _in(owner_ids),
                "or": f"(cancelled_on.is.null,signed_on.gte.{s},cancelled_on.gte.{s})", "limit": "20000"}, timeout=30))
    if r.status_code in (404, 400) and "aftercare_jobs" in r.text:  # migration 038 not run: no jobs yet
        return []
    _check(r)
    return r.json()


def team_prefs(settings: Settings, owner_ids: list[str]) -> dict[str, dict]:
    """Each rep's Jobs settings (thresholds, trade), defaults for reps who never saved any."""
    if not owner_ids:
        return {}
    cols = "user_id,cancel_business_days,unscheduled_days,hold_days,email_alerts"
    for extra, _keys in _SETTINGS_TIERS:
        r = requests.get(_url(settings, "aftercare_settings"), headers=_headers(settings),
                         params={"select": cols + extra, "user_id": _in(owner_ids)}, timeout=20)
        if not _missing_column(r):
            break
    rows = r.json() if r.status_code < 400 else []
    saved = {row.pop("user_id"): row for row in rows}
    return {o: {**DEFAULT_SETTINGS, **saved.get(o, {})} for o in owner_ids}


def team_sales(settings: Settings, owner_ids: list[str]) -> list[dict]:
    """The Payday sale fields the job math needs (commission at stake, clawback window)."""
    if not owner_ids:
        return []
    for fields in ("id,owner_user_id,commission,status,sold_on,clawback_days", "id,owner_user_id,commission,status,sold_on"):
        r = requests.get(_url(settings, "payday_sales"), headers=_headers(settings),
                         params={"select": fields, "owner_user_id": _in(owner_ids), "limit": "20000"}, timeout=30)
        if r.status_code != 400:
            break
    return r.json() if r.status_code < 400 else []


def by_code(settings: Settings, code: str) -> dict:
    broken = HTTPException(404, "This status link isn't working. Ask the person who sent it for a new one.")
    if not CODE_RE.match(code or ""):
        raise broken
    r = _with_fields(lambda fields: requests.get(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                                                 params={"select": fields + ",owner_user_id,owner_email", "status_code": f"eq.{code}"},
                                                 timeout=20))
    _check(r)
    rows = r.json()
    if not rows:
        raise broken
    return rows[0]


def mark_seen(settings: Settings, code: str) -> None:
    requests.patch(_url(settings, "aftercare_jobs"), headers=_headers(settings), params={"status_code": f"eq.{code}"},
                   json={"status_seen_at": now_iso()}, timeout=20)


def record_message(settings: Settings, job: dict, msg: dict) -> None:
    requests.patch(_url(settings, "aftercare_jobs"), headers=_headers(settings), params={"id": f"eq.{job['id']}"},
                   json={"customer_request_at": now_iso()}, timeout=20)
    add_event(settings, job["owner_user_id"], job["id"], f"customer_{msg['kind']}", msg)


def owners_with_open_jobs(settings: Settings) -> set[str]:
    r = requests.get(_url(settings, "aftercare_jobs"), headers=_headers(settings),
                     params={"select": "owner_user_id", "cancelled_on": "is.null", "limit": "20000"}, timeout=30)
    if r.status_code >= 400:
        return set()  # before migration 038
    return {row["owner_user_id"] for row in r.json() if row.get("owner_user_id")}


def run_all(settings: Settings, list_sales, now: datetime | None = None, dry_run: bool = False) -> dict:
    """The morning email: one per rep with something new to act on. `list_sales(user)` is Payday's."""
    from api import digest  # noqa: PLC0415 — only its send_email
    from api.payday_alerts import user_email  # noqa: PLC0415

    today = (now or datetime.now(timezone.utc)).astimezone(LOCAL_TZ).date()
    report = {"sent": 0, "skipped": 0, "failed": 0, "errors": []}
    for owner in sorted(owners_with_open_jobs(settings)):
        try:
            user = User(id=owner, email="")
            prefs = get_prefs(settings, owner, with_state=True)
            b = board(list_jobs(settings, user), list_sales(user), today, prefs)
            new = decide(alert_items(b["jobs"], today, prefs), prefs)
            email = user_email(settings, owner) if new else ""
            if not new or not email:
                report["skipped"] += 1
                continue
            subject, text, body = build_email(new, b["at_risk"]["commission"])
            if not dry_run:
                digest.send_email(settings, email, subject, text, body)
                sent = [k for i in new for k in (i["key"], *i.get("extra_keys", []))]
                save_alert_state(settings, owner, list(prefs.get("alert_keys") or []) + sent, today)
            report["sent"] += 1
        except Exception as exc:  # noqa: BLE001 — keep going for the other reps
            report["failed"] += 1
            report["errors"].append(f"{owner[:8]}: {getattr(exc, 'detail', type(exc).__name__)}")
    return report
