"""Booked by HS Finest: a booking link for "not a good time, come back later". People pick a slot; it lands on the rep's day.

A rep sets their hours once (`booking_pages`: weekly hours, slot length, buffer, how far ahead, minimum notice, time
zone). The public page booked.hsfinest.com/b/?c=CODE shows the open slots (`open_slots`, which leaves out bookings
already made). A booking (`bookings`) emails a confirmation to both sides, becomes a FirstKnock pipeline lead due that
day (so it shows on the rep's route), and gets a reminder email the morning before, from the daily email job. The
person can cancel from the link in their email. Stored in Supabase (migrations/035_booked.sql), service key only.
"""
from __future__ import annotations

import html
import logging
import re
import secrets
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from api import supa_http as requests
from fastapi import HTTPException

from api import pipeline as pipe
from api.auth import User
from api.settings import Settings

log = logging.getLogger("booked")

FREE_BOOKINGS_PER_MONTH = 10
CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
CODE_RE = re.compile(r"^[abcdefghjkmnpqrstuvwxyz23456789]{10}$")
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
DEFAULT_HOURS = {str(d): [["09:00", "17:00"]] for d in range(5)}   # weekdays 9 to 5
BOOKED_URL = "https://booked.hsfinest.com"
PAGE_FIELDS = "code,display_name,company,title,location_kind,location_note,duration_min,buffer_min,hours,tz,horizon_days,notice_hours,active"
BOOKING_FIELDS = "id,starts_at,ends_at,name,phone,email,address,note,status,prospect_id,created_at"
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def new_code(n: int = 10) -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(n))


def _tz(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "America/Los_Angeles")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("America/Los_Angeles")


# --------------------------------------------------------------------------- #
# Pure logic
# --------------------------------------------------------------------------- #
def clean_page(body: dict) -> dict:
    hours = {}
    for d, spans in (body.get("hours") or {}).items():
        if str(d) not in {str(i) for i in range(7)}:
            continue
        good = []
        for span in spans or []:
            if len(span) == 2 and HHMM.match(str(span[0])) and HHMM.match(str(span[1])) and str(span[0]) < str(span[1]):
                good.append([str(span[0]), str(span[1])])
        if good:
            hours[str(d)] = good[:3]
    if not hours:
        raise HTTPException(422, "Pick at least one day and time you're available.")
    duration = int(body.get("duration_min") or 30)
    if duration not in (15, 20, 30, 45, 60, 90):
        raise HTTPException(422, "Pick a slot length of 15, 20, 30, 45, 60 or 90 minutes.")
    tz = str(body.get("tz") or "America/Los_Angeles")
    _tz(tz)
    return {
        "display_name": str(body.get("display_name") or "").strip()[:80],
        "company": str(body.get("company") or "").strip()[:80],
        "title": str(body.get("title") or "").strip()[:80] or "A quick visit",
        "location_kind": body.get("location_kind") if body.get("location_kind") in ("in_person", "phone") else "in_person",
        "location_note": str(body.get("location_note") or "").strip()[:200],
        "duration_min": duration,
        "buffer_min": max(0, min(int(body.get("buffer_min") or 0), 60)),
        "hours": hours, "tz": tz,
        "horizon_days": max(1, min(int(body.get("horizon_days") or 14), 60)),
        "notice_hours": max(0, min(int(body.get("notice_hours") or 2), 72)),
        "active": body.get("active") is not False,
    }


