"""Referrals by HS Finest: happy customers send their friends to the rep, and each friend lands in the rep's pipeline.

A rep makes a referral link for a customer (`referrers`, with an unguessable code). The customer shares it; a friend
opens firstknock.hsfinest.com/r/?c=CODE (referrals.hsfinest.com links forward there), sees "<customer's first name> recommends <rep> at <company>", and leaves
their details. That creates a `referrals` row and a FirstKnock pipeline lead (prospect_id ref-<id>) for the rep.
Each referral's progress is read from that lead's stage, and a reward the rep promised becomes "owed" when the lead
is Won, until the rep marks it paid. Stored in Supabase (migrations/034_referrals.sql), service key only.
"""
from __future__ import annotations

import re
import secrets
from datetime import date, datetime, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api import pipeline as pipe
from api.auth import User
from api.settings import Settings

FREE_ACTIVE_LINKS = 3
CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"   # no look-alikes (0/o, 1/l/i)
CODE_LEN = 10
REFERRER_FIELDS = "id,code,customer_name,customer_contact,reward,note,active,created_at"
REFERRAL_FIELDS = "id,referrer_id,name,phone,email,address,note,prospect_id,reward_status,reward_paid_on,created_at"
CODE_RE = re.compile(rf"^[{CODE_ALPHABET}]{{{CODE_LEN}}}$")


def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LEN))


def first_name(full: str) -> str:
    """What the public page shows of the customer: their first name only."""
    part = (full or "").strip().split()
    return part[0][:40] if part else "A customer"


def clean_referrer(body: dict) -> dict:
    name = str(body.get("customer_name") or "").strip()[:120]
    if not name:
        raise HTTPException(422, "Add the customer's name.")
    return {"customer_name": name, "customer_contact": str(body.get("customer_contact") or "").strip()[:120] or None,
            "reward": str(body.get("reward") or "").strip()[:120] or None, "note": str(body.get("note") or "").strip()[:300] or None,
            "active": body.get("active") is not False}


def clean_submission(body: dict) -> dict:
    """A friend's details from the public page. Name plus a phone or email; everything short and plain."""
    if str(body.get("website") or "").strip():   # the hidden field only bots fill in
        raise HTTPException(400, "That didn't go through. Try again.")
    name = str(body.get("name") or "").strip()[:120]
    phone = re.sub(r"[^\d+()\- .]", "", str(body.get("phone") or ""))[:40].strip()
    email = str(body.get("email") or "").strip()[:160]
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(422, "That email doesn't look right.")
    if not name or not (len(re.sub(r"\D", "", phone)) >= 7 or email):
        raise HTTPException(422, "Add your name and a phone number or email so they can reach you.")
    if body.get("consent") is not True:
        raise HTTPException(422, "Tick the box to say it's OK to contact you.")
    return {"name": name, "phone": phone or None, "email": email or None,
            "address": str(body.get("address") or "").strip()[:200] or None,
            "note": str(body.get("note") or "").strip()[:500] or None}


def progress(referrals: list[dict], stages: dict[str, str]) -> list[dict]:
    """Each referral with its pipeline stage, and its reward owed once the lead is Won."""
    out = []
    for r in referrals:
        stage = stages.get(r.get("prospect_id") or "", "Removed from pipeline")
        reward = r.get("reward_status") or "none"
        if reward == "none" and stage == "Won":
            reward = "owed"
        out.append({**r, "stage": stage, "reward_status": reward})
    return out


