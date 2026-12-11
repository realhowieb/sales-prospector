"""Spots: vacant and for-lease buildings a rep notices in the field, watched until a tenant shows up.

A rep logs a spot from the sidewalk (location, address, what they saw, the leasing broker's details, read off
the sign by Claude when the server has an Anthropic key; the photo itself is never stored). Every morning, and
whenever the rep opens Spots or Today, `find_matches` checks each watched spot against new building permits,
liquor licenses, map listings and news at the same address; a hit means someone is moving in.
Stored in Supabase `spots` (migrations/032_spots.sql), written only with the service key.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import re
from datetime import date, datetime, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api import near
from api.auth import User
from api.settings import Settings

log = logging.getLogger("spots")

KINDS = {"for_lease": "For lease", "vacant": "Vacant", "coming_soon": "Coming soon", "construction": "Under construction"}
STATUSES = ("watching", "tenant_found", "won", "closed")
FIELDS = ("id,address,city,lat,lon,kind,note,broker_name,broker_company,broker_phone,broker_email,status,matches,"
          "created_at,updated_at")
EDITABLE = ("address", "city", "lat", "lon", "kind", "note", "broker_name", "broker_company", "broker_phone",
            "broker_email", "status")
MAX_SPOTS = 500
NEAR_METERS = 60  # a new map listing this close to a spot is the same building

ABBREV = {"street": "st", "avenue": "ave", "av": "ave", "road": "rd", "boulevard": "blvd", "drive": "dr",
          "lane": "ln", "court": "ct", "place": "pl", "parkway": "pkwy", "highway": "hwy", "expressway": "expy",
          "north": "n", "south": "s", "east": "e", "west": "w", "el": "el", "camino": "camino", "real": "real"}


# --------------------------------------------------------------------------- #
# Pure helpers
# --------------------------------------------------------------------------- #
def clean_spot(body: dict) -> dict:
    out = {}
    for k in EDITABLE:
        if k not in body:
            continue
        v = body[k]
        if k in ("lat", "lon"):
            try:
                v = round(float(v), 6) if v is not None and v != "" else None
            except (TypeError, ValueError):
                v = None
        elif k == "kind":
            v = v if v in KINDS else "for_lease"
        elif k == "status":
            v = v if v in STATUSES else "watching"
        else:
            v = str(v or "").strip()[:300 if k in ("address", "note") else 120] or None
        out[k] = v
    if "address" in out and not out["address"] and not (out.get("lat") and out.get("lon")):
        raise HTTPException(422, "A spot needs an address or a location.")
    return out


def address_key(address: str | None) -> str:
    """'101 University Avenue, Suite 2' -> '101 university': the street number and the street's first word,
    which is what the same building's records have in common."""
    if not address:
        return ""
    a = address.lower().split(",")[0]
    a = re.sub(r"\b(suite|ste|unit|apt|#)\s*\S+", " ", a)
    a = re.sub(r"[^a-z0-9 ]", " ", a)
    words = [ABBREV.get(w, w) for w in a.split()]
    if len(words) < 2 or not re.match(r"^\d+[a-z]?$", words[0]):
        return ""
    street = [w for w in words[1:] if w not in ("n", "s", "e", "w")]
    return f"{words[0]} {street[0]}" if street else ""


def _same_city(a: str | None, b: str | None) -> bool:
    return not a or not b or a.strip().lower() == b.strip().lower()


