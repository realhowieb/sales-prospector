"""Crew: teams for door-to-door sales managers and their reps (crew.hsfinest.com).

A manager creates a team and shares its join code; reps join with their HS Finest account. The
leaderboard is built from what reps already record: FirstKnock pipeline leads (added, worked, won)
and Payday sales (closes, commission). Commission is shown to managers only.

Tables: `crew_teams`, `crew_members`, `crew_contests` (migrations/024_crew_teams.sql), written only
with the service key. The scoring functions are pure so they can be tested without a database.
"""
from __future__ import annotations

import secrets
from datetime import date, timedelta

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

METRICS = {
    "doors": "Doors knocked",
    "closes": "Closes",
    "leads_worked": "Leads worked",
    "leads_added": "Leads added",
    "commission": "Commission",
}
MANAGER_ONLY_METRICS = {"commission"}
PERIODS = ("today", "week", "month")
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O, 1/I/L
MAX_MEMBERS = 200


# --------------------------------------------------------------------------- #
# Scoring (pure)
# --------------------------------------------------------------------------- #
def _d(value) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def period_range(period: str, today: date) -> tuple[date, date]:
    if period == "today":
        return today, today
    if period == "week":  # Monday to today
        return today - timedelta(days=today.weekday()), today
    if period == "month":
        return today.replace(day=1), today
    raise HTTPException(422, "Period must be today, week or month.")


def score(member_ids: list[str], pipeline: list[dict], sales: list[dict], start: date, end: date,
          visits: list[dict] | None = None) -> dict[str, dict]:
    """Per-member counts between start and end (inclusive).

    closes = Payday sales sold in the window (not cancelled or clawed back), plus FirstKnock leads won
    in the window that have no Payday sale (so a close logged in both apps counts once).
    """
    stats = {m: {"doors": 0, "leads_added": 0, "leads_worked": 0, "closes": 0, "commission": 0.0} for m in member_ids}
    within = lambda v: (d := _d(v)) is not None and start <= d <= end  # noqa: E731
    logged = {(s.get("owner_user_id"), s.get("prospect_id")) for s in sales if s.get("prospect_id")}
    for p in pipeline:
        s = stats.get(p.get("owner_user_id"))
        if s is None:
            continue
        if within(p.get("created_at")):
            s["leads_added"] += 1
        if within(p.get("last_contacted")):
            s["leads_worked"] += 1
        if p.get("stage") == "Won" and within(p.get("won_at")) \
                and (p.get("owner_user_id"), p.get("prospect_id")) not in logged:
            s["closes"] += 1
    for v in visits or []:  # door knocks (visit_events)
        s = stats.get(v.get("owner_user_id"))
        if s is not None and within(v.get("local_date")):
            s["doors"] += 1
    for sale in sales:
        s = stats.get(sale.get("owner_user_id"))
        if s is None or sale.get("status") not in ("pending", "paid") or not within(sale.get("sold_on")):
            continue
        s["closes"] += 1
        try:
            s["commission"] = round(s["commission"] + float(sale.get("commission") or 0), 2)
        except (TypeError, ValueError):
            pass
    return stats


def leaderboard(members: list[dict], stats: dict[str, dict], metric: str, show_money: bool) -> list[dict]:
    """Members ranked by `metric` (ties share a rank), with commission hidden unless show_money.

    A manager with no activity of their own is left off.
    """
    rows = []
    for m in members:
        s = dict(stats.get(m["user_id"], {}))
        # Managers who don't sell themselves stay off the board instead of sitting at the bottom with zeros.
        if m.get("role") == "manager" and not any(s.get(k) for k in METRICS):
            continue
        if not show_money:
            s.pop("commission", None)
        rows.append({"user_id": m["user_id"], "name": m.get("display_name") or m.get("email") or "Rep",
                     "role": m.get("role"), "territory": m.get("territory", ""), **s})
    rows.sort(key=lambda r: (-(r.get(metric) or 0), -(r.get("closes") or 0), r["name"].lower()))
    rank, prev = 0, None
    for i, r in enumerate(rows, 1):
        value = r.get(metric) or 0
        if value != prev:
            rank, prev = i, value
        r["rank"] = rank
    return rows


