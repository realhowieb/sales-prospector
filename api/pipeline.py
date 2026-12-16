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
# Added by migrations/042_pipeline_email.sql, on its own: a missing email column never stops addresses saving.
EMAIL_FIELDS = ["email"]
_email_ok = {"ok": True, "checked": 0.0}


def _use(state: dict) -> bool:
    # After a failure, try the new columns again every 10 minutes (the migration may have been run).
    return state["ok"] or time.time() - state["checked"] > 600


def _use_extra() -> bool:
    return _use(_extra_ok)


def email_ok() -> bool:
    """Whether leads can have an email (the column exists, as far as the last read or save knows)."""
    return _use(_email_ok)


def _blame(r, fields_sent: set[str]) -> tuple[list[str], dict] | None:
    """Which optional column group a "missing column" error is about, among the ones sent."""
    text = r.text.lower()
    if "email" in fields_sent and "email" in text:
        return EMAIL_FIELDS, _email_ok
    if fields_sent & set(EXTRA_FIELDS):
        return EXTRA_FIELDS, _extra_ok
    if "email" in fields_sent:
        return EMAIL_FIELDS, _email_ok
    return None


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

    fields = FIELDS + (EXTRA_FIELDS if _use_extra() else []) + (EMAIL_FIELDS if email_ok() else [])
    while True:
        r = get(fields)
        blame = _blame(r, set(fields)) if _missing_column(r) else None
        if not blame:
            break
        group, state = blame
        if state is _extra_ok:
            _mark_extra(False)
        else:
            state.update(ok=False, checked=time.time())
        fields = [f for f in fields if f not in group]
    _check(r)
    if set(EXTRA_FIELDS) <= set(fields):
        _mark_extra(True)
    if "email" in fields:
        _email_ok.update(ok=True, checked=time.time())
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
    for key in ("last_contacted", "call_attempts", *EXTRA_FIELDS, *EMAIL_FIELDS):  # only when sent, so other saves keep them
        if key in entry:
            row[key] = entry[key]

    def post(body: dict):
        return requests.post(f"{settings.supabase_url}/rest/v1/pipeline_entries",
                             headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                             params={"on_conflict": "owner_email,owner_key_hash,prospect_id"}, json=[body], timeout=20)

    if not _use_extra():
        row = {k: v for k, v in row.items() if k not in EXTRA_FIELDS}
    if not email_ok():
        row = {k: v for k, v in row.items() if k not in EMAIL_FIELDS}
    r = post(row)
    while _missing_column(r):
        blame = _blame(r, set(row) & set(EXTRA_FIELDS + EMAIL_FIELDS))
        if not blame:
            break
        group, state = blame
        if state is _extra_ok:
            _mark_extra(False)
        else:
            state.update(ok=False, checked=time.time())
        row = {k: v for k, v in row.items() if k not in group}
        r = post(row)
    _check(r)
    rows = r.json()
    return {k: rows[0].get(k) for k in FIELDS + EXTRA_FIELDS + EMAIL_FIELDS if k in rows[0]} if rows else row


# Stages a lead moves through, for merging: Won always wins; otherwise the card touched last decides.
def merge_entries(keep: dict, drop: dict) -> dict:
    """One lead out of two cards for the same business. `keep`'s name and id stay; nothing either card knew is lost:
    notes are joined, blanks are filled from the other card, calls add up, the latest contact date stays."""
    newer, older = (drop, keep) if (drop.get("updated_at") or "") > (keep.get("updated_at") or "") else (keep, drop)
    out = {k: keep.get(k) for k in FIELDS + EXTRA_FIELDS + EMAIL_FIELDS if k in keep}
    out["name"] = keep.get("name") or drop.get("name") or ""
    out["category"] = keep.get("category") or drop.get("category") or ""
    out["stage"] = "Won" if "Won" in (keep.get("stage"), drop.get("stage")) else (newer.get("stage") or "New lead")
    out["outcome"] = newer.get("outcome") or older.get("outcome") or ""
    out["next_follow_up"] = newer.get("next_follow_up") or older.get("next_follow_up")
    a, b = (keep.get("note") or "").strip(), (drop.get("note") or "").strip()
    out["note"] = (a if not b or b in a else b if not a or a in b else f"{a}\n{b}")[:4000]
    contacted = [d for d in (keep.get("last_contacted"), drop.get("last_contacted")) if d]
    out["last_contacted"] = max(contacted) if contacted else None
    out["call_attempts"] = min((keep.get("call_attempts") or 0) + (drop.get("call_attempts") or 0), 999)
    # The map spot goes with the address it belongs to.
    if not keep.get("address") and drop.get("address"):
        out.update(address=drop["address"], lat=drop.get("lat"), lon=drop.get("lon"))
    elif keep.get("lat") is None and drop.get("lat") is not None and (drop.get("address") or "") == (keep.get("address") or ""):
        out.update(lat=drop.get("lat"), lon=drop.get("lon"))
    for k in ("phone", "email"):
        if not keep.get(k) and drop.get(k):
            out[k] = drop[k]
    out["won_at"] = (keep.get("won_at") or drop.get("won_at")) if out["stage"] == "Won" else None
    for k in ("prospect_id", "updated_at"):
        out.pop(k, None)
    if "won_at" not in keep and "won_at" not in drop:
        out.pop("won_at")
    return out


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