def find_matches(spot: dict, rows: dict[str, list[dict]]) -> list[dict]:
    """Records at the spot's address: [{key, source, title, detail, date, link}]."""
    key = address_key(spot.get("address"))
    city = spot.get("city")
    since = str(spot.get("created_at") or "")[:10]
    out = []
    for r in rows.get("permits", []):
        if key and address_key(r.get("Address")) == key and _same_city(city, r.get("City")):
            out.append({"key": f"permit:{r.get('Permit #')}", "source": "Building permit",
                        "title": r.get("Business") or r.get("Signal") or "Building permit",
                        "detail": " · ".join(x for x in (r.get("Signal"), r.get("Status"), (r.get("Description") or "")[:160]) if x),
                        "date": r.get("Opened"), "link": r.get("Map") or ""})
    for r in rows.get("licenses", []):
        if key and address_key(r.get("Address")) == key and _same_city(city, r.get("City")):
            out.append({"key": f"abc:{r.get('ABC file #')}", "source": "Liquor license", "title": r.get("Business") or "New license",
                        "detail": " · ".join(x for x in (r.get("Type"), r.get("Trigger"), r.get("Person to ask for") and
                                                         f"ask for {r['Person to ask for']}") if x),
                        "date": str(r.get("Licensed") or "")[:10] or None, "link": r.get("ABC record") or ""})
    lat, lon = spot.get("lat"), spot.get("lon")
    for r in rows.get("map", []):
        added = str(r.get("Added") or "")[:10]
        near_it = lat is not None and lon is not None and r.get("lat") is not None and \
            near.miles(float(lat), float(lon), float(r["lat"]), float(r["lon"])) * 1609.34 <= NEAR_METERS
        same_addr = key and address_key(r.get("Address")) == key and _same_city(city, r.get("City"))
        if (near_it or same_addr) and (not since or added >= since):
            out.append({"key": f"osm:{r.get('OSM id')}", "source": "New on the map", "title": r.get("Business") or "New business",
                        "detail": r.get("Kind") or "", "date": added or None, "link": r.get("Map") or ""})
    if key:
        number, word = key.split(" ", 1)
        rx = re.compile(rf"\b{re.escape(number)}\s+{re.escape(word)}", re.I)
        for r in rows.get("news", []):
            if rx.search(r.get("Headline") or ""):
                out.append({"key": f"news:{r.get('Link')}", "source": "In the news", "title": r.get("Headline") or "",
                            "detail": r.get("Source") or "", "date": r.get("Date"), "link": r.get("Link") or ""})
    return out


def merge_matches(existing: list[dict], found: list[dict], today: date) -> tuple[list[dict], list[dict]]:
    """(all matches, the ones new today). Each keeps the day it was first found."""
    known = {m["key"] for m in existing}
    new = [{**m, "found_on": today.isoformat()} for m in found if m["key"] not in known]
    return existing + new, new


# --------------------------------------------------------------------------- #
# Reading the leasing sign (optional: needs ANTHROPIC_API_KEY on the server)
# --------------------------------------------------------------------------- #
SIGN_SCHEMA = {
    "type": "object",
    "properties": {
        "is_sign": {"type": "boolean", "description": "False if the photo isn't a property sign or storefront notice."},
        "kind": {"type": "string", "enum": [*KINDS, "unknown"]},
        "broker_name": {"type": "string", "description": "The leasing agent's name, or empty."},
        "broker_company": {"type": "string", "description": "The brokerage or landlord company, or empty."},
        "broker_phone": {"type": "string", "description": "The main phone number on the sign, as printed, or empty."},
        "broker_email": {"type": "string", "description": "An email address on the sign, or empty."},
        "address": {"type": "string", "description": "The property's own street address or unit/suite number if the sign or storefront shows it (e.g. '10065 E Estates Dr' or 'Unit 10065'), not the broker's office address; or empty."},
        "note": {"type": "string", "description": "Other useful text: square footage, 'coming soon: <tenant>', uses allowed. Short."},
    },
    "required": ["is_sign", "kind", "broker_name", "broker_company", "broker_phone", "broker_email", "address", "note"],
    "additionalProperties": False,
}
SIGN_SYSTEM = ("You read photos of commercial real-estate signs (For Lease, Available, Coming Soon, construction "
               "banners) taken by a door-to-door sales rep. Copy the contact details exactly as printed; never guess "
               "a number or name that isn't visible. Leave a field empty when it isn't on the sign.")