def totals(stats: dict[str, dict], show_money: bool) -> dict:
    keys = ["doors", "leads_added", "leads_worked", "closes"] + (["commission"] if show_money else [])
    out = {k: sum(s.get(k, 0) for s in stats.values()) for k in keys}
    if "commission" in out:
        out["commission"] = round(out["commission"], 2)
    return out


def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))


def clean_code(code: str) -> str:
    return "".join(c for c in (code or "").upper() if c in CODE_ALPHABET)[:8]


def default_name(user: User) -> str:
    return (user.email.split("@", 1)[0] or "Rep")[:60]


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Crew is not configured on this server.")
    h = {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
         "Content-Type": "application/json"}
    return {**h, **(extra or {})}


def _check(r) -> None:
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


def my_membership(settings: Settings, user: User) -> dict | None:
    r = requests.get(_url(settings, "crew_members"), headers=_headers(settings),
                     params={"select": "team_id,role,display_name,territory", "user_id": f"eq.{user.id}", "limit": "1"},
                     timeout=20)
    _check(r)
    rows = r.json()
    return rows[0] if rows else None


def get_team(settings: Settings, team_id: str) -> dict | None:
    r = requests.get(_url(settings, "crew_teams"), headers=_headers(settings),
                     params={"select": "id,name,owner_user_id,join_code,created_at", "id": f"eq.{team_id}"}, timeout=20)
    _check(r)
    rows = r.json()
    return rows[0] if rows else None


PLAN_FIELDS = "plan_status,stripe_customer_id,stripe_subscription_id,seats,plan_renews_at"
FREE_PLAN = {"plan_status": "free", "stripe_customer_id": None, "stripe_subscription_id": None, "seats": 0,
             "plan_renews_at": None}


def team_plan(settings: Settings, team_id: str) -> dict:
    """The team's HS Finest Sales Team plan fields (free if migration 025 hasn't been run)."""
    r = requests.get(_url(settings, "crew_teams"), headers=_headers(settings),
                     params={"select": PLAN_FIELDS, "id": f"eq.{team_id}"}, timeout=20)
    if r.status_code == 400:
        return dict(FREE_PLAN)
    _check(r)
    rows = r.json()
    return {**FREE_PLAN, **(rows[0] if rows else {})}


def rep_count(members: list[dict]) -> int:
    return sum(1 for m in members if m.get("role") == "rep")


def team_by_code(settings: Settings, code: str) -> dict | None:
    r = requests.get(_url(settings, "crew_teams"), headers=_headers(settings),
                     params={"select": "id,name", "join_code": f"eq.{code}"}, timeout=20)
    _check(r)
    rows = r.json()
    return rows[0] if rows else None


def list_members(settings: Settings, team_id: str) -> list[dict]:
    r = requests.get(_url(settings, "crew_members"), headers=_headers(settings),
                     params={"select": "user_id,email,display_name,role,territory,joined_at", "team_id": f"eq.{team_id}",
                             "order": "joined_at.asc"}, timeout=20)
    _check(r)
    return r.json()


def create_team(settings: Settings, user: User, name: str, display_name: str) -> dict:
    if my_membership(settings, user):
        raise HTTPException(409, "You're already on a team. Leave it first to start a new one.")
    for _ in range(5):  # retry on the (unlikely) join-code clash
        r = requests.post(_url(settings, "crew_teams"), headers=_headers(settings, {"Prefer": "return=representation"}),
                          json=[{"name": name, "owner_user_id": user.id, "join_code": new_code()}], timeout=20)
        if r.status_code != 409:
            break
    _check(r)
    team = r.json()[0]
    add_member(settings, team["id"], user, display_name, "manager")
    return team


def add_member(settings: Settings, team_id: str, user: User, display_name: str, role: str) -> None:
    r = requests.post(_url(settings, "crew_members"), headers=_headers(settings),
                      json=[{"team_id": team_id, "user_id": user.id, "email": user.email,
                             "display_name": display_name or default_name(user), "role": role}], timeout=20)
    if r.status_code == 409:
        raise HTTPException(409, "You're already on a team. Leave it first to join another.")
    _check(r)


