"""Sign-in check: the web app sends the user's Supabase access token as a Bearer token."""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass

from api import supa_http as requests
from fastapi import Depends, Header, HTTPException

from api import billing
from api.cache import cached
from api.settings import Settings, load_settings


@dataclass(frozen=True)
class User:
    id: str
    email: str
    pro: bool = False
    customer_id: str = ""
    plan_source: str = ""  # "personal" (pays for Sales Pro), "team" (on a paid Crew team), or ""
    subscription_id: str = ""  # their own Stripe subscription, if any (to cancel it when they delete the account)


def get_settings() -> Settings:
    return load_settings()


log = logging.getLogger("auth")


class AuthUnavailable(Exception):
    """Supabase couldn't say either way (down, slow, rate limited): not the same as a signed-out user."""


def fetch_supabase_user(settings: Settings, token: str) -> dict | None:
    """The signed-in user, or None when Supabase says the token is no good. A token issued a moment ago can be
    "issued in the future" to a server whose clock is a little behind: wait a beat and ask once more."""
    for attempt in range(2):
        try:
            r = requests.get(f"{settings.supabase_url}/auth/v1/user",
                             headers={"apikey": settings.supabase_anon_key, "Authorization": f"Bearer {token}"},
                             timeout=10)
        except requests.RequestException as exc:
            raise AuthUnavailable(str(exc)) from exc
        if r.status_code == 200:
            return r.json()
        if r.status_code in (401, 403):
            if attempt == 0 and re.search(r"future|not valid yet|\biat\b|nbf", r.text, re.I):
                time.sleep(1.5)
                continue
            return None
        raise AuthUnavailable(f"Supabase auth answered {r.status_code}")
    return None


_users: dict[str, tuple[float, dict]] = {}


def _user_for(settings: Settings, token: str) -> dict | None:
    """Remember a good answer for two minutes; never remember a bad one (a hiccup shouldn't lock someone out)."""
    hit = _users.get(token)
    if hit and hit[0] > time.time():
        return hit[1]
    data = fetch_supabase_user(settings, token)
    if data and data.get("id"):
        if len(_users) > 5000:
            _users.clear()
        _users[token] = (time.time() + 120, data)
    return data


def current_user(authorization: str = Header(default=""), settings: Settings = Depends(get_settings)) -> User:
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(503, "Accounts are not configured on this server.")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Sign in required.")
    try:
        data = _user_for(settings, token)
    except AuthUnavailable as exc:
        log.warning("Couldn't check a sign-in: %s", exc)
        raise HTTPException(503, "Couldn't check your sign-in just now. Try again in a moment.") from exc
    if not data or not data.get("id"):
        raise HTTPException(401, "Your session expired. Sign in again.")
    meta = data.get("app_metadata") or {}
    personal = billing.is_pro(meta)
    team = not personal and cached(("teampro", data["id"]), 60, lambda: billing.team_pro_for_user(settings, data["id"]))
    return User(id=data["id"], email=(data.get("email") or "").strip().lower(),
                pro=personal or team, customer_id=meta.get("stripe_customer_id") or "",
                plan_source="personal" if personal else "team" if team else "",
                subscription_id=meta.get("stripe_subscription_id") or "")
