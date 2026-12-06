"""HS Finest sales plans, through Stripe Checkout:

- HS Finest Sales Pro ($29/mo or $290/yr): FirstKnock Pro + Payday Pro for one rep. Its plan lives in
  the user's Supabase `app_metadata` (only the service key can change it). Internally still "pro".
- HS Finest Sales Team ($25 per rep seat a month): a Crew manager pays for the team, and every member
  of a paid team gets Sales Pro. Its status lives on `crew_teams` (migrations/025_sales_team_plan.sql).
  Teams of up to FREE_TEAM_REPS reps are free (Crew features only).

Stripe tells us about changes through a signed webhook. Free FirstKnock: top FREE_LEADS leads per
search, FREE_PIPELINE saved leads, no lead email, CSV or contact lookup. Free Payday: PAYDAY_FREE_SALES
sales logged per month.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from api import supa_http as requests
from fastapi import HTTPException

from api.settings import Settings

PLAN_NAME = "HS Finest Sales Pro"
TEAM_PLAN_NAME = "HS Finest Sales Team"
FREE_LEADS = 10
FREE_PIPELINE = 25
PAYDAY_FREE_SALES = 15  # sales a free account can log per calendar month
FREE_TEAM_REPS = 3      # reps a team can have without the team plan
TRIAL_DAYS = 7          # first HS Finest Sales Pro subscription only
PRO_STATUSES = {"active", "trialing", "past_due"}  # past_due keeps access while Stripe retries the card
STRIPE = "https://api.stripe.com/v1"


def is_pro(app_metadata: dict | None) -> bool:
    meta = app_metadata or {}
    return meta.get("plan") in ("pro", "admin") and meta.get("plan_status", "active") in PRO_STATUSES


def require_pro(pro: bool, feature: str) -> None:
    if not pro:
        raise HTTPException(402, f"{feature} is part of {PLAN_NAME}. Upgrade on the Account page.")


def limit_rows(rows: list[dict], pro: bool) -> tuple[list[dict], bool]:
    """-> (rows to show, limited?)."""
    if pro or len(rows) <= FREE_LEADS:
        return rows, False
    return rows[:FREE_LEADS], True


# --------------------------------------------------------------------------- #
# Stripe
# --------------------------------------------------------------------------- #
def _stripe(settings: Settings, path: str, data: dict) -> dict:
    if not settings.stripe_secret_key:
        raise HTTPException(503, "Payments aren't set up on this server yet.")
    r = requests.post(f"{STRIPE}/{path}", data=data, auth=(settings.stripe_secret_key, ""), timeout=30)
    if r.status_code >= 400:
        msg = (r.json().get("error") or {}).get("message", "") if r.headers.get("content-type", "").startswith(
            "application/json") else ""
        raise HTTPException(502, f"Stripe error: {msg or r.status_code}")
    return r.json()


def _stripe_get(settings: Settings, path: str) -> dict:
    if not settings.stripe_secret_key:
        raise HTTPException(503, "Payments aren't set up on this server yet.")
    r = requests.get(f"{STRIPE}/{path}", auth=(settings.stripe_secret_key, ""), timeout=30)
    if r.status_code >= 400:
        raise HTTPException(502, f"Stripe error: {r.status_code}")
    return r.json()


def safe_return(settings: Settings, url: str, fallback: str) -> str:
    """Where to send someone back after Stripe: HS Finest sites (https) and this server's web origins only."""
    if not url:
        return fallback
    try:
        u = urlsplit(url)
    except ValueError:
        return fallback
    origin = f"{u.scheme}://{u.netloc}"
    host = (u.hostname or "").lower()
    if (u.scheme == "https" and (host == "hsfinest.com" or host.endswith(".hsfinest.com"))) or origin in settings.web_origins:
        return url
    return fallback


def _with_query(url: str, key: str, value: str) -> str:
    u = urlsplit(url)
    q = dict(parse_qsl(u.query))
    q[key] = value
    return urlunsplit((u.scheme, u.netloc, u.path, urlencode(q), u.fragment))


def trial_eligible(customer_id: str) -> bool:
    """A free trial is for someone who has never paid: no Stripe customer on their account yet."""
    return not customer_id