def count_members(settings: Settings, team_id: str) -> int:
    r = requests.get(_url(settings, "crew_members"), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                     params={"select": "user_id", "team_id": f"eq.{team_id}"}, timeout=20)
    _check(r)
    total = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(total) if total.isdigit() else len(r.json())


def update_member(settings: Settings, team_id: str, user_id: str, fields: dict) -> None:
    r = requests.patch(_url(settings, "crew_members"), headers=_headers(settings),
                       params={"team_id": f"eq.{team_id}", "user_id": f"eq.{user_id}"}, json=fields, timeout=20)
    _check(r)


def remove_member(settings: Settings, team_id: str, user_id: str) -> None:
    r = requests.delete(_url(settings, "crew_members"), headers=_headers(settings),
                        params={"team_id": f"eq.{team_id}", "user_id": f"eq.{user_id}"}, timeout=20)
    _check(r)


def update_team(settings: Settings, team_id: str, fields: dict) -> dict:
    r = requests.patch(_url(settings, "crew_teams"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{team_id}"}, json=fields, timeout=20)
    _check(r)
    return r.json()[0]


def delete_team(settings: Settings, team_id: str) -> None:
    r = requests.delete(_url(settings, "crew_teams"), headers=_headers(settings), params={"id": f"eq.{team_id}"},
                        timeout=20)
    _check(r)


def _in(ids: list[str]) -> str:
    return f"in.({','.join(ids)})"


def team_activity(settings: Settings, member_ids: list[str], since: date) -> tuple[list[dict], list[dict]]:
    """FirstKnock pipeline rows and Payday sales for these members touched on or after `since`."""
    if not member_ids:
        return [], []
    s = since.isoformat()
    pipe = requests.get(_url(settings, "pipeline_entries"), headers=_headers(settings),
                        params={"select": "owner_user_id,prospect_id,stage,created_at,last_contacted,won_at",
                                "owner_user_id": _in(member_ids),
                                "or": f"(created_at.gte.{s},last_contacted.gte.{s},won_at.gte.{s})",
                                "limit": "20000"}, timeout=30)
    if pipe.status_code == 400:  # won_at not added yet (migration 022 not run): count without it
        pipe = requests.get(_url(settings, "pipeline_entries"), headers=_headers(settings),
                            params={"select": "owner_user_id,prospect_id,stage,created_at,last_contacted",
                                    "owner_user_id": _in(member_ids),
                                    "or": f"(created_at.gte.{s},last_contacted.gte.{s})", "limit": "20000"}, timeout=30)
    _check(pipe)
    sales = requests.get(_url(settings, "payday_sales"), headers=_headers(settings),
                         params={"select": "owner_user_id,prospect_id,sold_on,commission,status",
                                 "owner_user_id": _in(member_ids), "sold_on": f"gte.{s}", "limit": "20000"}, timeout=30)
    sales_rows = sales.json() if sales.status_code < 400 else []  # Payday not set up: closes from FirstKnock only
    return pipe.json(), sales_rows


def list_contests(settings: Settings, team_id: str) -> list[dict]:
    r = requests.get(_url(settings, "crew_contests"), headers=_headers(settings),
                     params={"select": "id,title,metric,starts_on,ends_on,prize", "team_id": f"eq.{team_id}",
                             "order": "ends_on.desc", "limit": "50"}, timeout=20)
    _check(r)
    return r.json()


def create_contest(settings: Settings, team_id: str, contest: dict) -> dict:
    r = requests.post(_url(settings, "crew_contests"), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**contest, "team_id": team_id}], timeout=20)
    _check(r)
    return r.json()[0]


def delete_contest(settings: Settings, team_id: str, contest_id: int) -> None:
    r = requests.delete(_url(settings, "crew_contests"), headers=_headers(settings),
                        params={"id": f"eq.{contest_id}", "team_id": f"eq.{team_id}"}, timeout=20)
    _check(r)