def open_slots(page: dict, taken: list[tuple[datetime, datetime]], now: datetime) -> list[dict]:
    """The bookable slots, by day in the rep's time zone: [{date, label, times: [{start (ISO, UTC), label}]}]."""
    tz = _tz(page.get("tz"))
    step = timedelta(minutes=int(page["duration_min"]))
    gap = timedelta(minutes=int(page.get("buffer_min") or 0))
    earliest = now + timedelta(hours=int(page.get("notice_hours") or 0))
    today = now.astimezone(tz).date()
    out = []
    for i in range(int(page.get("horizon_days") or 14) + 1):
        d = today + timedelta(days=i)
        times = []
        for start_s, end_s in (page.get("hours") or {}).get(str(d.weekday()), []):
            t = datetime.combine(d, time.fromisoformat(start_s), tz)
            end = datetime.combine(d, time.fromisoformat(end_s), tz)
            while t + step <= end:
                busy = any(t < b_end + gap and b_start - gap < t + step for b_start, b_end in taken)
                if t >= earliest and not busy:
                    times.append({"start": t.astimezone(timezone.utc).isoformat(), "label": t.strftime("%-I:%M %p").lower()})
                t += step
        if times:
            out.append({"date": d.isoformat(), "label": f"{DAYS[d.weekday()]}, {d.strftime('%b')} {d.day}", "times": times})
    return out


def check_slot(page: dict, start: datetime, taken: list[tuple[datetime, datetime]], now: datetime) -> datetime:
    """The slot's end if `start` is open right now, else a 409/422."""
    wanted = start.astimezone(timezone.utc).isoformat()
    for d in open_slots(page, taken, now):
        if any(t["start"] == wanted for t in d["times"]):
            return start + timedelta(minutes=int(page["duration_min"]))
    raise HTTPException(409, "That time isn't available any more. Pick another one.")


def clean_booking(body: dict) -> dict:
    if str(body.get("website") or "").strip():
        raise HTTPException(400, "That didn't go through. Try again.")
    name = str(body.get("name") or "").strip()[:120]
    email = str(body.get("email") or "").strip()[:160]
    phone = re.sub(r"[^\d+()\- .]", "", str(body.get("phone") or ""))[:40].strip()
    if not name:
        raise HTTPException(422, "Add your name.")
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(422, "Add your email so we can send the confirmation and a reminder.")
    return {"name": name, "email": email, "phone": phone or None,
            "address": str(body.get("address") or "").strip()[:200] or None, "note": str(body.get("note") or "").strip()[:500] or None}


def when_label(start: datetime, tz_name: str) -> str:
    t = start.astimezone(_tz(tz_name))
    return f"{DAYS[t.weekday()]}, {t.strftime('%b')} {t.day} at {t.strftime('%-I:%M %p').lower()}"


def lead_for(booking: dict, page: dict, start: datetime) -> dict:
    local = start.astimezone(_tz(page.get("tz")))
    return {"name": booking["name"], "category": f"Booked: {page.get('title') or 'visit'}", "stage": "Contacted",
            "note": " · ".join(x for x in (f"Booked {when_label(start, page.get('tz'))}", booking.get("phone"), booking.get("email"),
                                           booking.get("address"), booking.get("note") and f"They said: {booking['note']}") if x)[:4000],
            "next_follow_up": local.date().isoformat(),
            **({"phone": booking["phone"]} if booking.get("phone") else {}),
            **({"address": booking["address"]} if booking.get("address") else {})}


def calendar_link(page: dict, booking: dict, start: datetime) -> str:
    """An "Add to Google Calendar" link for the person's confirmation email."""
    from urllib.parse import urlencode

    end = start + timedelta(minutes=int(page.get("duration_min") or 30))
    f = lambda d: d.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")  # noqa: E731
    who = page.get("display_name") or "your rep"
    where = booking.get("address") if page.get("location_kind") == "in_person" else "Phone call"
    return "https://calendar.google.com/calendar/render?" + urlencode(
        {"action": "TEMPLATE", "text": f"{page.get('title') or 'Visit'} with {who}", "dates": f"{f(start)}/{f(end)}", "location": where or ""})


