"""The person's own HS Finest data: download it all, or delete the account.

Covers FirstKnock, Payday and Crew (all in this Supabase project). Stock Scanner and TollGuard keep their
own data. Public marketplace listings a person created are kept (their owner link is cleared when the
account goes, as the database already does).
"""
from __future__ import annotations

from datetime import datetime, timezone

import requests
from fastapi import HTTPException

from api import billing
from api.auth import User
from api.settings import Settings

# (table, column holding the person's id). Order matters for deletion: children before parents.
PERSONAL_TABLES = [
    ("visit_events", "owner_user_id"),
    ("saved_routes", "owner_user_id"),
    ("pipeline_entries", "owner_user_id"),
    ("payday_payouts", "owner_user_id"),   # a sale's scheduled payments, before the sale
    ("payday_sales", "owner_user_id"),
    ("payday_rules", "owner_user_id"),
    ("spots", "owner_user_id"),
    ("miles_trips", "owner_user_id"),
    ("miles_expenses", "owner_user_id"),
    ("miles_tolls", "owner_user_id"),
    ("miles_settings", "user_id"),
    ("referrals", "owner_user_id"),            # a link's referrals, before the link
    ("referrers", "owner_user_id"),
    ("referral_profiles", "user_id"),
    ("bookings", "owner_user_id"),
    ("booking_pages", "user_id"),
    ("quotes", "owner_user_id"),
    ("closer_profiles", "user_id"),
    ("payday_settings", "user_id"),
    ("lead_digests", "user_id"),
    ("crew_members", "user_id"),
    ("shortlist_items", "owner_user_id"),
    ("account_profiles", "user_id"),
]


def _headers(settings: Settings) -> dict:
    key = settings.supabase_service_key
    if not key:
        raise HTTPException(503, "Accounts are not configured on this server.")
    return {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}


def _table_missing(r) -> bool:
    # A table that isn't set up on this database yet (its migration wasn't run): nothing of theirs is in it.
    return r.status_code == 404 or (r.status_code == 400 and ("does not exist" in r.text or "PGRST" in r.text))


def export(settings: Settings, user: User) -> dict:
    data: dict[str, list] = {}
    for table, col in PERSONAL_TABLES:
        r = requests.get(f"{settings.supabase_url}/rest/v1/{table}", headers=_headers(settings),
                         params={"select": "*", col: f"eq.{user.id}", "limit": "50000"}, timeout=30)
        if _table_missing(r):
            continue
        if r.status_code >= 400:
            raise HTTPException(502, f"Couldn't read your data ({table}). Try again.")
        data[table] = r.json()
    teams = [m["team_id"] for m in data.get("crew_members", [])]
    if teams:  # the team they're on, so the file makes sense on its own
        r = requests.get(f"{settings.supabase_url}/rest/v1/crew_teams", headers=_headers(settings),
                         params={"select": "id,name,created_at", "id": f"in.({','.join(teams)})"}, timeout=20)
        if r.status_code < 400:
            data["crew_teams"] = r.json()
    return {"exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "account": {"id": user.id, "email": user.email, "plan": billing.PLAN_NAME if user.pro else "Free"},
            "note": "Your FirstKnock, Payday and Crew data. Stock Scanner and TollGuard keep their own data.",
            "data": data}


def delete(settings: Settings, user: User, subscription_id: str = "") -> dict:
    """Cancel their personal plan, remove their team (if they manage one) and all their data, then the account."""
    h = _headers(settings)
    # 1. A team they manage: only if it isn't paying (a paid team must be cancelled first, by the manager).
    r = requests.get(f"{settings.supabase_url}/rest/v1/crew_members", headers=h,
                     params={"select": "team_id,role", "user_id": f"eq.{user.id}"}, timeout=20)
    managed = [m["team_id"] for m in (r.json() if r.status_code < 400 else []) if m.get("role") == "manager"]
    for team_id in managed:
        t = requests.get(f"{settings.supabase_url}/rest/v1/crew_teams", headers=h,
                         params={"select": "plan_status", "id": f"eq.{team_id}"}, timeout=20)
        rows = t.json() if t.status_code < 400 else []
        if rows and billing.team_plan_active(rows[0].get("plan_status")):
            raise HTTPException(409, "You manage a team on the paid team plan. Cancel it from Crew's Team page "
                                     "(Manage billing) first, then delete your account.")
    # 2. Their own plan: cancel now, so a deleted account is never charged again.
    cancelled = False
    if subscription_id and settings.stripe_secret_key:
        s = requests.delete(f"{billing.STRIPE}/subscriptions/{subscription_id}", auth=(settings.stripe_secret_key, ""),
                            timeout=30)
        if s.status_code >= 400 and s.status_code != 404:
            raise HTTPException(502, "Couldn't cancel your subscription with Stripe, so nothing was deleted. Try again, "
                                     "or cancel it from Manage billing first.")
        cancelled = s.status_code < 400
    # 3. Teams they manage (members and contests go with them), then everything of theirs.
    for team_id in managed:
        requests.delete(f"{settings.supabase_url}/rest/v1/crew_teams", headers=h, params={"id": f"eq.{team_id}"}, timeout=20)
    for table, col in PERSONAL_TABLES:
        d = requests.delete(f"{settings.supabase_url}/rest/v1/{table}", headers=h, params={col: f"eq.{user.id}"}, timeout=30)
        if d.status_code >= 400 and not _table_missing(d):
            raise HTTPException(502, f"Couldn't finish deleting your data ({table}). Try again; nothing else was changed after this step.")
    # 4. The HS Finest account itself (signs them out everywhere).
    a = requests.delete(f"{settings.supabase_url}/auth/v1/admin/users/{user.id}", headers=h, timeout=20)
    if a.status_code >= 400 and a.status_code != 404:
        raise HTTPException(502, "Your data was deleted but the account couldn't be removed. Try again in a minute.")
    return {"deleted": True, "subscription_cancelled": cancelled, "teams_deleted": len(managed)}