def ai_available() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def read_sign(image: bytes, media_type: str) -> dict | None:
    """The sign's contact details, or None if AI isn't set up or it couldn't read a sign."""
    if not ai_available():
        return None
    try:
        import anthropic
    except ImportError:
        return None
    client = anthropic.Anthropic(timeout=45.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=2000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=SIGN_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": SIGN_SCHEMA}},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type,
                                             "data": base64.standard_b64encode(image).decode()}},
                {"type": "text", "text": "Read this sign."},
            ]}],
        )
    except anthropic.APIConnectionError as exc:
        log.warning("Sign reader unreachable: %s", exc)
        return None
    except anthropic.APIStatusError as exc:
        log.warning("Sign reader error %s: %s", exc.status_code, exc.message)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("is_sign"):
        return None
    return sign_fields(data)


def sign_fields(data: dict) -> dict:
    """The sign reader's answer, trimmed to what a spot stores: address and note up to 300 characters (as on save),
    the leasing contact's fields up to 120. A longer limit on the note keeps tenant names and contact hints whole."""
    out = {k: (data.get(k) or "").strip()[:300 if k in ("address", "note") else 120]
           for k in ("broker_name", "broker_company", "broker_phone", "broker_email", "address", "note")}
    return out | {"kind": data.get("kind") if data.get("kind") in KINDS else None}


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Spots are not configured on this server.")
    h = {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
         "Content-Type": "application/json"}
    return {**h, **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and ("spots" in r.text and ("does not exist" in r.text or "PGRST205" in r.text))):
        raise HTTPException(503, "Spots aren't set up yet: run migrations/032_spots.sql in Supabase.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings) -> str:
    return f"{settings.supabase_url}/rest/v1/spots"


def list_spots(settings: Settings, user: User | None = None, status: str | None = None) -> list[dict]:
    params = {"select": FIELDS + ",owner_user_id", "order": "created_at.desc", "limit": "5000"}
    if user:
        params["owner_user_id"] = f"eq.{user.id}"
    if status:
        params["status"] = f"eq.{status}"
    r = requests.get(_url(settings), headers=_headers(settings), params=params, timeout=20)
    _check(r)
    return r.json()


def create_spot(settings: Settings, user: User, spot: dict) -> dict:
    if len(list_spots(settings, user)) >= MAX_SPOTS:
        raise HTTPException(422, f"You can keep up to {MAX_SPOTS} spots. Close some you're done with.")
    row = {**spot, "owner_user_id": user.id, "status": spot.get("status") or "watching", "matches": []}
    r = requests.post(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}), json=[row], timeout=20)
    _check(r)
    return r.json()[0]


def update_spot(settings: Settings, user_id: str, spot_id: int, fields: dict) -> dict:
    body = {**fields, "updated_at": datetime.now(timezone.utc).isoformat()}
    r = requests.patch(_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{spot_id}", "owner_user_id": f"eq.{user_id}"}, json=body, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Spot not found.")
    return rows[0]


def delete_spot(settings: Settings, user: User, spot_id: int) -> None:
    r = requests.delete(_url(settings), headers=_headers(settings), params={"id": f"eq.{spot_id}", "owner_user_id": f"eq.{user.id}"},
                        timeout=20)
    _check(r)


def check(settings: Settings, spots: list[dict], load: dict, today: date, save: bool = True) -> list[dict]:
    """Look for a tenant at every watched spot. `load[source](cities)` gives that source's rows. Saves new
    matches (and flips the spot to tenant_found); returns [{spot, new}] for spots with something new."""
    watching = [s for s in spots if s.get("status") in ("watching", "tenant_found")]
    if not watching:
        return []
    cities = tuple(sorted({s["city"] for s in watching if s.get("city")}))
    rows: dict[str, list[dict]] = {}
    for source, fn in load.items():
        try:
            rows[source] = fn(cities) if cities else []
        except Exception as exc:  # noqa: BLE001 — one source down shouldn't stop the others
            log.info("Spots: %s unavailable: %s", source, getattr(exc, "detail", exc))
            rows[source] = []
    out = []
    for s in watching:
        merged, new = merge_matches(s.get("matches") or [], find_matches(s, rows), today)
        if new:
            if save:
                fields = {"matches": merged}
                if s.get("status") == "watching":
                    fields["status"] = "tenant_found"
                update_spot(settings, s["owner_user_id"], s["id"], fields)
            s.update(matches=merged, status="tenant_found" if s.get("status") == "watching" else s["status"])
            out.append({"spot": s, "new": new})
    return out


