"""Door knocks in Supabase `visit_events` (migrations/027_visit_events.sql), one row per door visit.

Logged when a rep taps a visit button (My Pipeline or a saved route). `client_id` comes from the phone, so
a visit sent twice counts once. `stats` is pure so it can be tested without a database.
"""
from __future__ import annotations

from datetime import date, timedelta

import logging

from api import supa_http as requests

from api.auth import User
from api.settings import Settings

OUTCOMES = ["Not home", "Talked to owner", "Come back", "Not interested"]
log = logging.getLogger("firstknock.visits")
ANSWERED = {"Talked to owner", "Come back", "Not interested"}  # someone came to the door


def _headers(settings: Settings, extra: dict | None = None) -> dict:
    key = settings.supabase_service_key
    return {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json", **(extra or {})}


def _url(settings: Settings) -> str:
    return f"{settings.supabase_url}/rest/v1/visit_events"


def clean_outcome(outcome: str) -> str | None:
    return outcome if outcome in OUTCOMES else None


def log_visit(settings: Settings, user: User, prospect_id: str, outcome: str, local_date: date, source: str,
              client_id: str | None) -> bool:
    """Record one knock. Never fails the request it rides on: returns False if it couldn't be saved."""
    if not settings.supabase_service_key or not clean_outcome(outcome):
        return False
    row = {"owner_user_id": user.id, "prospect_id": prospect_id[:200], "outcome": outcome,
           "local_date": local_date.isoformat(), "source": source if source in ("pipeline", "route") else "pipeline",
           "client_id": (client_id or None) and client_id[:80]}
    try:
        r = requests.post(_url(settings), headers=_headers(settings, {"Prefer": "resolution=ignore-duplicates"}),
                          params={"on_conflict": "owner_user_id,client_id"} if row["client_id"] else None,
                          json=[row], timeout=15)
        if r.status_code == 400 and row["client_id"] and _no_conflict_index(r):
            # The database can't use its duplicate rule for "skip if already sent" (migration 028 fixes that):
            # check for the same knock id ourselves, then insert plainly.
            seen = requests.get(_url(settings), headers=_headers(settings),
                                params={"select": "id", "owner_user_id": f"eq.{user.id}",
                                        "client_id": f"eq.{row['client_id']}", "limit": "1"}, timeout=15)
            if seen.status_code < 400 and seen.json():
                return True
            r = requests.post(_url(settings), headers=_headers(settings), json=[row], timeout=15)
    except requests.RequestException as exc:
        _report("Couldn't reach the database to save a door knock", exc)
        return False
    if r.status_code >= 400:
        _report(f"Saving a door knock failed ({r.status_code}): {r.text[:300]}")
        return False
    return True


def move_visits(settings: Settings, user: User, from_id: str, to_id: str) -> bool:
    """Put one lead's door knocks on another (when two cards for the same business are merged). Best effort."""
    if not settings.supabase_service_key:
        return False
    try:
        r = requests.patch(_url(settings), headers=_headers(settings),
                           params={"owner_user_id": f"eq.{user.id}", "prospect_id": f"eq.{from_id}"},
                           json={"prospect_id": to_id[:200]}, timeout=15)
    except requests.RequestException as exc:
        _report("Couldn't reach the database to move door knocks to a merged lead", exc)
        return False
    if r.status_code >= 400:
        _report(f"Moving door knocks to a merged lead failed ({r.status_code}): {r.text[:300]}")
        return False
    return True


def _no_conflict_index(r) -> bool:
    return "42P10" in r.text or "ON CONFLICT" in r.text


def _report(message: str, exc: Exception | None = None) -> None:
    """A knock that can't be saved must not fail the visit, but it must not vanish silently either."""
    log.warning(message)
    try:
        import sentry_sdk

        if exc:
            sentry_sdk.capture_exception(exc)
        else:
            sentry_sdk.capture_message(message, level="warning")
    except ImportError:
        pass


def list_visits(settings: Settings, user_ids: list[str], since: date) -> list[dict]:
    """Knocks by these people on or after `since` (empty if the table isn't set up yet)."""
    if not user_ids or not settings.supabase_service_key:
        return []
    owner = f"eq.{user_ids[0]}" if len(user_ids) == 1 else f"in.({','.join(user_ids)})"
    try:
        r = requests.get(_url(settings), headers=_headers(settings),
                         params={"select": "owner_user_id,prospect_id,outcome,local_date", "owner_user_id": owner,
                                 "local_date": f"gte.{since.isoformat()}", "limit": "50000"}, timeout=30)
    except requests.RequestException as exc:
        _report("Couldn't reach the database to read door knocks", exc)
        return []
    if r.status_code >= 400:
        _report(f"Reading door knocks failed ({r.status_code}): {r.text[:300]}")
        return []
    return r.json()


def _d(value) -> date | None:
    try:
        return date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


def stats(visits: list[dict], wins: list[dict], today: date, days: int = 28) -> dict:
    """A rep's knocking stats: today, this week (from Monday), and one row per day for `days` days.

    wins: pipeline rows with a won_at date. Close rate = wins / leads that answered the door, over the period.
    """
    start = today - timedelta(days=days - 1)
    week_start = today - timedelta(days=today.weekday())
    per_day = {start + timedelta(days=i): {"doors": 0, "answered": 0, "wins": 0} for i in range(days)}

    def bucket(rows, key):
        for r in rows:
            d = _d(r.get(key))
            if d in per_day:
                yield d, r

    for d, v in bucket(visits, "local_date"):
        per_day[d]["doors"] += 1
        per_day[d]["answered"] += v.get("outcome") in ANSWERED
    for d, _ in bucket(wins, "won_at"):
        per_day[d]["wins"] += 1

    def total(lo: date) -> dict:
        rows = [v for d, v in per_day.items() if d >= lo]
        t = {k: sum(r[k] for r in rows) for k in ("doors", "answered", "wins")}
        t["answer_rate"] = round(t["answered"] / t["doors"] * 100) if t["doors"] else None
        t["close_rate"] = round(t["wins"] / t["answered"] * 100) if t["answered"] else None
        return t

    outcomes = {o: 0 for o in OUTCOMES}
    for v in visits:
        if _d(v.get("local_date")) in per_day and v.get("outcome") in outcomes:
            outcomes[v["outcome"]] += 1
    return {
        "today": total(today), "week": total(week_start), "period": total(start), "days": days,
        "by_day": [{"date": d.isoformat(), **c} for d, c in per_day.items()],
        "outcomes": outcomes,
    }