def checkout_url(settings: Settings, user_id: str, email: str, interval: str, customer_id: str = "",
                 return_to: str = "") -> str:
    price = settings.stripe_price_yearly if interval == "year" else settings.stripe_price_monthly
    if not price:
        raise HTTPException(503, "Payments aren't set up on this server yet.")
    back = safe_return(settings, return_to, f"{settings.web_url}/account/")
    data = {
        "mode": "subscription",
        "line_items[0][price]": price,
        "line_items[0][quantity]": "1",
        "client_reference_id": user_id,
        "subscription_data[metadata][user_id]": user_id,
        "allow_promotion_codes": "true",
        "success_url": _with_query(back, "upgraded", "1"),
        **({"subscription_data[trial_period_days]": str(TRIAL_DAYS)} if trial_eligible(customer_id) else {}),
        "cancel_url": back,
    }
    if customer_id:
        data["customer"] = customer_id
    else:
        data["customer_email"] = email
    return _stripe(settings, "checkout/sessions", data)["url"]


def team_checkout_url(settings: Settings, team_id: str, user_id: str, email: str, interval: str, seats: int,
                      customer_id: str = "", return_to: str = "") -> str:
    price = settings.stripe_price_team_yearly if interval == "year" else settings.stripe_price_team_monthly
    if not price:
        raise HTTPException(503, "The team plan isn't set up on this server yet.")
    back = safe_return(settings, return_to, "https://crew.hsfinest.com/team/")
    data = {
        "mode": "subscription",
        "line_items[0][price]": price,
        "line_items[0][quantity]": str(max(seats, 1)),
        "client_reference_id": f"team:{team_id}",
        "metadata[team_id]": team_id,
        "subscription_data[metadata][team_id]": team_id,
        "subscription_data[metadata][manager_user_id]": user_id,
        "allow_promotion_codes": "true",
        "success_url": _with_query(back, "upgraded", "1"),
        "cancel_url": back,
    }
    if customer_id:
        data["customer"] = customer_id
    else:
        data["customer_email"] = email
    return _stripe(settings, "checkout/sessions", data)["url"]


def portal_url(settings: Settings, customer_id: str, return_to: str = "") -> str:
    if not customer_id:
        raise HTTPException(404, "No billing account yet — upgrade first.")
    back = safe_return(settings, return_to, f"{settings.web_url}/account/")
    return _stripe(settings, "billing_portal/sessions", {"customer": customer_id, "return_url": back})["url"]


def sync_team_seats(settings: Settings, subscription_id: str, reps: int) -> int | None:
    """Set a paid team's seat count to its number of reps (prorated). Returns the new quantity."""
    if not subscription_id or not settings.stripe_secret_key:
        return None
    sub = _stripe_get(settings, f"subscriptions/{subscription_id}")
    items = (sub.get("items") or {}).get("data") or []
    if not items or sub.get("status") not in PRO_STATUSES:
        return None
    quantity = max(reps, 1)
    if items[0].get("quantity") != quantity:
        _stripe(settings, f"subscription_items/{items[0]['id']}",
                {"quantity": str(quantity), "proration_behavior": "create_prorations"})
    return quantity


def verify_signature(payload: bytes, header: str, secret: str, now: float | None = None,
                     tolerance: int = 300) -> dict:
    """Check Stripe's `Stripe-Signature` header (HMAC-SHA256 of "t.payload") and return the event."""
    if not secret:
        raise HTTPException(503, "Webhook secret not configured.")
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    sigs = [p.split("=", 1)[1] for p in header.split(",") if p.startswith("v1=")]
    try:
        ts = int(parts.get("t", ""))
    except ValueError:
        raise HTTPException(400, "Bad signature header.") from None
    expected = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, s) for s in sigs):
        raise HTTPException(400, "Bad signature.")
    if abs((now or time.time()) - ts) > tolerance:
        raise HTTPException(400, "Signature too old.")
    return json.loads(payload)