def emails(page: dict, booking: dict, start: datetime, cancel_url: str, kind: str = "confirm") -> dict:
    """(to, subject, text, html) for the person and for the rep."""
    who = f"{page.get('display_name') or 'your rep'}{(' at ' + page['company']) if page.get('company') else ''}"
    when = when_label(start, page.get("tz"))
    where = (booking.get("address") or "your address") if page.get("location_kind") == "in_person" else f"by phone ({booking.get('phone') or 'the number you gave'})"
    title = page.get("title") or "visit"
    esc = html.escape
    if kind == "reminder":
        subj = f"Reminder: {title} with {who} tomorrow"
        lead = f"This is a reminder of your {title.lower()} with {who} tomorrow, {when}, {where}."
    else:
        subj = f"Booked: {title} with {who}, {when}"
        lead = f"You're booked for a {title.lower()} with {who} on {when}, {where}."
    cal = calendar_link(page, booking, start)
    text = "\n".join([f"Hi {booking['name'].split()[0]},", "", lead, page.get("location_note") or "", "",
                      f"Add it to your calendar: {cal}", f"Can't make it? Cancel here: {cancel_url}"])
    body = (f"<div style='font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;color:#17201c'>"
            f"<h2 style='margin:0 0 8px'>{esc(subj)}</h2><p>{esc(lead)}</p>"
            + (f"<p style='color:#5f6b66'>{esc(page['location_note'])}</p>" if page.get("location_note") else "")
            + f"<p><a href='{esc(cal)}'>Add it to your calendar</a></p>"
            + f"<p style='color:#5f6b66;font-size:13px'>Can't make it? <a href='{cancel_url}'>Cancel the booking</a>.</p></div>")
    rep_subj = f"New booking: {booking['name']}, {when}" if kind == "confirm" else ""
    rep_text = "\n".join([f"{booking['name']} booked a {title.lower()} for {when}.", "",
                          *[f"{k}: {v}" for k, v in (("Phone", booking.get("phone")), ("Email", booking.get("email")),
                                                      ("Address", booking.get("address")), ("Note", booking.get("note"))) if v],
                          "", "It's in your FirstKnock pipeline for that day."])
    return {"customer": (booking["email"], subj, text, body), "rep": (rep_subj, rep_text)}


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Booked is not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and ("booking" in r.text and ("does not exist" in r.text or "PGRST205" in r.text))):
        raise HTTPException(503, "Booked isn't set up yet: run migrations/035_booked.sql in Supabase.")
    if r.status_code == 409:
        raise HTTPException(409, "That time was just taken. Pick another one.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


def get_page(settings: Settings, user: User) -> dict | None:
    r = requests.get(_url(settings, "booking_pages"), headers=_headers(settings),
                     params={"select": PAGE_FIELDS, "user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    return rows[0] if rows else None


def save_page(settings: Settings, user: User, page: dict) -> dict:
    existing = get_page(settings, user)
    row = {**page, "user_id": user.id, "owner_email": user.email, "updated_at": datetime.now(timezone.utc).isoformat(),
           "code": (existing or {}).get("code") or new_code()}
    r = requests.post(_url(settings, "booking_pages"), headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                      params={"on_conflict": "user_id"}, json=[row], timeout=20)
    _check(r)
    return {k: r.json()[0].get(k) for k in PAGE_FIELDS.split(",")}


def page_by_code(settings: Settings, code: str) -> dict:
    if not CODE_RE.match(code or ""):
        raise HTTPException(404, "This booking link isn't working. Ask the person who sent it for a new one.")
    r = requests.get(_url(settings, "booking_pages"), headers=_headers(settings),
                     params={"select": PAGE_FIELDS + ",user_id,owner_email", "code": f"eq.{code}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows or rows[0].get("active") is False:
        raise HTTPException(404, "This booking link isn't working. Ask the person who sent it for a new one.")
    return rows[0]


def taken(settings: Settings, owner_id: str, since: datetime) -> list[tuple[datetime, datetime]]:
    r = requests.get(_url(settings, "bookings"), headers=_headers(settings),
                     params={"select": "starts_at,ends_at", "owner_user_id": f"eq.{owner_id}", "status": "eq.booked",
                             "ends_at": f"gte.{since.isoformat()}", "limit": "2000"}, timeout=20)
    _check(r)
    return [(datetime.fromisoformat(b["starts_at"]), datetime.fromisoformat(b["ends_at"])) for b in r.json()]


def list_bookings(settings: Settings, user: User, since: datetime) -> list[dict]:
    r = requests.get(_url(settings, "bookings"), headers=_headers(settings),
                     params={"select": BOOKING_FIELDS, "owner_user_id": f"eq.{user.id}", "starts_at": f"gte.{since.isoformat()}",
                             "order": "starts_at.asc", "limit": "500"}, timeout=20)
    _check(r)
    return r.json()


def count_month(settings: Settings, owner_id: str, now: datetime) -> int:
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    r = requests.get(_url(settings, "bookings"), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                     params={"select": "id", "owner_user_id": f"eq.{owner_id}", "created_at": f"gte.{first.isoformat()}"}, timeout=20)
    _check(r)
    n = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(n) if n.isdigit() else len(r.json())


def owner_is_pro(settings: Settings, owner_id: str) -> bool:
    from api import billing  # local import: keep this module light

    try:
        r = requests.get(f"{settings.supabase_url}/auth/v1/admin/users/{owner_id}", headers=_headers(settings), timeout=15)
        return billing.is_pro((r.json() if r.status_code == 200 else {}).get("app_metadata"))
    except Exception:  # noqa: BLE001
        return False


def _send(settings: Settings, to: str, subject: str, text: str, body: str) -> bool:
    """Send an email; a failure is logged, never fatal (the booking stands)."""
    from api import digest

    try:
        digest.send_email(settings, to, subject, text, body)
        return True
    except Exception as exc:  # noqa: BLE001
        log.warning("Booked email to %s failed: %s", to.split("@")[-1], getattr(exc, "detail", exc))
        return False


def book(settings: Settings, code: str, body: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    page = page_by_code(settings, code)
    person = clean_booking(body)
    try:
        start = datetime.fromisoformat(str(body.get("start")).replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(422, "Pick a time.") from exc
    if start.tzinfo is None:
        raise HTTPException(422, "Pick a time.")
    if not owner_is_pro(settings, page["user_id"]) and count_month(settings, page["user_id"], now) >= FREE_BOOKINGS_PER_MONTH:
        raise HTTPException(409, "This calendar is full for the month. Contact them directly.")
    end = check_slot(page, start, taken(settings, page["user_id"], now), now)
    token = new_code(24)
    r = requests.post(_url(settings, "bookings"), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**person, "owner_user_id": page["user_id"], "page_code": code, "starts_at": start.astimezone(timezone.utc).isoformat(),
                             "ends_at": end.astimezone(timezone.utc).isoformat(), "status": "booked", "cancel_token": token}], timeout=20)
    _check(r)
    row = r.json()[0]
    prospect_id = f"book-{row['id']}"
    owner = User(id=page["user_id"], email=page.get("owner_email") or "")
    try:
        pipe.upsert_entry(settings, owner, prospect_id, lead_for(person, page, start))
        requests.patch(_url(settings, "bookings"), headers=_headers(settings), params={"id": f"eq.{row['id']}"},
                       json={"prospect_id": prospect_id}, timeout=20)
    except Exception as exc:  # noqa: BLE001 — the booking stands even if the pipeline is unreachable
        log.warning("Booked: pipeline lead not added: %s", getattr(exc, "detail", exc))
    cancel_url = f"{BOOKED_URL}/b/cancel/?t={token}"
    mail = emails(page, person, start, cancel_url)
    _send(settings, *mail["customer"])
    if page.get("owner_email"):
        _send(settings, page["owner_email"], mail["rep"][0], mail["rep"][1], "<pre style='font-family:inherit'>" + html.escape(mail["rep"][1]) + "</pre>")
    return {"ok": True, "when": when_label(start, page.get("tz")), "starts_at": start.astimezone(timezone.utc).isoformat(),
            "ends_at": end.astimezone(timezone.utc).isoformat(), "with": page.get("display_name") or "", "title": page.get("title") or ""}


def cancel_by_token(settings: Settings, token: str) -> dict:
    if not re.match(r"^[abcdefghjkmnpqrstuvwxyz23456789]{24}$", token or ""):
        raise HTTPException(404, "That cancel link isn't valid.")
    r = requests.patch(_url(settings, "bookings"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"cancel_token": f"eq.{token}", "status": "eq.booked"}, json={"status": "cancelled"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "That booking is already cancelled, or the link isn't valid.")
    _note_cancel(settings, rows[0], by="them")
    return {"ok": True}


def cancel_by_rep(settings: Settings, user: User, booking_id: int) -> dict:
    r = requests.patch(_url(settings, "bookings"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{booking_id}", "owner_user_id": f"eq.{user.id}", "status": "eq.booked"},
                       json={"status": "cancelled"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Booking not found.")
    b = rows[0]
    page = get_page(settings, user) or {}
    who = page.get("display_name") or "Your rep"
    when = when_label(datetime.fromisoformat(b["starts_at"]), page.get("tz"))
    _send(settings, b["email"], f"Cancelled: {page.get('title') or 'visit'} on {when}",
          f"Hi {b['name'].split()[0]},\n\n{who} had to cancel your booking for {when}. They'll be in touch to find another time.",
          f"<p>Hi {html.escape(b['name'].split()[0])},</p><p>{html.escape(who)} had to cancel your booking for {html.escape(when)}. "
          "They'll be in touch to find another time.</p>")
    _note_cancel(settings, b, by="you")
    return {"ok": True}


def _note_cancel(settings: Settings, booking: dict, by: str) -> None:
    """Mark the pipeline lead so the rep doesn't drive out for nothing."""
    if not booking.get("prospect_id"):
        return
    requests.patch(f"{settings.supabase_url}/rest/v1/pipeline_entries", headers=_headers(settings),
                   params={"prospect_id": f"eq.{booking['prospect_id']}", "owner_user_id": f"eq.{booking['owner_user_id']}"},
                   json={"next_follow_up": None, "outcome": f"Booking cancelled by {by}"}, timeout=20)


def send_reminders(settings: Settings, now: datetime | None = None, dry_run: bool = False) -> dict:
    """Daily: email everyone booked for tomorrow (in the rep's time zone) a reminder, once."""
    now = now or datetime.now(timezone.utc)
    report = {"sent": 0, "failed": 0}
    r = requests.get(_url(settings, "bookings"), headers=_headers(settings),
                     params={"select": "id,owner_user_id,page_code,starts_at,name,email,phone,address,note", "status": "eq.booked",
                             "reminded_at": "is.null", "starts_at": f"gte.{now.isoformat()}", "limit": "2000"}, timeout=30)
    if r.status_code >= 400:
        return {**report, "errors": ["Booked isn't set up yet (migrations/035_booked.sql)."]}
    pages: dict[str, dict] = {}
    for b in r.json():
        if b["page_code"] not in pages:
            try:
                pages[b["page_code"]] = page_by_code(settings, b["page_code"])
            except HTTPException:
                continue
        page = pages[b["page_code"]]
        start = datetime.fromisoformat(b["starts_at"])
        tz = _tz(page.get("tz"))
        if start.astimezone(tz).date() != now.astimezone(tz).date() + timedelta(days=1):
            continue
        token_r = requests.get(_url(settings, "bookings"), headers=_headers(settings), params={"select": "cancel_token", "id": f"eq.{b['id']}"}, timeout=20)
        token = (token_r.json() or [{}])[0].get("cancel_token", "") if token_r.status_code < 400 else ""
        mail = emails(page, b, start, f"{BOOKED_URL}/b/cancel/?t={token}", kind="reminder")
        if dry_run or _send(settings, *mail["customer"]):
            if not dry_run:
                requests.patch(_url(settings, "bookings"), headers=_headers(settings), params={"id": f"eq.{b['id']}"},
                               json={"reminded_at": now.isoformat()}, timeout=20)
            report["sent"] += 1
        else:
            report["failed"] += 1
    return report