def lead_for(referral: dict, referrer: dict) -> dict:
    """The pipeline lead a referral becomes."""
    who = referrer.get("customer_name") or "a customer"
    contact = " · ".join(x for x in (referral.get("phone"), referral.get("email")) if x)
    return {"name": referral["name"], "category": f"Referral from {who}", "stage": "New lead",
            "note": " · ".join(x for x in (f"Referred by {who}", contact, referral.get("address"), referral.get("note") and f"They said: {referral['note']}",
                                           referrer.get("reward") and f"Reward promised: {referrer['reward']}") if x)[:4000],
            "next_follow_up": date.today().isoformat(),
            **({"phone": referral["phone"]} if referral.get("phone") else {}),
            **({"address": referral["address"]} if referral.get("address") else {})}


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Referrals are not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and ("referr" in r.text and ("does not exist" in r.text or "PGRST205" in r.text))):
        raise HTTPException(503, "Referrals aren't set up yet: run migrations/034_referrals.sql in Supabase.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


def list_referrers(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_url(settings, "referrers"), headers=_headers(settings),
                     params={"select": REFERRER_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "created_at.desc", "limit": "2000"}, timeout=20)
    _check(r)
    return r.json()


def list_referrals(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_url(settings, "referrals"), headers=_headers(settings),
                     params={"select": REFERRAL_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "created_at.desc", "limit": "5000"}, timeout=20)
    _check(r)
    return r.json()


def create_referrer(settings: Settings, user: User, row: dict) -> dict:
    for _ in range(3):   # a code collision is astronomically unlikely; try again if it ever happens
        r = requests.post(_url(settings, "referrers"), headers=_headers(settings, {"Prefer": "return=representation"}),
                          json=[{**row, "code": new_code(), "owner_user_id": user.id, "owner_email": user.email}], timeout=20)
        if r.status_code != 409:
            break
    _check(r)
    return r.json()[0]


def update_referrer(settings: Settings, user: User, referrer_id: int, fields: dict) -> dict:
    r = requests.patch(_url(settings, "referrers"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{referrer_id}", "owner_user_id": f"eq.{user.id}"}, json=fields, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Referral link not found.")
    return rows[0]


def set_reward(settings: Settings, user: User, referral_id: int, status: str) -> dict:
    fields = {"reward_status": status, "reward_paid_on": date.today().isoformat() if status == "paid" else None}
    r = requests.patch(_url(settings, "referrals"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{referral_id}", "owner_user_id": f"eq.{user.id}"}, json=fields, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Referral not found.")
    return rows[0]


def get_profile(settings: Settings, user_id: str) -> dict:
    r = requests.get(_url(settings, "referral_profiles"), headers=_headers(settings),
                     params={"select": "display_name,company,blurb", "user_id": f"eq.{user_id}"}, timeout=20)
    _check(r)
    rows = r.json()
    return rows[0] if rows else {"display_name": "", "company": "", "blurb": ""}


def save_profile(settings: Settings, user: User, body: dict) -> dict:
    row = {"user_id": user.id, "display_name": str(body.get("display_name") or "").strip()[:80],
           "company": str(body.get("company") or "").strip()[:80], "blurb": str(body.get("blurb") or "").strip()[:300],
           "updated_at": datetime.now(timezone.utc).isoformat()}
    r = requests.post(_url(settings, "referral_profiles"), headers=_headers(settings, {"Prefer": "resolution=merge-duplicates"}),
                      params={"on_conflict": "user_id"}, json=[row], timeout=20)
    _check(r)
    return {k: row[k] for k in ("display_name", "company", "blurb")}


def referrer_by_code(settings: Settings, code: str) -> dict:
    """The active link behind a public code, or 404 (an unknown and a switched-off link look the same)."""
    if not CODE_RE.match(code or ""):
        raise HTTPException(404, "This referral link isn't working. Ask the person who sent it for a new one.")
    r = requests.get(_url(settings, "referrers"), headers=_headers(settings),
                     params={"select": "id,code,customer_name,reward,active,owner_user_id,owner_email", "code": f"eq.{code}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows or rows[0].get("active") is False:
        raise HTTPException(404, "This referral link isn't working. Ask the person who sent it for a new one.")
    return rows[0]


def public_page(settings: Settings, code: str) -> dict:
    ref = referrer_by_code(settings, code)
    prof = get_profile(settings, ref["owner_user_id"])
    return {"customer": first_name(ref["customer_name"]), "rep": prof.get("display_name") or "",
            "company": prof.get("company") or "", "blurb": prof.get("blurb") or ""}


def submit(settings: Settings, code: str, body: dict) -> dict:
    ref = referrer_by_code(settings, code)
    friend = clean_submission(body)
    r = requests.post(_url(settings, "referrals"), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**friend, "referrer_id": ref["id"], "owner_user_id": ref["owner_user_id"], "reward_status": "none"}], timeout=20)
    _check(r)
    row = r.json()[0]
    prospect_id = f"ref-{row['id']}"
    owner = User(id=ref["owner_user_id"], email=ref.get("owner_email") or "")
    pipe.upsert_entry(settings, owner, prospect_id, lead_for(friend, ref))
    requests.patch(_url(settings, "referrals"), headers=_headers(settings), params={"id": f"eq.{row['id']}"},
                   json={"prospect_id": prospect_id}, timeout=20)
    return {"ok": True}