# --------------------------------------------------------------------------- #
# Supabase user app_metadata
# --------------------------------------------------------------------------- #
def set_plan(settings: Settings, user_id: str, fields: dict) -> None:
    key = settings.supabase_service_key
    if not key:
        raise HTTPException(503, "Accounts are not configured on this server.")
    r = requests.put(f"{settings.supabase_url}/auth/v1/admin/users/{user_id}",
                     headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                     json={"app_metadata": fields}, timeout=20)
    if r.status_code >= 400:
        raise HTTPException(502, f"Couldn't update the account ({r.status_code}).")


def _service_headers(settings: Settings) -> dict:
    key = settings.supabase_service_key
    if not key:
        raise HTTPException(503, "Accounts are not configured on this server.")
    return {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}


def set_team_plan(settings: Settings, team_id: str, fields: dict) -> None:
    r = requests.patch(f"{settings.supabase_url}/rest/v1/crew_teams", headers=_service_headers(settings),
                       params={"id": f"eq.{team_id}"}, json=fields, timeout=20)
    if r.status_code >= 400:
        raise HTTPException(502, f"Couldn't update the team's plan ({r.status_code}).")


def team_plan_active(status: str | None) -> bool:
    return (status or "free") in PRO_STATUSES


def team_pro_for_user(settings: Settings, user_id: str) -> bool:
    """Is this person on a Crew team with an active HS Finest Sales Team plan?"""
    if not settings.supabase_service_key or not settings.supabase_url:
        return False
    try:
        r = requests.get(f"{settings.supabase_url}/rest/v1/crew_members", headers=_service_headers(settings),
                         params={"select": "team_id,crew_teams(plan_status)", "user_id": f"eq.{user_id}", "limit": "1"},
                         timeout=10)
    except requests.RequestException:
        return False
    if r.status_code >= 400:  # Crew or the team plan migration not set up yet
        return False
    rows = r.json()
    return bool(rows) and team_plan_active(((rows[0].get("crew_teams") or {}).get("plan_status")))


def _period_end(obj: dict):
    return obj.get("current_period_end") or (obj.get("items", {}).get("data") or [{}])[0].get("current_period_end")


def handle_event(settings: Settings, event: dict) -> str:
    """Apply a Stripe event to a user's or a team's plan. Returns what happened (for logs/tests)."""
    kind, obj = event.get("type", ""), (event.get("data") or {}).get("object") or {}
    team_id = (obj.get("metadata") or {}).get("team_id")
    if team_id and kind == "checkout.session.completed" and obj.get("mode") == "subscription":
        set_team_plan(settings, team_id, {"plan_status": "active", "stripe_customer_id": obj.get("customer"),
                                          "stripe_subscription_id": obj.get("subscription")})
        return f"team active: {team_id}"
    if team_id and kind in ("customer.subscription.created", "customer.subscription.updated",
                            "customer.subscription.deleted"):
        status = "canceled" if kind.endswith("deleted") else obj.get("status", "")
        items = (obj.get("items") or {}).get("data") or [{}]
        renews = _period_end(obj)
        set_team_plan(settings, team_id, {
            "plan_status": status, "stripe_customer_id": obj.get("customer"), "stripe_subscription_id": obj.get("id"),
            "seats": items[0].get("quantity") or 0,
            "plan_renews_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(renews)) if renews else None,
        })
        return f"team {status}: {team_id}"
    if kind == "checkout.session.completed" and obj.get("mode") == "subscription":
        user_id = obj.get("client_reference_id")
        if not user_id:
            return "ignored: no user"
        set_plan(settings, user_id, {"plan": "pro", "plan_status": "active",
                                     "stripe_customer_id": obj.get("customer"),
                                     "stripe_subscription_id": obj.get("subscription")})
        return f"pro: {user_id}"
    if kind in ("customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"):
        user_id = (obj.get("metadata") or {}).get("user_id")
        if not user_id:
            return "ignored: no user"
        status = "canceled" if kind.endswith("deleted") else obj.get("status", "")
        set_plan(settings, user_id, {
            "plan": "pro" if status in PRO_STATUSES else "free", "plan_status": status,
            "stripe_customer_id": obj.get("customer"), "stripe_subscription_id": obj.get("id"),
            "plan_renews_at": _period_end(obj),
        })
        return f"{status}: {user_id}"
    return f"ignored: {kind}"