def email_for(found: list[dict]) -> tuple[str, str, str]:
    """(subject, text, html) for spots where a tenant just showed up."""
    import html as h

    first = found[0]
    n = len(found)
    subject = (f"🔔 Something's moving into {first['spot'].get('address') or 'your spot'}" if n == 1
               else f"🔔 {n} of your vacant spots have new activity")
    lines, blocks = [], []
    for f in found:
        s = f["spot"]
        lines.append(f"{s.get('address') or 'Spot'}{', ' + s['city'] if s.get('city') else ''}:")
        items = ""
        for m in f["new"]:
            lines.append(f"  - {m['source']}: {m['title']}{' · ' + m['detail'] if m.get('detail') else ''}")
            detail = f"<br><span style='color:#5f6b66'>{h.escape(m['detail'])}</span>" if m.get("detail") else ""
            items += f"<li><b>{h.escape(m['source'])}:</b> {h.escape(m['title'])}{detail}</li>"
        broker = " · ".join(x for x in (s.get("broker_name"), s.get("broker_company"), s.get("broker_phone")) if x)
        if broker:
            lines.append(f"  Leasing contact: {broker}")
        blocks.append(f"<h3 style='margin:16px 0 4px'>{h.escape(s.get('address') or 'Spot')}</h3><ul style='margin:0;padding-left:18px'>{items}</ul>"
                      + (f"<p style='color:#5f6b66;margin:4px 0'>Leasing contact: {h.escape(broker)}</p>" if broker else ""))
    url = os.environ.get("WEB_URL", "https://firstknock.hsfinest.com").rstrip("/") + "/spots/"
    text = "\n".join(["A spot you're watching has new activity: someone may be moving in. Get there first.", "", *lines, "",
                      f"See your spots: {url}"])
    body = (f"<div style='font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:auto;color:#17201c'>"
            f"<h2 style='margin:0 0 6px'>🔔 Someone may be moving in</h2>"
            f"<p style='color:#5f6b66;margin:0'>A vacant spot you're watching has new activity. Get there before the other vendors do.</p>"
            f"{''.join(blocks)}<p style='margin-top:18px'><a href='{url}' style='background:#c6432a;color:#fff;padding:10px 16px;"
            f"border-radius:8px;text-decoration:none;font-weight:600'>Open my spots</a></p></div>")
    return subject, text, body


def run_alerts(settings: Settings, load: dict, today: date, dry_run: bool = False) -> dict:
    """Daily: check every rep's watched spots and email the ones where a tenant just showed up."""
    from api import digest, payday_alerts  # local imports: only their email helpers are needed

    report = {"sent": 0, "checked": 0, "failed": 0, "errors": []}
    try:
        everyone = [s for s in list_spots(settings) if s.get("status") in ("watching", "tenant_found")]
    except HTTPException as exc:
        return {**report, "errors": [exc.detail]}
    by_owner: dict[str, list[dict]] = {}
    for s in everyone:
        by_owner.setdefault(s["owner_user_id"], []).append(s)
    for owner, spots in by_owner.items():
        try:
            report["checked"] += len(spots)
            found = check(settings, spots, load, today, save=not dry_run)
            email = payday_alerts.user_email(settings, owner) if found else ""
            if found and email:
                subject, text, body = email_for(found)
                if not dry_run:
                    digest.send_email(settings, email, subject, text, body)
                report["sent"] += 1
        except Exception as exc:  # noqa: BLE001 — keep going for the other reps
            report["failed"] += 1
            report["errors"].append(f"{owner[:8]}: {getattr(exc, 'detail', type(exc).__name__)}")
    return report
