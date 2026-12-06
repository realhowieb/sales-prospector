"""Saved knock routes in Supabase `saved_routes` (migrations/026_saved_routes.sql), scoped to the signed-in user.

A route is its stops in driving order (as the website ordered them), an optional start point, and the
stops checked off so far. Free accounts keep FREE_SAVED_ROUTES routes; HS Finest Sales Pro, unlimited.
"""
from __future__ import annotations

from datetime import datetime, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

FREE_SAVED_ROUTES = 3
MAX_STOPS = 100
FIELDS = "id,name,stops,start,visits,created_at,updated_at"
LIST_FIELDS = "id,name,stops,visits,updated_at"


def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Saving routes is not configured on this server.")
    h = {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
         "Content-Type": "application/json"}
    return {**h, **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code == 400 and "saved_routes" in r.text):
        raise HTTPException(503, "Saved routes aren't set up on this server yet.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings) -> str:
    return f"{settings.supabase_url}/rest/v1/saved_routes"


def clean_stops(stops: list[dict]) -> list[dict]:
    """Keep only what a route needs, with a real position; drop duplicates, keep the order."""
    out, seen = [], set()
    for s in stops:
        sid = str(s.get("id") or "")[:200]
        try:
            lat, lon = float(s.get("lat")), float(s.get("lon"))
        except (TypeError, ValueError):
            continue
        if not sid or sid in seen or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        seen.add(sid)
        out.append({"id": sid, "name": str(s.get("name") or sid)[:200], "address": str(s.get("address") or "")[:300],
                    "lat": round(lat, 6), "lon": round(lon, 6)})
    if not out:
        raise HTTPException(422, "A route needs at least one stop on the map.")
    if len(out) > MAX_STOPS:
        raise HTTPException(422, f"Routes can have up to {MAX_STOPS} stops.")
    return out


def clean_start(start: dict | None) -> dict | None:
    if not start:
        return None
    try:
        lat, lon = float(start.get("lat")), float(start.get("lon"))
    except (TypeError, ValueError, AttributeError):
        return None
    return {"lat": round(lat, 6), "lon": round(lon, 6)} if -90 <= lat <= 90 and -180 <= lon <= 180 else None


def summary(row: dict) -> dict:
    stops = row.get("stops") or []
    ids = {s.get("id") for s in stops}
    done = sum(1 for k in (row.get("visits") or {}) if k in ids)
    return {"id": row["id"], "name": row.get("name"), "stops": len(stops), "visited": done, "updated_at": row.get("updated_at")}


def list_routes(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_url(settings), headers=_headers(settings),
                     params={"select": LIST_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "updated_at.desc",
                             "limit": "200"}, timeout=20)
    _check(r)
    return [summary(row) for row in r.json()]


def get_route(settings: Settings, user: User, route_id: int) -> dict:
    r = requests.get(_url(settings), headers=_headers(settings),
                     params={"select": FIELDS, "id": f"eq.{route_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Route not found.")
    return rows[0]


def count_routes(settings: Settings, user: User) -> int:
    r = requests.get(_url(settings), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                     params={"select": "id", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    total = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(total) if total.isdigit() else len(r.json())


def create_route(settings: Settings, user: User, name: str, stops: list[dict], start: dict | None) -> dict:
    row = {"owner_user_id": user.id, "name": name, "stops": stops, "start": start, "visits": {}}
    r = requests.post(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}), json=[row],
                      timeout=20)
    _check(r)
    return r.json()[0]


def update_route(settings: Settings, user: User, route_id: int, fields: dict) -> dict:
    r = requests.patch(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{route_id}", "owner_user_id": f"eq.{user.id}"}, json=fields, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Route not found.")
    return rows[0]


def delete_route(settings: Settings, user: User, route_id: int) -> None:
    r = requests.delete(_url(settings), headers=_headers(settings),
                        params={"id": f"eq.{route_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def mark_visit(visits: dict, stop_ids: set[str], stop_id: str, outcome: str | None) -> dict:
    """Check a stop off (with what happened) or, with no outcome, un-check it."""
    if stop_id not in stop_ids:
        raise HTTPException(404, "That stop isn't on this route.")
    out = {k: v for k, v in (visits or {}).items() if k in stop_ids}
    if outcome:
        out[stop_id] = {"outcome": outcome[:60], "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    else:
        out.pop(stop_id, None)
    return out
