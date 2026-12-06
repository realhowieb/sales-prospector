"""Saved pipeline rows in Supabase `pipeline_entries`, scoped to the signed-in user."""
from __future__ import annotations

import logging
import time

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

STAGES = ["New lead", "Contacted", "Qualified", "Won", "Passed"]
FIELDS = ["prospect_id", "name", "category", "stage", "note", "next_follow_up", "last_contacted",
          "call_attempts", "outcome", "updated_at"]
# Added by migrations/022_field_tools.sql. Until that's run, reads and writes quietly skip them.
EXTRA_FIELDS = ["address", "phone", "lat", "lon", "won_at"]
_extra_ok = {"ok": True, "checked": 0.0}


def _use_extra() -> bool:
    # After a failure, try the new columns again every 10 minutes (the migration may have been run).
    return _extra_ok["ok"] or time.time() - _extra_ok["checked"] > 600


def _missing_column(r) -> bool:
    return r.status_code == 400 and ("column" in r.text.lower() or "PGRST204" in r.text)


def _mark_extra(ok: bool) -> None:
    if not ok:
        # Loud, not quiet: without these columns a lead's address and phone are dropped (migrations/022_field_tools.sql).
        logging.getLogger("pipeline").error("pipeline_entries is missing address/phone/lat/lon/won_at: run migrations/022_field_tools.sql")
    _extra_ok.update(ok=ok, checked=time.time())


def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Saving the pipeline is not configured on this server.")
    h = {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
         "Content-Type": "application/json"}
    return {**h, **(extra or {})}


def owner_key(user: User) -> str:
    # Unique per account so the (owner_email, owner_key_hash, prospect_id) index de-duplicates upserts.
    return f"user:{user.id}"


def _check(r) -> None:
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def list_entries(settings: Settings, user: User) -> list[dict]:
    def get(fields: list[str]):
        return requests.get(f"{settings.supabase_url}/rest/v1/pipeline_entries", headers=_headers(settings),
                            params={"select": ",".join(fields), "owner_user_id": f"eq.{user.id}",
                                    "order": "updated_at.desc"}, timeout=20)

    if _use_extra():
        r = get(FIELDS + EXTRA_FIELDS)
        if not _missing_column(r):
            _mark_extra(True)
            _check(r)
            return r.json()
        _mark_extra(False)
    r = get(FIELDS)
    _check(r)
    return r.json()


def upsert_entry(settings: Settings, user: User, prospect_id: str, entry: dict) -> dict:
    row = {
        "owner_email": user.email,
        "owner_key_hash": owner_key(user),
        "owner_user_id": user.id,
        "prospect_id": prospect_id,
        "name": entry.get("name", "")[:200],
        "category": entry.get("category", "")[:120],
        "stage": entry.get("stage") if entry.get("stage") in STAGES else "New lead",
        "note": entry.get("note", "")[:4000],
        "next_follow_up": entry.get("next_follow_up") or None,
        "outcome": entry.get("outcome", "")[:200],
    }
    for key in ("last_contacted", "call_attempts", *EXTRA_FIELDS):  # only when sent, so other saves keep them
        if key in entry:
            row[key] = entry[key]

    def post(body: dict):
        return requests.post(f"{settings.supabase_url}/rest/v1/pipeline_entries",
                             headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                             params={"on_conflict": "owner_email,owner_key_hash,prospect_id"}, json=[body], timeout=20)

    extra = [k for k in EXTRA_FIELDS if k in row]
    if extra and not _use_extra():
        row = {k: v for k, v in row.items() if k not in extra}
    r = post(row)
    if extra and _missing_column(r):
        _mark_extra(False)
        row = {k: v for k, v in row.items() if k not in extra}
        r = post(row)
    _check(r)
    rows = r.json()
    return {k: rows[0].get(k) for k in FIELDS + EXTRA_FIELDS if k in rows[0]} if rows else row


def due_entries(settings: Settings, user_id: str, today: str) -> list[dict]:
    """Saved leads with a follow-up on or before `today` (YYYY-MM-DD), soonest first, for the morning email."""
    r = requests.get(f"{settings.supabase_url}/rest/v1/pipeline_entries", headers=_headers(settings),
                     params={"select": "prospect_id,name,category,stage,next_follow_up,note,call_attempts",
                             "owner_user_id": f"eq.{user_id}", "next_follow_up": f"lte.{today}",
                             "stage": "not.in.(Won,Passed)", "order": "next_follow_up.asc", "limit": "50"},
                     timeout=20)
    _check(r)
    return r.json()


def delete_entry(settings: Settings, user: User, prospect_id: str) -> None:
    r = requests.delete(f"{settings.supabase_url}/rest/v1/pipeline_entries", headers=_headers(settings),
                        params={"owner_user_id": f"eq.{user.id}", "prospect_id": f"eq.{prospect_id}"}, timeout=20)
    _check(r)


def count_entries(settings: Settings, user: User) -> int:
    r = requests.get(f"{settings.supabase_url}/rest/v1/pipeline_entries",
                     headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                     params={"select": "prospect_id", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    total = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(total) if total.isdigit() else len(r.json())


def has_entry(settings: Settings, user: User, prospect_id: str) -> bool:
    r = requests.get(f"{settings.supabase_url}/rest/v1/pipeline_entries", headers=_headers(settings),
                     params={"select": "prospect_id", "owner_user_id": f"eq.{user.id}",
                             "prospect_id": f"eq.{prospect_id}", "limit": "1"}, timeout=20)
    _check(r)
    return bool(r.json())
