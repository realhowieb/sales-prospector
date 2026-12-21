"""FirstKnock API. Run: uvicorn api.main:app

Endpoints (all /v1 routes need a Supabase sign-in, sent as `Authorization: Bearer <token>`):
GET  /healthz
GET  /v1/me
GET  /v1/account/export · DELETE /v1/account   download all your data / delete your HS Finest account
GET  /v1/options                      territories, metros, categories, sales profiles
GET  /v1/leads/licenses               pending / new liquor licenses (CA ABC daily file)
POST /v1/leads/licenses/contacts      same list with phone / email / website looked up
GET  /v1/leads/news                   local news about openings, leases and moves
GET  /v1/leads/new-on-map             businesses newly added to OpenStreetMap
GET  /v1/leads/permits                commercial build-out / move-in permits (Palo Alto so far)
GET  /v1/today?source=…&cities=…       the Today feed: leads sorted into Opening / Moving / Building out, with stage
GET  /v1/near?lat&lon                  the cities around the rep (for "Near me")
GET/POST /v1/spots · PUT/DELETE /v1/spots/{id} · POST /v1/spots/check · POST /v1/spots/read-sign   vacant spots
Miles (miles.hsfinest.com): GET/POST /v1/miles/trips · PUT/DELETE /v1/miles/trips/{id} · same for /v1/miles/expenses and /v1/miles/tolls
  POST /v1/miles-read-toll (a photo of a toll notice or ticket)
  GET /v1/miles-summary?year · GET/PUT /v1/miles-settings · GET /v1/miles-route-suggestions · POST /v1/miles-read-receipt
Referrals (FirstKnock → My Pipeline → Referrals; friends use /r/): GET/POST /v1/referrers · PUT /v1/referrers/{id} · GET /v1/referrals
  PUT /v1/referrals/{id}/reward · GET/PUT /v1/referral-profile
  GET/POST /v1/public/referral/{code}   (no sign-in: the page a customer's friend fills in)
Booked (managed in FirstKnock → My Pipeline → Bookings; customers book on booked.hsfinest.com): GET/PUT /v1/booking-page · GET /v1/bookings · POST /v1/bookings/{id}/cancel
  GET/POST /v1/public/booking/{code} · POST /v1/public/booking-cancel   (no sign-in: the booking page)
Closer (closer.hsfinest.com): GET/POST /v1/quotes · GET/PUT/DELETE /v1/quotes/{id} · POST /v1/quotes/{id}/void
  POST /v1/quotes/{id}/reopen · POST /v1/quotes/{id}/deposit · GET/PUT /v1/closer-profile
  GET /v1/public/quote/{code} · POST /v1/public/quote/{code}/sign   (no sign-in: the signing page)
  POST /v1/public/demo · POST /v1/public/sales-chat   (no sign-in: hsfinest.com's instant demo and sales chat)
GET  /v1/discover                     businesses in an area by category, scored (lat/lon/radius_mi: around the rep)
GET  /v1/pipeline · PUT/DELETE /v1/pipeline/{prospect_id}   (a PUT with `visit` also records a door knock)
POST /v1/pipeline-read-card          a business card photo -> lead details (the photo isn't kept)
POST /v1/pipeline-read-list          a photo of a lead list -> the businesses in it (the photo isn't kept)
POST /v1/route-plan                  Plan my day: the most important stops, in order, with a reason each
GET  /v1/business                    a business's profile: your history with it and what's happening at its address
POST /v1/phones/lookup               call ahead: find phone numbers for leads that have none (map, then web)
POST /v1/notes/tidy                  quick note: what the rep said after a door or call -> a clean note and follow-up
GET  /v1/stats?days=28                 the rep's door knocks, answers and wins
GET/POST /v1/routes · GET/PUT/DELETE /v1/routes/{id} · POST /v1/routes/{id}/visit   saved knock routes
GET/PUT /v1/digest · POST /v1/digest/test   lead email settings (daily or weekly) / send a test now
Payday (payday.hsfinest.com, commission tracking):
GET/POST /v1/payday/sales · PUT/DELETE /v1/payday/sales/{id}
GET /v1/payday/summary?month=YYYY-MM · GET/PUT /v1/payday/settings
GET /v1/payday/won                    FirstKnock leads marked Won that aren't logged yet
GET/POST /v1/payday/rules · PUT/DELETE /v1/payday/rules/{id} · POST /v1/payday/rules/parse   payout rules
GET /v1/payday/timeline · PUT /v1/payday/payouts/{id} · GET /v1/payday/audit?start&end
GET/POST /v1/payday/jobs · GET/PUT/DELETE /v1/payday/jobs/{id} · GET/PUT /v1/payday/jobs-settings   Jobs (Aftercare)
POST /v1/payday/jobs/{id}/installed|cancel|reopen|hold|contact|link-sent|referral|review-asked|step
GET /v1/public/job/{code} · POST /v1/public/job/{code}/message   the customer's install status page (no sign-in)
Crew (crew.hsfinest.com, teams for sales managers):
GET/POST/PUT/DELETE /v1/crew · POST /v1/crew/join · POST /v1/crew/leave · POST /v1/crew/code
PUT/DELETE /v1/crew/members/{user_id} · GET /v1/crew/leaderboard?period=today|week|month&metric=… · GET /v1/crew/jobs
GET/POST /v1/crew/contests · DELETE /v1/crew/contests/{id}
POST /v1/crew/billing/checkout · POST /v1/crew/billing/portal   HS Finest Sales Team plan (managers)
POST /internal/digest/run            daily scheduler (X-Digest-Secret header): lead emails, Payday late-payment emails,
                                     Spots alerts, Booked reminders, and the lead-source health check
GET  /internal/health/sources        the lead-source health check now (X-Digest-Secret header; ?alert=1 also sends it)
OpenAPI docs at /docs.
"""
from __future__ import annotations

import base64
import logging
import threading
from typing import Literal
import time
from datetime import date, datetime, timedelta, timezone

import hmac

import requests
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field

import discover_core
import permits
import trades
import trigger_leads
from api import billing, digest
from api import account, crew, limits, payday, visits
from api import saved_routes as sroutes
from api import payday_rules as prules
from api import payday_alerts
from api import today as today_mod
from api import near as near_mod
from api import spots as spots_mod
from api import miles as miles_mod
from api import tolls as tolls_mod
from api import referrals as ref_mod
from api import booked as booked_mod
from api import cards as cards_mod
from api import notes as notes_mod
from api import sales_demo
from api import health
from api import route_plan
from api import phones as phones_mod
from api import closer as closer_mod
from api import aftercare as care
from api import pipeline as pipe
from api.auth import User, current_user, get_settings
from api import cache
from api.cache import cached, cached_or_stale
from api.settings import Settings, load_settings

log = logging.getLogger("api")
# Uvicorn's own logger prints at INFO on Render; the "api" logger shows warnings only (no logging set-up).
demo_log = logging.getLogger("uvicorn.error")
from prospecting_core import PRODUCT_PROFILES

VERSION = "1.0.0"
UA = discover_core.USER_AGENT

def _init_error_alerts() -> None:
    """Send unexpected errors to Sentry when SENTRY_DSN is set (Render env). No personal data is sent."""
    import os

    dsn = os.environ.get("SENTRY_DSN", "").strip()
    if not dsn:
        return
    try:
        import sentry_sdk
    except ImportError:
        return
    sentry_sdk.init(dsn=dsn, environment=os.environ.get("SENTRY_ENVIRONMENT", "production"),
                    release=f"firstknock-api@{VERSION}", send_default_pii=False, traces_sample_rate=0.0)
    sentry_sdk.set_tag("app", "firstknock-api")


_init_error_alerts()
app = FastAPI(title="FirstKnock API", version=VERSION)
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(load_settings().web_origins),
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)


# --------------------------------------------------------------------------- #
# Data sources (module-level so tests can replace them)
# --------------------------------------------------------------------------- #
def abc_csv() -> str:
    return cached("abc_csv", 6 * 3600, lambda: trigger_leads.download_abc_csv(requests, UA))


def likely_city(row: dict, want: str) -> bool:
    """For a business with no city on the map: False when it sits in a known neighboring city whose center is
    nearer than the searched city's (downtown Mountain View inside Palo Alto's rectangle); True otherwise."""
    lat, lon = row.get("lat"), row.get("lon")
    if lat is None or lon is None:
        return True
    boxes = {c.lower(): b for c, b in trigger_leads.CITY_BBOXES.items()}
    if want not in boxes:
        return True
    inside = [(c, b) for c, b in boxes.items() if b[0] <= lat <= b[2] and b[1] <= lon <= b[3]]
    if len(inside) < 2:
        return True
    center = lambda b: ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)  # noqa: E731
    nearest = min(inside, key=lambda cb: near_mod.miles(lat, lon, *center(cb[1])))[0]
    return nearest == want


def city_bbox(city: str) -> tuple[float, float, float, float] | None:
    """Known cities come from the built-in table; others from Nominatim (cached only when found)."""
    if city in trigger_leads.CITY_BBOXES:
        return trigger_leads.CITY_BBOXES[city]
    hit = _geocoded.get(city)
    if hit:
        return hit
    with _geocode_lock:  # Nominatim allows one request a second
        wait = 1.1 - (time.time() - _geocode_last[0])
        if wait > 0:
            time.sleep(wait)
        box = discover_core.geocode(requests, f"{city}, California")
        _geocode_last[0] = time.time()
    if box:
        _geocoded[city] = box
    return box


_geocoded: dict[str, tuple[float, float, float, float]] = {}
_geocode_lock = threading.Lock()
_geocode_last = [0.0]


def territory_bbox(cities: tuple[str, ...]) -> tuple[float, float, float, float]:
    boxes = {c: city_bbox(c) for c in cities}
    missing = [c for c, b in boxes.items() if not b]
    if len(missing) == len(cities):
        raise HTTPException(503, "Couldn't look up those cities on the map right now. Try again in a minute, "
                                 "or pick a preset territory.")
    bbox = trigger_leads.union_bbox(list(boxes.values()))
    s, w, n, e = bbox
    if (n - s) * (e - w) > discover_core.MAX_BBOX_AREA:
        raise HTTPException(422, "That territory is too big for one search — pick fewer cities.")
    return bbox


def overpass(query: str, mirrors=None) -> list[dict]:
    try:
        return trigger_leads.fetch_listings(requests, query, UA, mirrors=mirrors)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


def palo_alto_csv() -> str:
    def compute():
        try:
            return permits.download_palo_alto(requests, UA)
        except Exception as exc:
            raise HTTPException(503, "Palo Alto's permit data isn't responding right now. Try again in a few minutes.") from exc

    return cached("palo_alto_permits", 12 * 3600, compute)


def news(cities: tuple[str, ...], days: int) -> list[dict]:
    return trigger_leads.fetch_news(requests, list(cities), UA, days)


def discover_fetch(query: str) -> list[dict]:
    try:
        return discover_core.fetch_overpass(requests, query)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


def geocode_area(area: str):
    return discover_core.geocode(requests, area)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def parse_cities(cities: str = Query(..., description="Comma-separated California cities, or a preset name")) -> tuple[str, ...]:
    if cities in trigger_leads.PRESET_TERRITORIES:
        return tuple(trigger_leads.PRESET_TERRITORIES[cities])
    # Sorted, so the same cities in another order (near me, a block further on) reuse the same cached results.
    out = tuple(sorted(dict.fromkeys(c.strip().title() for c in cities.split(",") if c.strip())))
    if not out:
        raise HTTPException(422, "Pick at least one city.")
    if len(out) > 25:
        raise HTTPException(422, "Pick 25 cities or fewer.")
    return out


def _licenses(cities: tuple[str, ...], days: int) -> list[dict]:
    rows = cached(("licenses", cities, days), 6 * 3600, lambda: trigger_leads.parse_abc(abc_csv(), list(cities),
                                                                                         issued_days=days))
    return [dict(r) for r in rows]


def _chain_filter(rows: list[dict], hide_chains: bool, key: str) -> list[dict]:
    return [r for r in rows if not (hide_chains and r.get(key))]


def san_jose_csv() -> str:
    def compute():
        try:
            return permits.download_san_jose(requests, UA)
        except Exception as exc:
            raise HTTPException(503, "San Jose's permit data isn't responding right now.") from exc

    return cached("san_jose_permits", 12 * 3600, compute)


def san_francisco_rows(days: int) -> list[dict]:
    def compute():
        try:
            return permits.download_san_francisco(requests, UA, date.today() - timedelta(days=days))
        except Exception as exc:
            raise HTTPException(503, "San Francisco's permit data isn't responding right now.") from exc

    return cached(("sf_permits", days), 12 * 3600, compute)


PERMIT_CITIES = {  # city -> (raw data loader, parser)
    "Palo Alto": (lambda days: palo_alto_csv(), permits.parse_palo_alto),
    "San Jose": (lambda days: san_jose_csv(), permits.parse_san_jose),
    "San Francisco": (san_francisco_rows, permits.parse_san_francisco),
}


def _permit_rows(cities: tuple[str, ...], days: int, include_minor: bool = False) -> list[dict]:
    rows: list[dict] = []
    failed: list[HTTPException] = []
    for city in cities:
        if city not in PERMIT_CITIES:
            continue
        load, parse = PERMIT_CITIES[city]
        try:
            rows += cached(("permits", city, days, include_minor), 12 * 3600,
                           lambda: parse(load(days), days=days, include_minor=include_minor))
        except HTTPException as exc:  # one city's feed being down shouldn't hide the others
            failed.append(exc)
    if failed and not rows:
        raise failed[0]
    return sorted(rows, key=lambda r: (r["Score"], r["Opened"]), reverse=True)


def _new_on_map(cities: tuple[str, ...], days: int) -> tuple[list[dict], float | None]:
    """New map listings in these cities, and when they were fetched if the map servers were busy (else None)."""
    def compute():
        since = date.today() - timedelta(days=days)
        query = trigger_leads.osm_new_query(territory_bbox(cities), since)
        return trigger_leads.parse_new_on_map(overpass(query, trigger_leads.NEW_ON_MAP_MIRRORS), hide_chains=False)

    rows, stale = cached_or_stale(("newmap", cities, days), 12 * 3600, compute)
    return in_territory(rows, cities), stale


def _new_on_map_rows(cities: tuple[str, ...], days: int) -> list[dict]:
    return _new_on_map(cities, days)[0]


def stale_label(fetched_at: float | None) -> str | None:
    """When busy map servers mean older results are shown: when those were fetched (ISO), else None."""
    return datetime.fromtimestamp(fetched_at, timezone.utc).isoformat() if fetched_at else None


def in_territory(rows: list[dict], cities: tuple[str, ...]) -> list[dict]:
    """Keep listings in the territory's own cities. The map search covers one rectangle around all of them, and
    for a spread-out territory (East Bay) that rectangle crosses the water into other cities (the Peninsula).
    A listing with a city must name one of ours; one without is kept if it sits inside one of our cities' boxes."""
    names = {c.strip().lower() for c in cities}
    boxes = [b for b in (city_bbox(c) for c in cities) if b]

    def inside(r):
        try:
            lat, lon = float(r["lat"]), float(r["lon"])
        except (KeyError, TypeError, ValueError):
            return True  # no city and no position: nothing to rule it out on
        return any(s <= lat <= n and w <= lon <= e for s, w, n, e in boxes)

    def ours(r):
        city = (r.get("City") or "").strip().lower()
        return city in names if city else inside(r)

    return [r for r in rows if ours(r)]


def _news_rows(cities: tuple[str, ...], days: int) -> list[dict]:
    return cached(("news", cities, days), 6 * 3600, lambda: news(cities, days))


# What the weekly email pulls for each source (chains hidden; windows comfortably longer than a week).
DIGEST_LOADERS = {
    "permits": lambda c: _chain_filter([dict(r) for r in _permit_rows(c, 30)], True, "Chain"),
    "licenses": lambda c: _chain_filter(_licenses(c, 90), True, "Chain"),
    "news": lambda c: _news_rows(c, 14),
    "map": lambda c: [r for r in _new_on_map_rows(c, 30) if r.get("Note") != "Chain"],
}


def _leads_payload(user: User, extra: dict, rows: list[dict]) -> dict:
    shown, limited = billing.limit_rows(rows, user.pro)
    return {**extra, "count": len(rows), "leads": shown, "limited": limited}


def _cities(territory: str) -> tuple[str, ...]:
    return parse_cities(territory)


_last_call: dict[str, float] = {}


def _throttle(key: str, seconds: float) -> None:
    now = time.time()
    if now - _last_call.get(key, 0) < seconds:
        raise HTTPException(429, "You just sent a test — wait a couple of minutes before sending another.")
    _last_call[key] = now


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #
def local_today(today: date | None) -> date:
    """The rep's own date (the website sends it). The server runs on UTC, which is already tomorrow from
    4 PM Pacific, so "today" and "this week" would roll over early. Trust it within a day of the server's."""
    server = date.today()
    return today if today and abs((today - server).days) <= 1 else server


def visit_day(d: date | None) -> date:
    """The day a door was knocked, in the rep's time zone. A visit made offline can sync days later, so
    accept anything from the last 30 days up to tomorrow (time zones); otherwise use today."""
    server = date.today()
    return d if d and server - timedelta(days=30) <= d <= server + timedelta(days=1) else server


@app.get("/healthz")
def healthz() -> dict:
    return {"ok": True, "version": VERSION}


@app.get("/v1/me")
def me(user: User = Depends(current_user)) -> dict:
    return {"id": user.id, "email": user.email, "plan": "pro" if user.pro else "free",
            "plan_name": billing.PLAN_NAME if user.pro else "Free", "plan_source": user.plan_source or None,
            "trial_days": billing.TRIAL_DAYS if not user.pro and billing.trial_eligible(user.customer_id) else 0,
            "limits": None if user.pro else {"leads": billing.FREE_LEADS, "pipeline": billing.FREE_PIPELINE,
                                             "payday_sales_per_month": billing.PAYDAY_FREE_SALES}}


class DeleteAccount(BaseModel):
    confirm: str = Field(..., description='Must be "DELETE"')


@app.get("/v1/account/export")
def account_export(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    limits.limit(f"export:{user.id}", 5, 3600, "You've downloaded your data a few times already. Try again in an hour.")
    return account.export(settings, user)


@app.delete("/v1/account")
def account_delete(body: DeleteAccount, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    if body.confirm != "DELETE":
        raise HTTPException(422, "Type DELETE to confirm.")
    limits.limit(f"delete:{user.id}", 3, 3600)
    result = account.delete(settings, user, user.subscription_id if user.plan_source == "personal" else "")
    cache.clear()  # drop this person's cached sign-in and plan
    return result


@app.get("/v1/options")
def options(user: User = Depends(current_user)) -> dict:
    return {
        "territories": trigger_leads.PRESET_TERRITORIES,
        "metros": list(discover_core.METROS),
        "categories": list(discover_core.CATEGORIES),
        "profiles": list(PRODUCT_PROFILES),
        "stages": pipe.STAGES,
        "trades": trades.options(),
    }


@app.get("/v1/leads/licenses")
def licenses(cities: tuple[str, ...] = Depends(parse_cities), days: int = Query(180, ge=30, le=365),
             hide_chains: bool = True, trade: str = trades.DEFAULT_TRADE, user: User = Depends(current_user)) -> dict:
    rows = trades.rescore("licenses", _chain_filter(_licenses(cities, days), hide_chains, "Chain"), trade)
    return _leads_payload(user, {"cities": cities}, rows)


@app.post("/v1/leads/licenses/contacts")
def license_contacts(cities: tuple[str, ...] = Depends(parse_cities), days: int = Query(180, ge=30, le=365),
                     hide_chains: bool = True, trade: str = trades.DEFAULT_TRADE,
                     user: User = Depends(current_user)) -> dict:
    billing.require_pro(user.pro, "Phone & email lookup")

    def compute():
        leads = _licenses(cities, days)
        listings = overpass(trigger_leads.osm_contact_query(territory_bbox(cities)))
        return trigger_leads.enrich_contacts(leads, listings, session=requests, user_agent=UA)

    rows = trades.rescore("licenses", _chain_filter([dict(r) for r in cached(("contacts", cities, days), 24 * 3600,
                                                                             compute)], hide_chains, "Chain"), trade)
    return _leads_payload(user, {"cities": cities}, rows)


@app.get("/v1/leads/news")
def news_leads(cities: tuple[str, ...] = Depends(parse_cities), days: int = Query(30, ge=7, le=60),
               trade: str = trades.DEFAULT_TRADE, user: User = Depends(current_user)) -> dict:
    rows = trades.rescore("news", _news_rows(cities, days), trade)
    return _leads_payload(user, {"cities": cities}, rows)


@app.get("/v1/leads/new-on-map")
def new_on_map(cities: tuple[str, ...] = Depends(parse_cities), days: int = Query(60, ge=7, le=180),
               hide_chains: bool = True, trade: str = trades.DEFAULT_TRADE,
               user: User = Depends(current_user)) -> dict:
    rows = trades.rescore("map", [r for r in _new_on_map_rows(cities, days)
                                  if not (hide_chains and r.get("Note") == "Chain")], trade)
    return _leads_payload(user, {"cities": cities}, rows)


@app.get("/v1/leads/permits")
def permit_leads(cities: tuple[str, ...] = Depends(parse_cities), days: int = Query(90, ge=14, le=365),
                 hide_chains: bool = True, include_minor: bool = False, trade: str = trades.DEFAULT_TRADE,
                 user: User = Depends(current_user)) -> dict:
    covered = [c for c in cities if c in permits.COVERED_CITIES]
    rows = trades.rescore("permits", _chain_filter([dict(r) for r in _permit_rows(cities, days, include_minor)],
                                                   hide_chains, "Chain"), trade)
    return _leads_payload(user, {"cities": cities, "covered": covered,
                                 "not_covered": [c for c in cities if c not in covered]}, rows)


# The Today feed: one source at a time (the website asks for all four at once and shows each as it lands).
TODAY_LOADERS = {
    "permits": lambda c: _permit_rows(c, 365),          # a year back, so build-outs nearing opening still show
    "licenses": lambda c: _licenses(c, 120),
    "news": lambda c: _news_rows(c, 30),
    "map": lambda c: _new_on_map_rows(c, 60),
}


@app.get("/v1/today")
def today_feed(source: Literal["permits", "licenses", "news", "map"], cities: tuple[str, ...] = Depends(parse_cities),
               trade: str = trades.DEFAULT_TRADE, today: date | None = None, user: User = Depends(current_user)) -> dict:
    day = local_today(today)
    stale = None
    if source == "map":
        loaded, stale = _new_on_map(cities, 60)
    else:
        loaded = TODAY_LOADERS[source](cities)
    rows = trades.rescore(source, [dict(r) for r in loaded], trade)
    items = today_mod.feed(source, rows, day)  # finished permits (they've moved in) are left out
    shown, limited = billing.limit_rows(items, user.pro)
    covered = [c for c in cities if c in permits.COVERED_CITIES] if source == "permits" else None
    return {"source": source, "count": len(items), "items": shown, "limited": limited, "covered": covered, "stale_since": stale_label(stale)}


# --------------------------------------------------------------------------- #
# Spots: vacant / for-lease buildings the rep is watching
# --------------------------------------------------------------------------- #
class SpotIn(BaseModel):
    address: str | None = Field(None, max_length=300)
    city: str | None = Field(None, max_length=120)
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    kind: str = "for_lease"
    note: str | None = Field(None, max_length=300)
    broker_name: str | None = Field(None, max_length=120)
    broker_company: str | None = Field(None, max_length=120)
    broker_phone: str | None = Field(None, max_length=60)
    broker_email: str | None = Field(None, max_length=120)
    status: str | None = None


class SignPhoto(BaseModel):
    image: str = Field(..., max_length=7_000_000)  # base64; the website shrinks photos to ~1600 px first
    media_type: Literal["image/jpeg", "image/png", "image/webp"] = "image/jpeg"


# The same loaders as the Today feed: a year of permits, so a spot logged months ago still matches.
SPOT_LOADERS = {"permits": lambda c: TODAY_LOADERS["permits"](c), "licenses": lambda c: TODAY_LOADERS["licenses"](c),
                "map": lambda c: TODAY_LOADERS["map"](c), "news": lambda c: TODAY_LOADERS["news"](c)}


@app.get("/v1/spots")
def spots_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"spots": spots_mod.list_spots(settings, user), "kinds": spots_mod.KINDS, "sign_reader": spots_mod.ai_available()}


@app.post("/v1/spots")
def spots_create(body: SpotIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return spots_mod.create_spot(settings, user, spots_mod.clean_spot(body.model_dump()))


@app.put("/v1/spots/{spot_id}")
def spots_update(spot_id: int, body: SpotIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return spots_mod.update_spot(settings, user.id, spot_id, spots_mod.clean_spot(body.model_dump(exclude_unset=True)))


@app.delete("/v1/spots/{spot_id}")
def spots_delete(spot_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    spots_mod.delete_spot(settings, user, spot_id)
    return {"deleted": spot_id}


@app.post("/v1/spots/check")
def spots_check(today: date | None = None, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    """Look for a tenant at every spot the rep is watching now (also runs every morning)."""
    limits.limit(f"spots-check:{user.id}", 30, 3600, "Checked a lot already this hour. Try again later.")
    found = spots_mod.check(settings, spots_mod.list_spots(settings, user), SPOT_LOADERS, local_today(today))
    return {"new": [{"spot_id": f["spot"]["id"], "address": f["spot"].get("address"), "matches": f["new"]} for f in found]}


@app.post("/v1/spots/read-sign")
def spots_read_sign(body: SignPhoto, user: User = Depends(current_user)) -> dict:
    """Read the broker's name, company and phone off a photo of a leasing sign. The photo isn't kept."""
    if not spots_mod.ai_available():
        raise HTTPException(503, "Reading signs isn't turned on for this server. Type the broker's details instead.")
    limits.limit(f"sign:{user.id}", 30, 3600, "That's a lot of signs for one hour. Type the details, or try again later.")
    try:
        image = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That photo didn't come through. Try again.") from exc
    if len(image) > 5_000_000:
        raise HTTPException(422, "That photo is too big. Try again (the app shrinks it first).")
    out = spots_mod.read_sign(image, body.media_type)
    if not out:
        raise HTTPException(422, "Couldn't read a sign in that photo. Try a closer shot, or type the details.")
    return out


@app.get("/v1/business")
def business_profile(id: str = Query("", max_length=200), address: str = Query("", max_length=300),
                     city: str = Query("", max_length=120), lat: float | None = Query(None, ge=-90, le=90),
                     lon: float | None = Query(None, ge=-180, le=180), user: User = Depends(current_user),
                     settings: Settings = Depends(get_settings)) -> dict:
    """Everything FirstKnock knows about one business: the rep's pipeline entry, door knocks and quotes for it,
    a Spot they logged there, and permits, liquor licenses, news and new map listings at its address."""
    entry = next((e for e in pipe.list_entries(settings, user) if e.get("prospect_id") == id), None) if id else None
    address = address or (entry or {}).get("address") or ""
    if lat is None and entry:
        lat, lon = entry.get("lat"), entry.get("lon")
    city = city.strip() or (address.split(",")[1].strip() if address.count(",") >= 1 else "")
    knocks = [v for v in visits.list_visits(settings, [user.id], date.today() - timedelta(days=365)) if v.get("prospect_id") == id] if id else []
    knocks.sort(key=lambda v: v.get("local_date") or "", reverse=True)
    quotes = []
    if id:
        try:
            quotes = [{k: q.get(k) for k in ("id", "title", "status", "total", "signed_at", "created_at")}
                      for q in closer_mod.list_quotes(settings, user) if q.get("prospect_id") == id]
        except HTTPException:
            quotes = []
    key = spots_mod.address_key(address)
    try:
        spot = next((sp for sp in spots_mod.list_spots(settings, user)
                     if (key and spots_mod.address_key(sp.get("address")) == key) or (id and id == f"spot-{sp.get('id')}")), None)
    except HTTPException:
        spot = None
    activity: list[dict] = []
    if city and (key or (lat is not None and lon is not None)):
        rows: dict[str, list[dict]] = {}
        for source, fn in SPOT_LOADERS.items():
            try:
                rows[source] = fn((city.title(),))
            except Exception:  # noqa: BLE001 — one source down shouldn't hide the others
                rows[source] = []
        activity = spots_mod.find_matches({"address": address, "city": city.title(), "lat": lat, "lon": lon, "created_at": None}, rows)
        activity.sort(key=lambda m: str(m.get("date") or ""), reverse=True)
    return {"entry": entry, "visits": knocks[:50], "quotes": quotes, "activity": activity[:30],
            "spot": {k: spot.get(k) for k in ("id", "kind", "status", "note", "broker_name", "broker_company", "broker_phone", "created_at")} if spot else None,
            "watchable": bool(key), "city": city}


class PlanCandidate(BaseModel):
    id: str = Field(..., max_length=200)
    name: str = Field("", max_length=200)
    category: str = Field("", max_length=120)
    address: str | None = Field(None, max_length=300)
    stage: str = Field("", max_length=40)
    next_follow_up: str | None = Field(None, max_length=10)
    outcome: str | None = Field(None, max_length=200)
    call_attempts: int | None = Field(None, ge=0, le=999)
    last_contacted: str | None = Field(None, max_length=10)
    note: str | None = Field(None, max_length=4000)
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    booking_time: str | None = Field(None, max_length=20)   # "10:30 AM" for a booking today
    tenant: str | None = Field(None, max_length=200)       # a spot where someone's moving in
    lead_score: int | None = Field(None, ge=0, le=100)
    hours_today: str | None = Field(None, max_length=120)     # "11:30am–2:45pm, 5:30pm–8:45pm" or "closed"
    open_now: str | None = Field(None, max_length=60)         # "Open · closes 2:45pm", "Reopens 5:30pm", "Closed today"


class PlanStart(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)


class PlanIn(BaseModel):
    stops: int = Field(15, ge=1, le=25)
    start: PlanStart | None = None
    candidates: list[PlanCandidate] = Field(..., min_length=1, max_length=400)
    today: date | None = None
    now: str | None = Field(None, max_length=5)   # the rep's local time, "HH:MM"


class PhoneLead(BaseModel):
    id: str = Field(..., max_length=200)
    name: str = Field("", max_length=200)
    address: str | None = Field(None, max_length=300)
    city: str | None = Field(None, max_length=120)
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    has_phone: bool = False   # only wants its opening hours
    need_address: bool = False   # has no street address yet: find one
    phone: str | None = Field(None, max_length=60)   # helps the web search match the right business
    hint: str | None = Field(None, max_length=300)   # what else is known (type of business, note), same reason


class PhoneLookupIn(BaseModel):
    leads: list[PhoneLead] = Field(..., min_length=1, max_length=60)
    web: bool = True


@app.post("/v1/phones/lookup")
def phones_lookup(body: PhoneLookupIn, user: User = Depends(current_user)) -> dict:
    """Phone numbers for leads that have none: the map first, then (Sales Pro, AI on) a web search for the rest."""
    billing.require_pro(user.pro, "Phone lookup")
    limits.limit(f"phones:{user.id}", 20, 3600, "That's a lot of lookups for one hour. Try again later.")
    leads = [l.model_dump() for l in body.leads]
    found: dict[str, dict] = {}
    has_phone = {l.id for l in body.leads if l.has_phone}
    box = phones_mod.bbox_for(leads)
    if box:
        try:
            q = phones_mod.phone_query(tuple(round(x, 3) for x in box))
            found.update(phones_mod.match_osm(leads, cached_or_stale(("phones", q), 24 * 3600, lambda: overpass(q))[0]))
        except HTTPException:
            pass   # the map servers are busy: the web step can still help
    def wants(l: dict) -> bool:   # still missing something it asked for
        f = found.get(l["id"], {})
        return (l["id"] not in has_phone and not f.get("phone")) or (l.get("need_address") and not f.get("address"))

    left = [l for l in leads if wants(l)]
    web_tried = 0
    if body.web and left and spots_mod.ai_available():
        web_tried = min(len(left), phones_mod.WEB_BATCH)
        for k, v in phones_mod.web_lookup(left).items():   # keep what the map found; the web fills the gaps
            found[k] = {**v, **{x: y for x, y in found.get(k, {}).items() if y}}
    # not_found: looked everywhere, no number. untried: the web step's batch was full; ask again for these.
    untried = [l["id"] for l in left[web_tried:]] if web_tried else []
    return {"found": found, "not_found": [l["id"] for l in leads if wants(l) and l["id"] not in untried],
            "untried": untried}


@app.post("/v1/route-plan")
def route_plan_day(body: PlanIn, user: User = Depends(current_user)) -> dict:
    """Plan my day: the most important stops, most important first, with a short reason each."""
    limits.limit(f"plan:{user.id}", 30, 3600, "That's a lot of plans for one hour. Try again in a bit.")
    cands = [c.model_dump() for c in body.candidates]
    now = None
    if body.now:
        try:
            now = datetime.strptime(body.now, "%H:%M")
        except ValueError:
            now = None
    return route_plan.plan(cands, body.stops, local_today(body.today), now, body.start.model_dump() if body.start else None,
                           use_ai=spots_mod.ai_available())


@app.post("/v1/pipeline-read-list")
def pipeline_read_list(body: SignPhoto, user: User = Depends(current_user)) -> dict:
    """Read a lead list (a vendor's table, a printout, a screenshot) from a photo. The photo isn't kept."""
    if not spots_mod.ai_available():
        raise HTTPException(503, "Reading lists from photos isn't turned on for this server. Import a CSV file instead.")
    limits.limit(f"list:{user.id}", 20, 3600, "That's a lot of lists for one hour. Try again later, or import a CSV file.")
    try:
        image = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That photo didn't come through. Try again.") from exc
    if len(image) > 5_000_000:
        raise HTTPException(422, "That photo is too big. Try again (the app shrinks it first).")
    rows = cards_mod.read_list(image, body.media_type)
    if not rows:
        raise HTTPException(422, "Couldn't read a list of businesses in that photo. Try a straighter, closer shot, or import a CSV file.")
    return {"rows": rows}


class NoteIn(BaseModel):
    text: str = Field(..., min_length=3, max_length=4000)
    business: str = Field("", max_length=200)
    today: date | None = None  # the rep's own date (time zones)
    known: dict[str, str] = Field(default_factory=dict)


@app.post("/v1/notes/tidy")
def notes_tidy(body: NoteIn, user: User = Depends(current_user)) -> dict:
    """Turn what the rep said after a visit or call into a clean note, who to ask for, and the follow-up date."""
    if not spots_mod.ai_available():
        raise HTTPException(503, "Writing notes isn't turned on for this server. Fill in the boxes instead.")
    limits.limit(f"note:{user.id}", 120, 3600, "That's a lot of notes for one hour. Fill in the boxes, or try again later.")
    today = body.today if body.today and abs((body.today - date.today()).days) <= 1 else date.today()
    known = {k: str(v)[:120] for k, v in body.known.items()}
    out = notes_mod.tidy(body.text.strip(), body.business.strip(), today, known)
    if not out:
        raise HTTPException(422, "Couldn't make a note from that. Try saying it again, or fill in the boxes.")
    return out


@app.post("/v1/pipeline-read-card")
def pipeline_read_card(body: SignPhoto, user: User = Depends(current_user)) -> dict:
    """Read a business card the rep was handed at the door. The photo isn't kept."""
    if not spots_mod.ai_available():
        raise HTTPException(503, "Reading cards isn't turned on for this server. Type the details instead.")
    limits.limit(f"card:{user.id}", 40, 3600, "That's a lot of cards for one hour. Type the details, or try again later.")
    try:
        image = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That photo didn't come through. Try again.") from exc
    if len(image) > 5_000_000:
        raise HTTPException(422, "That photo is too big. Try again (the app shrinks it first).")
    out = cards_mod.read_card(image, body.media_type)
    if not out:
        raise HTTPException(422, "Couldn't read a business card in that photo. Try a closer, flatter shot, or type the details.")
    return out


# --------------------------------------------------------------------------- #
# Miles: business miles and expenses
# --------------------------------------------------------------------------- #
class MilesTrip(BaseModel):
    trip_date: date | None = None
    miles: float = Field(..., gt=0, le=2000)
    purpose: str = Field("", max_length=200)
    from_label: str | None = Field(None, max_length=120)
    to_label: str | None = Field(None, max_length=120)
    source: Literal["manual", "route"] = "manual"
    source_ref: str | None = Field(None, max_length=80)


class MilesExpense(BaseModel):
    spent_on: date | None = None
    amount: float = Field(..., gt=0, le=100_000)
    category: str = "other"
    vendor: str | None = Field(None, max_length=120)
    note: str | None = Field(None, max_length=300)


class MilesSettings(BaseModel):
    rate_per_mile: float = Field(..., gt=0, le=5)


MILES_TABLES = {"trips": ("miles_trips", miles_mod.clean_trip, MilesTrip), "expenses": ("miles_expenses", miles_mod.clean_expense, MilesExpense)}


def _miles_limit(settings: Settings, user: User) -> None:
    since = date.today().replace(day=1)
    if not user.pro and miles_mod.count_since(settings, user, since) + tolls_mod.count_since(settings, user, since) >= miles_mod.FREE_ENTRIES_PER_MONTH:
        raise HTTPException(402, f"Free accounts can log {miles_mod.FREE_ENTRIES_PER_MONTH} trips, expenses and tolls a month. "
                                 f"Upgrade to {billing.PLAN_NAME} for unlimited.")


class TollIn(BaseModel):
    kind: Literal["toll", "parking", "violation", "ticket"] = "toll"
    occurred_on: date | None = None
    agency: str | None = Field(None, max_length=120)
    plate: str | None = Field(None, max_length=20)
    notice_no: str | None = Field(None, max_length=60)
    amount: float = Field(..., gt=0, le=100_000)
    penalty: float = Field(0, ge=0, le=100_000)
    due_on: date | None = None
    status: Literal["unpaid", "paid", "disputed", "dismissed"] = "unpaid"
    paid_on: date | None = None
    business: bool = True
    note: str | None = Field(None, max_length=300)


# Tolls are declared before the /v1/miles/{kind} routes so "tolls" isn't taken for a kind.
@app.get("/v1/miles/tolls")
def miles_tolls(today: date | None = None, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rows = tolls_mod.list_tolls(settings, user)
    return {"tolls": rows, "overview": tolls_mod.overview(rows, local_today(today)), "kinds": tolls_mod.KINDS}


@app.post("/v1/miles/tolls")
def miles_add_toll(body: TollIn, today: date | None = None, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    _miles_limit(settings, user)
    return tolls_mod.create_toll(settings, user, tolls_mod.clean_toll(body.model_dump(mode="json"), local_today(today)))


@app.put("/v1/miles/tolls/{toll_id}")
def miles_edit_toll(toll_id: int, body: TollIn, today: date | None = None, user: User = Depends(current_user),
                    settings: Settings = Depends(get_settings)) -> dict:
    return tolls_mod.update_toll(settings, user, toll_id, tolls_mod.clean_toll(body.model_dump(mode="json"), local_today(today)))


@app.delete("/v1/miles/tolls/{toll_id}")
def miles_delete_toll(toll_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    tolls_mod.delete_toll(settings, user, toll_id)
    return {"ok": True}


@app.post("/v1/miles-read-toll")
def miles_read_toll(body: SignPhoto, user: User = Depends(current_user)) -> dict:
    """Read a toll bill, violation notice, parking receipt or ticket from a photo. The photo isn't kept."""
    billing.require_pro(user.pro, "Reading notices")
    if not spots_mod.ai_available():
        raise HTTPException(503, "Reading notices isn't turned on for this server. Type the details instead.")
    limits.limit(f"receipt:{user.id}", 60, 3600, "That's a lot of photos for one hour. Type the details, or try again later.")
    try:
        image = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That photo didn't come through. Try again.") from exc
    if len(image) > 5_000_000:
        raise HTTPException(422, "That photo is too big. Try again (the app shrinks it first).")
    out = tolls_mod.read_notice(image, body.media_type)
    if not out:
        raise HTTPException(422, "Couldn't read a toll notice or ticket in that photo. Try a closer, flatter shot, or type the details.")
    return out


@app.get("/v1/miles/{kind}")
def miles_list(kind: Literal["trips", "expenses"], year: int | None = Query(None, ge=2000, le=2100),
               user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {kind: miles_mod.list_rows(settings, user, MILES_TABLES[kind][0], year)}


@app.post("/v1/miles/trips")
def miles_add_trip(body: MilesTrip, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    _miles_limit(settings, user)
    return miles_mod.create_row(settings, user, "miles_trips", miles_mod.clean_trip(body.model_dump()))


@app.post("/v1/miles/expenses")
def miles_add_expense(body: MilesExpense, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    _miles_limit(settings, user)
    return miles_mod.create_row(settings, user, "miles_expenses", miles_mod.clean_expense(body.model_dump()))


@app.put("/v1/miles/trips/{row_id}")
def miles_edit_trip(row_id: int, body: MilesTrip, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return miles_mod.update_row(settings, user, "miles_trips", row_id, miles_mod.clean_trip(body.model_dump()))


@app.put("/v1/miles/expenses/{row_id}")
def miles_edit_expense(row_id: int, body: MilesExpense, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return miles_mod.update_row(settings, user, "miles_expenses", row_id, miles_mod.clean_expense(body.model_dump()))


@app.delete("/v1/miles/{kind}/{row_id}")
def miles_delete(kind: Literal["trips", "expenses"], row_id: int, user: User = Depends(current_user),
                 settings: Settings = Depends(get_settings)) -> dict:
    miles_mod.delete_row(settings, user, MILES_TABLES[kind][0], row_id)
    return {"deleted": row_id}


@app.get("/v1/miles-summary")
def miles_summary(year: int | None = Query(None, ge=2000, le=2100), today: date | None = None,
                  user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    day = local_today(today)
    y = year or day.year
    try:
        tolls = tolls_mod.list_tolls(settings, user)
    except Exception:  # noqa: BLE001 — tolls not set up yet (migrations/037) or unreachable: the summary still works
        tolls = []
    return miles_mod.summary(miles_mod.list_rows(settings, user, "miles_trips", y), miles_mod.list_rows(settings, user, "miles_expenses", y),
                             y, miles_mod.get_rate(settings, user), day, tolls)


@app.get("/v1/miles-settings")
def miles_settings_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"rate_per_mile": miles_mod.get_rate(settings, user), "categories": miles_mod.CATEGORIES}


@app.put("/v1/miles-settings")
def miles_settings_put(body: MilesSettings, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"rate_per_mile": miles_mod.set_rate(settings, user, body.rate_per_mile)}


@app.get("/v1/miles-route-suggestions")
def miles_route_suggestions(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    """Days you checked off stops on a saved knock route, as trips to confirm (estimated miles)."""
    logged = {t["source_ref"] for t in miles_mod.list_rows(settings, user, "miles_trips") if t.get("source_ref")}
    return {"suggestions": miles_mod.route_suggestions(miles_mod.saved_routes_full(settings, user), logged)[:30]}


@app.post("/v1/miles-read-receipt")
def miles_read_receipt(body: SignPhoto, user: User = Depends(current_user)) -> dict:
    """Read the vendor, total, date and category off a receipt photo. The photo isn't kept."""
    billing.require_pro(user.pro, "Receipt reading")
    if not spots_mod.ai_available():
        raise HTTPException(503, "Reading receipts isn't turned on for this server. Type the amount instead.")
    limits.limit(f"receipt:{user.id}", 60, 3600, "That's a lot of receipts for one hour. Type the details, or try again later.")
    try:
        image = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
    except ValueError as exc:
        raise HTTPException(422, "That photo didn't come through. Try again.") from exc
    if len(image) > 5_000_000:
        raise HTTPException(422, "That photo is too big. Try again (the app shrinks it first).")
    out = miles_mod.read_receipt(image, body.media_type)
    if not out:
        raise HTTPException(422, "Couldn't read a receipt in that photo. Try a closer, flatter shot, or type the amount.")
    return out


# --------------------------------------------------------------------------- #
# Referrals: customers send friends; each friend lands in the rep's pipeline
# --------------------------------------------------------------------------- #
class ReferrerIn(BaseModel):
    customer_name: str = Field("", max_length=120)
    customer_contact: str | None = Field(None, max_length=120)
    reward: str | None = Field(None, max_length=120)
    note: str | None = Field(None, max_length=300)
    active: bool = True


class ReferralReward(BaseModel):
    reward_status: Literal["none", "owed", "paid"]


class ReferralProfile(BaseModel):
    display_name: str = Field("", max_length=80)
    company: str = Field("", max_length=80)
    blurb: str = Field("", max_length=300)


class ReferralSubmission(BaseModel):
    name: str = Field("", max_length=120)
    phone: str | None = Field(None, max_length=40)
    email: str | None = Field(None, max_length=160)
    address: str | None = Field(None, max_length=200)
    note: str | None = Field(None, max_length=500)
    consent: bool = False
    website: str | None = Field(None, max_length=200)   # left empty by people; bots fill it in


def _client_ip(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "?")


# --------------------------------------------------------------------------- #
# hsfinest.com: the instant demo and the sales chat (no sign-in)
# --------------------------------------------------------------------------- #
class DemoIn(BaseModel):
    trade: str = Field(trades.DEFAULT_TRADE, max_length=40)
    area: str = Field(..., min_length=2, max_length=120)


@app.post("/v1/public/demo")
def public_demo(body: DemoIn, request: Request) -> dict:
    """What FirstKnock finds for this trade in this city: 10 real businesses, an opener each, a short route."""
    ip = _client_ip(request)
    limits.limit(f"demo:{ip}", 8, 3600, "You've tried a lot of searches. Start your free trial to keep going.")
    limits.limit("demo:all", 400, 86400, "The demo is busy today. Start free to see your leads.")
    trade = body.trade if body.trade in trades.TRADES else trades.DEFAULT_TRADE
    area = " ".join(body.area.split())
    bbox = cached(("area", area.lower()), 7 * 86400, lambda: geocode_area(area))
    if bbox is None:
        raise HTTPException(422, f"Couldn't find “{area}”. Try a city and state, like “Palo Alto, CA”.")
    s, w, n, e = bbox
    if (n - s) * (e - w) > discover_core.MAX_BBOX_AREA:
        raise HTTPException(422, "That area is too big. Try a city or neighborhood.")
    query = discover_core.build_query(bbox, sales_demo.categories_for(trade), 200)
    elements, stale = cached_or_stale(("discover", query), 3600, lambda: discover_fetch(query))
    rows = discover_core.parse_listings(elements, trades.get(trade)["profile"])
    want = area.split(",")[0].strip().lower()
    rows = [r for r in rows if (r["city"].strip().lower() == want if r.get("city") else likely_city(r, want))]
    demo_log.info("Demo search: trade=%s area=%s found=%d", trade, area, len(rows))
    return {"area": area, "trade": trade, "trade_label": trades.get(trade)["label"], "count": len(rows),
            **sales_demo.shape(rows, trade), "stale_since": stale_label(stale)}


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=1500)


class SalesChatIn(BaseModel):
    messages: list[ChatTurn] = Field(..., min_length=1, max_length=24)
    context: str = Field("", max_length=300)  # what they tried in the demo, e.g. "Solar & energy in Palo Alto, CA: 143 found"


@app.post("/v1/public/sales-chat")
def public_sales_chat(body: SalesChatIn, request: Request) -> dict:
    """Answers a visitor's questions about the HS Finest sales apps and points them to the right plan."""
    if not spots_mod.ai_available():
        raise HTTPException(503, "Chat isn't available right now. Start free and look around, no card needed.")
    ip = _client_ip(request)
    limits.limit(f"chat:{ip}", 30, 3600, "That's a lot of questions for one hour. Start free and try it yourself.")
    limits.limit("chat:all", 2000, 86400, "Chat is busy today. Start free and look around, no card needed.")
    reply = sales_demo.chat([m.model_dump() for m in body.messages], body.context)
    demo_log.info("Sales chat: turn=%d answered=%s", sum(m.role == "user" for m in body.messages), bool(reply))
    if not reply:
        raise HTTPException(502, "Couldn't answer that just now. Try again, or start free and look around.")
    return {"reply": reply}


@app.get("/v1/referrers")
def referrers_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    referrers = ref_mod.list_referrers(settings, user)
    stages = {e["prospect_id"]: e.get("stage") for e in pipe.list_entries(settings, user)}
    referrals = ref_mod.progress(ref_mod.list_referrals(settings, user), stages)
    return {"referrers": referrers, "referrals": referrals, "profile": ref_mod.get_profile(settings, user.id),
            "free_active_links": ref_mod.FREE_ACTIVE_LINKS}


@app.post("/v1/referrers")
def referrers_create(body: ReferrerIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    if not user.pro and sum(1 for r in ref_mod.list_referrers(settings, user) if r.get("active")) >= ref_mod.FREE_ACTIVE_LINKS:
        raise HTTPException(402, f"Free accounts can have {ref_mod.FREE_ACTIVE_LINKS} referral links on at a time. Turn one off, "
                                 f"or upgrade to {billing.PLAN_NAME} for unlimited.")
    return ref_mod.create_referrer(settings, user, ref_mod.clean_referrer(body.model_dump()))


@app.put("/v1/referrers/{referrer_id}")
def referrers_update(referrer_id: int, body: ReferrerIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return ref_mod.update_referrer(settings, user, referrer_id, ref_mod.clean_referrer(body.model_dump()))


@app.put("/v1/referrals/{referral_id}/reward")
def referrals_reward(referral_id: int, body: ReferralReward, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return ref_mod.set_reward(settings, user, referral_id, body.reward_status)


@app.get("/v1/referral-profile")
def referral_profile_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return ref_mod.get_profile(settings, user.id)


@app.put("/v1/referral-profile")
def referral_profile_put(body: ReferralProfile, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return ref_mod.save_profile(settings, user, body.model_dump())


@app.get("/v1/public/referral/{code}")
def referral_public_page(code: str, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    """What a customer's friend sees: the customer's first name and the rep's name and company. No sign-in."""
    limits.limit(f"ref-view:{_client_ip(request)}", 120, 3600, "Too many requests. Try again later.")
    return ref_mod.public_page(settings, code)


@app.post("/v1/public/referral/{code}")
def referral_public_submit(code: str, body: ReferralSubmission, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    """A friend leaves their details: they become a referral and a lead in the rep's pipeline. No sign-in."""
    ip = _client_ip(request)
    limits.limit(f"ref-send:{ip}", 10, 3600, "You've sent a lot of these. Try again later.")
    limits.limit(f"ref-code:{code}", 50, 86400, "This referral link has had a lot of sign-ups today. Try again tomorrow.")
    return ref_mod.submit(settings, code, body.model_dump())


# --------------------------------------------------------------------------- #
# Booked: a booking link for "come back later"
# --------------------------------------------------------------------------- #
class BookingPageIn(BaseModel):
    display_name: str = Field("", max_length=80)
    company: str = Field("", max_length=80)
    title: str = Field("", max_length=80)
    location_kind: Literal["in_person", "phone"] = "in_person"
    location_note: str = Field("", max_length=200)
    duration_min: int = 30
    buffer_min: int = Field(0, ge=0, le=60)
    hours: dict[str, list[list[str]]] = Field(default_factory=dict)
    tz: str = Field("America/Los_Angeles", max_length=60)
    horizon_days: int = Field(14, ge=1, le=60)
    notice_hours: int = Field(2, ge=0, le=72)
    active: bool = True


class BookingIn(BaseModel):
    start: str = Field(..., max_length=40)
    name: str = Field("", max_length=120)
    email: str = Field("", max_length=160)
    phone: str | None = Field(None, max_length=40)
    address: str | None = Field(None, max_length=200)
    note: str | None = Field(None, max_length=500)
    website: str | None = Field(None, max_length=200)   # left empty by people; bots fill it in


class BookingCancel(BaseModel):
    token: str = Field(..., max_length=40)


@app.get("/v1/booking-page")
def booking_page_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    page = booked_mod.get_page(settings, user)
    return {"page": page, "defaults": {"hours": booked_mod.DEFAULT_HOURS, "duration_min": 30, "tz": "America/Los_Angeles"},
            "free_bookings_per_month": booked_mod.FREE_BOOKINGS_PER_MONTH}


@app.put("/v1/booking-page")
def booking_page_put(body: BookingPageIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return booked_mod.save_page(settings, user, booked_mod.clean_page(body.model_dump()))


@app.get("/v1/bookings")
def bookings_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    since = datetime.now(timezone.utc) - timedelta(days=14)
    return {"bookings": booked_mod.list_bookings(settings, user, since)}


@app.post("/v1/bookings/{booking_id}/cancel")
def bookings_cancel(booking_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return booked_mod.cancel_by_rep(settings, user, booking_id)


@app.get("/v1/public/booking/{code}")
def booking_public(code: str, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    """The booking page: who it's with and the open times. No sign-in."""
    limits.limit(f"book-view:{_client_ip(request)}", 240, 3600, "Too many requests. Try again later.")
    page = booked_mod.page_by_code(settings, code)
    now = datetime.now(timezone.utc)
    return {"rep": page.get("display_name") or "", "company": page.get("company") or "", "title": page.get("title") or "",
            "location_kind": page.get("location_kind"), "location_note": page.get("location_note") or "",
            "duration_min": page.get("duration_min"), "tz": page.get("tz"),
            "days": booked_mod.open_slots(page, booked_mod.taken(settings, page["user_id"], now), now)}


@app.post("/v1/public/booking/{code}")
def booking_public_book(code: str, body: BookingIn, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    ip = _client_ip(request)
    limits.limit(f"book-send:{ip}", 6, 3600, "You've made a lot of bookings. Try again later.")
    return booked_mod.book(settings, code, body.model_dump())


@app.post("/v1/public/booking-cancel")
def booking_public_cancel(body: BookingCancel, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    limits.limit(f"book-cancel:{_client_ip(request)}", 20, 3600, "Too many tries. Try again later.")
    return booked_mod.cancel_by_token(settings, body.token)


# --------------------------------------------------------------------------- #
# Closer: quote, sign on screen, record the deposit
# --------------------------------------------------------------------------- #
class QuoteLine(BaseModel):
    desc: str = Field("", max_length=200)
    qty: float = 1
    price: float = 0


class QuoteIn(BaseModel):
    title: str = Field("", max_length=120)
    customer_name: str = Field("", max_length=120)
    customer_email: str | None = Field(None, max_length=160)
    customer_phone: str | None = Field(None, max_length=40)
    address: str | None = Field(None, max_length=200)
    prospect_id: str | None = Field(None, max_length=200)
    items: list[QuoteLine] = Field(default_factory=list, max_length=40)
    discount: float = 0
    tax_rate: float = 0
    deposit_due: float = 0
    terms: str = Field("", max_length=4000)
    valid_until: date | None = None
    commission: float = 0


class CloserProfileIn(BaseModel):
    company: str = Field("", max_length=80)
    rep_name: str = Field("", max_length=80)
    phone: str = Field("", max_length=40)
    terms: str = Field("", max_length=4000)
    tax_rate: float = 0
    deposit_percent: float = 0


class DepositIn(BaseModel):
    amount: float = Field(0, ge=0, le=10_000_000)
    method: str = Field("cash", max_length=20)
    on: date | None = None
    note: str = Field("", max_length=300)


class SignIn(BaseModel):
    name: str = Field("", max_length=120)
    signature: str = Field(..., max_length=closer_mod.MAX_SIGNATURE_BYTES * 2)
    agree: bool = False


@app.get("/v1/closer-profile")
def closer_profile_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"profile": closer_mod.get_profile(settings, user.id), "free_quotes_per_month": closer_mod.FREE_QUOTES_PER_MONTH,
            "methods": closer_mod.METHODS}


@app.put("/v1/closer-profile")
def closer_profile_put(body: CloserProfileIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"profile": closer_mod.save_profile(settings, user, closer_mod.clean_profile(body.model_dump()))}


@app.get("/v1/quotes")
def quotes_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return {"quotes": closer_mod.list_quotes(settings, user)}


@app.post("/v1/quotes")
def quotes_create(body: QuoteIn, today: date | None = None, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    if not user.pro and closer_mod.count_month(settings, user, local_today(today)) >= closer_mod.FREE_QUOTES_PER_MONTH:
        raise HTTPException(402, f"Free accounts can write {closer_mod.FREE_QUOTES_PER_MONTH} quotes a month. "
                                 f"Upgrade to {billing.PLAN_NAME} for unlimited.")
    return closer_mod.create_quote(settings, user, closer_mod.clean_quote(body.model_dump(mode="json")))


@app.get("/v1/quotes/{quote_id}")
def quotes_get(quote_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return closer_mod.get_quote(settings, user, quote_id, with_signature=True)


@app.put("/v1/quotes/{quote_id}")
def quotes_update(quote_id: int, body: QuoteIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return closer_mod.update_quote(settings, user, quote_id, closer_mod.clean_quote(body.model_dump(mode="json")))


@app.post("/v1/quotes/{quote_id}/void")
def quotes_void(quote_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return closer_mod.set_status(settings, user, quote_id, "void")


@app.post("/v1/quotes/{quote_id}/reopen")
def quotes_reopen(quote_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return closer_mod.set_status(settings, user, quote_id, "open")


@app.delete("/v1/quotes/{quote_id}")
def quotes_delete(quote_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    closer_mod.delete_quote(settings, user, quote_id)
    return {"ok": True}


@app.post("/v1/quotes/{quote_id}/deposit")
def quotes_deposit(quote_id: int, body: DepositIn, today: date | None = None, user: User = Depends(current_user),
                   settings: Settings = Depends(get_settings)) -> dict:
    return closer_mod.record_deposit(settings, user, quote_id, round(body.amount, 2), body.method, body.on or local_today(today), body.note)


@app.get("/v1/public/quote/{code}")
def quote_public(code: str, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    """The signing page: the quote as the customer sees it. No sign-in."""
    limits.limit(f"quote-view:{_client_ip(request)}", 240, 3600, "Too many requests. Try again later.")
    q = closer_mod.by_code(settings, code)
    return closer_mod.public_view(q, closer_mod.get_profile(settings, q["owner_user_id"]))


@app.post("/v1/public/quote/{code}/sign")
def quote_public_sign(code: str, body: SignIn, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    ip = _client_ip(request)
    limits.limit(f"quote-sign:{ip}", 10, 3600, "Too many tries. Try again later.")
    if not body.agree:
        raise HTTPException(422, "Tick the box to agree to the quote and its terms.")
    q, owner = closer_mod.sign(settings, code, body.name, body.signature, ip, after=lambda signed, owner: _after_signing(settings, signed, owner))
    return closer_mod.public_view(q, closer_mod.get_profile(settings, owner.id))


def _after_signing(settings: Settings, q: dict, owner: User) -> str | None:
    """Runs inside Closer's sign, before its emails: log the Payday sale, start the job, and hand back the job's
    customer status link for the customer's signed-quote email."""
    owner = User(id=owner.id, email=owner.email, pro=booked_mod.owner_is_pro(settings, owner.id))
    sold_on = closer_mod.signed_day(q)
    sale_id = _log_closer_sale(settings, owner, q, sold_on)
    return _start_job(settings, owner, q, sold_on, sale_id)


def _log_closer_sale(settings: Settings, owner: User, q: dict, sold_on: date) -> int | None:
    """Log a signed quote in Payday, with the rep's default payout rule; returns the sale id. Never undoes the
    signature: a free account at its monthly limit, or Payday not being set up, just skips it (None)."""
    try:
        if not owner.pro and payday.count_logged_since(settings, owner, sold_on.replace(day=1)) >= billing.PAYDAY_FREE_SALES:
            return None
        sale = payday.clean_sale(closer_mod.sale_for(q, sold_on))
        default = next((r for r in payday.list_rules(settings, owner) if r.get("is_default")), None)
        if default and (sale["commission"] or not prules.splits_commission(default)):
            sale["rule_id"] = default["id"]
        planned = _apply_rule(settings, owner, sale)
        created = payday.create_sale(settings, owner, sale, q.get("prospect_id"))
        if planned:
            payday.add_payouts(settings, owner, created["id"], planned)
        closer_mod.link_sale(settings, q["id"], created["id"])
        return created["id"]
    except Exception as exc:  # noqa: BLE001
        log.warning("Closer: Payday sale not logged: %s", getattr(exc, "detail", exc))
        return None


def _start_job(settings: Settings, owner: User, q: dict, sold_on: date, sale_id: int | None) -> str | None:
    """A signed quote becomes a job on Payday's Jobs tab (even when the Payday sale was skipped); returns the
    customer's status link. Skipped (None, never an error) before migration 038 or when a free account already
    has its open jobs."""
    try:
        today = local_today(None)
        if not owner.pro and care.open_count(care.list_jobs(settings, owner), payday.list_sales(settings, owner), today) >= care.FREE_OPEN_JOBS:
            return None
        prefs = care.get_prefs(settings, owner.id)
        job = care.create_job(settings, owner, care.job_from_quote(q, sold_on, sale_id, prefs))
        return f"{care.PAYDAY_URL}/s/?c={job['status_code']}"
    except Exception as exc:  # noqa: BLE001
        log.warning("Closer: job not started: %s", getattr(exc, "detail", exc))
        return None


@app.get("/v1/near")
def near_me(lat: float = Query(..., ge=32, le=42.1), lon: float = Query(..., ge=-124.5, le=-114),
            radius_mi: float = Query(8, ge=1, le=25), user: User = Depends(current_user)) -> dict:
    """The cities around the rep (California only, like every territory), nearest first."""
    def places(la, lo, r):
        q = near_mod.places_query(la, lo, r)
        try:
            return near_mod.parse_places(cached(("places", round(la, 2), round(lo, 2), r), 7 * 86400, lambda: overpass(q)))
        except HTTPException:
            return []
    # The closest 6: enough for a day of knocking, and each lead source loads in seconds instead of half a minute.
    cities = near_mod.nearby_cities(lat, lon, radius_mi, trigger_leads.CITY_BBOXES, places, limit=6)
    if not cities:
        raise HTTPException(404, "Couldn't find any cities near you. Pick a territory instead.")
    return {"cities": cities, "label": "Near me"}


@app.get("/v1/discover")
def discover(metro: str = "", area: str = "", categories: str = Query(..., description="Comma-separated"),
             profile: str = "", trade: str = trades.DEFAULT_TRADE, cap: int = Query(200, ge=10, le=500),
             lat: float | None = Query(None, ge=-90, le=90), lon: float | None = Query(None, ge=-180, le=180),
             radius_mi: float = Query(1, ge=0.25, le=10), user: User = Depends(current_user)) -> dict:
    cats = [c.strip() for c in categories.split(",") if c.strip() in discover_core.CATEGORIES]
    if not cats:
        raise HTTPException(422, "Pick at least one category.")
    profile = profile or trades.get(trade)["profile"]
    if profile not in PRODUCT_PROFILES:
        raise HTTPException(422, "Unknown sales profile.")
    near = lat is not None and lon is not None
    if near:  # around the rep: nearest first
        lat, lon = round(lat, 3), round(lon, 3)  # ~100 m: nearby searches share the map cache
        bbox = near_mod.bbox_around(lat, lon, radius_mi)
        label = f"{radius_mi:g} mile{'' if radius_mi == 1 else 's'} of you"
    elif area.strip():
        bbox = cached(("area", area.strip().lower()), 7 * 86400, lambda: geocode_area(area.strip()))
        if bbox is None:
            raise HTTPException(422, f"Couldn't find “{area}”. Try a more specific name.")
        s, w, n, e = bbox
        if (n - s) * (e - w) > discover_core.MAX_BBOX_AREA:
            raise HTTPException(422, "That area is too big — try a city or neighborhood.")
        label = area.strip()
    elif metro in discover_core.METROS:
        bbox, label = discover_core.METROS[metro], metro
    else:
        raise HTTPException(422, "Pick a metro or type an area.")
    query = discover_core.build_query(bbox, cats, cap)
    elements, stale = cached_or_stale(("discover", query), 3600, lambda: discover_fetch(query))
    rows = discover_core.parse_listings(elements, profile)
    if not near and area.strip():
        # A city's map rectangle reaches into its neighbors (Palo Alto's covers downtown Mountain View): when a
        # business says which city it's in, keep it only if that's the one searched.
        want = area.split(",")[0].strip().lower()
        rows = [r for r in rows if (r["city"].strip().lower() == want if r.get("city") else likely_city(r, want))]
    if near:
        for r in rows:
            if r.get("lat") is not None and r.get("lon") is not None:
                r["miles"] = round(near_mod.miles(lat, lon, float(r["lat"]), float(r["lon"])), 2)
        rows.sort(key=lambda r: r.get("miles", 99))
    t = trades.get(trade)
    for r in rows:
        bucket = trades.bucket_of_text(f"{r.get('category', '')} {r.get('name', '')}")
        r["pitch"] = t["pitch"].get(bucket, t["pitch"].get("other", ""))
        r["opener"] = trades.opener(trade, bucket, established=True)
    shown, limited = billing.limit_rows(rows, user.pro)
    return {"area": label, "count": len(rows), "prospects": shown, "limited": limited, "stale_since": stale_label(stale)}


class PipelineEntry(BaseModel):
    name: str = Field("", max_length=200)
    category: str = Field("", max_length=120)
    stage: str = "New lead"
    note: str = Field("", max_length=4000)
    next_follow_up: date | None = None
    outcome: str = Field("", max_length=200)
    # Sent only when the rep logs a call or visit, so other edits never reset them.
    last_contacted: date | None = None
    call_attempts: int | None = Field(None, ge=0, le=999)
    # A door visit (Not home, Talked to owner, Come back, Not interested): also recorded as a knock.
    visit: str | None = Field(None, max_length=40)
    visit_id: str | None = Field(None, max_length=80)  # from the phone, so a retried visit counts once
    visit_date: date | None = None  # the rep's local date
    visit_source: Literal["pipeline", "route"] = "pipeline"
    # Where the lead is, for the knock route; sent when known. won_at is set when a lead moves to Won.
    address: str | None = Field(None, max_length=300)
    phone: str | None = Field(None, max_length=60)
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    won_at: date | None = None
    email: str | None = Field(None, max_length=200)


OPTIONAL_PIPELINE_FIELDS = ("last_contacted", "call_attempts", "address", "phone", "lat", "lon", "won_at", "email")


class PipelineMerge(BaseModel):
    keep: str = Field(..., min_length=1, max_length=200)
    drop: list[str] = Field(..., min_length=1, max_length=20)


def _is_new_lead(prospect_id: str) -> bool:
    """Trigger leads (permits, licenses, news, new on the map) are openings; Discover and imports may not be."""
    return prospect_id.startswith(("permit-", "abc-", "news-", "osm-"))


@app.get("/v1/pipeline")
def pipeline_list(trade: str = trades.DEFAULT_TRADE, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    rows = pipe.list_entries(settings, user)
    for r in rows:  # computed, not stored: follows the rep's current trade
        pid = str(r.get("prospect_id") or "")
        bucket = trades.bucket_of_text(f"{r.get('category') or ''} {r.get('name') or ''}")
        r["opener"] = trades.opener(trade, bucket, str(r.get("category") or ""), established=not _is_new_lead(pid))
    return {"count": len(rows), "entries": rows, "email_ok": pipe.email_ok()}


@app.post("/v1/pipeline-merge")
def pipeline_merge(body: PipelineMerge, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    """Merge duplicate cards for one business into `keep`: notes joined, blanks filled, door knocks moved, copies removed."""
    drop_ids = [d for d in dict.fromkeys(body.drop) if d != body.keep]
    if not drop_ids:
        raise HTTPException(422, "Pick at least one other card to merge in.")
    rows = {r.get("prospect_id"): r for r in pipe.list_entries(settings, user)}
    if body.keep not in rows or any(d not in rows for d in drop_ids):
        raise HTTPException(404, "One of those leads isn't in your pipeline anymore. Reload and try again.")
    merged = rows[body.keep]
    for d in drop_ids:
        merged = {**pipe.merge_entries(merged, rows[d]), "updated_at": merged.get("updated_at")}
    merged.pop("updated_at", None)
    saved = pipe.upsert_entry(settings, user, body.keep, merged)
    for d in drop_ids:
        visits.move_visits(settings, user, d, body.keep)
        pipe.delete_entry(settings, user, d)
    return {"entry": {**saved, "prospect_id": body.keep}, "removed": drop_ids}


# `:path` because Discover leads have OpenStreetMap ids with a slash ("node/123").
@app.put("/v1/pipeline/{prospect_id:path}")
def pipeline_put(prospect_id: str, entry: PipelineEntry, user: User = Depends(current_user),
                 settings: Settings = Depends(get_settings)) -> dict:
    if not prospect_id or len(prospect_id) > 200:
        raise HTTPException(422, "Bad prospect id.")
    if not user.pro and not pipe.has_entry(settings, user, prospect_id) \
            and pipe.count_entries(settings, user) >= billing.FREE_PIPELINE:
        if entry.visit:  # the door was still knocked: count it, even though the lead can't be saved
            visits.log_visit(settings, user, prospect_id, entry.visit, visit_day(entry.visit_date), entry.visit_source,
                             entry.visit_id)
        raise HTTPException(402, f"Free accounts can save {billing.FREE_PIPELINE} leads. Upgrade to HS Finest Sales Pro for unlimited.")
    data = entry.model_dump()
    data["next_follow_up"] = entry.next_follow_up.isoformat() if entry.next_follow_up else None
    for key in OPTIONAL_PIPELINE_FIELDS:
        if key not in entry.model_fields_set:
            data.pop(key)
        elif isinstance(data[key], date):
            data[key] = data[key].isoformat()
    for key in ("visit", "visit_id", "visit_date", "visit_source"):
        data.pop(key, None)
    saved = pipe.upsert_entry(settings, user, prospect_id, data)
    if entry.visit:
        visits.log_visit(settings, user, prospect_id, entry.visit, visit_day(entry.visit_date), entry.visit_source,
                         entry.visit_id)
    return saved


@app.get("/v1/stats")
def rep_stats(days: int = Query(28, ge=7, le=90), today: date | None = None, user: User = Depends(current_user),
              settings: Settings = Depends(get_settings)) -> dict:
    today = local_today(today)
    start = today - timedelta(days=days - 1)
    wins = [e for e in pipe.list_entries(settings, user) if e.get("stage") == "Won" and e.get("won_at")]
    return visits.stats(visits.list_visits(settings, [user.id], start), wins, today, days)


@app.delete("/v1/pipeline/{prospect_id:path}")
def pipeline_delete(prospect_id: str, user: User = Depends(current_user),
                    settings: Settings = Depends(get_settings)) -> dict:
    pipe.delete_entry(settings, user, prospect_id)
    return {"deleted": prospect_id}


class RouteStop(BaseModel):
    id: str = Field(..., min_length=1, max_length=200)
    name: str = Field("", max_length=200)
    address: str = Field("", max_length=300)
    lat: float
    lon: float


class RoutePoint(BaseModel):
    lat: float
    lon: float


class SavedRouteBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    stops: list[RouteStop] = Field(..., min_length=1)
    start: RoutePoint | None = None


class SavedRouteEdit(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=80)
    stops: list[RouteStop] | None = None
    start: RoutePoint | None = None
    clear_start: bool = False
    reset_visits: bool = False


class RouteVisit(BaseModel):
    stop_id: str = Field(..., min_length=1, max_length=200)
    outcome: str | None = Field(None, max_length=60)  # what happened at the door; null un-checks the stop


@app.get("/v1/routes")
def routes_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rows = sroutes.list_routes(settings, user)
    return {"count": len(rows), "routes": rows,
            "limit": None if user.pro else sroutes.FREE_SAVED_ROUTES}


@app.post("/v1/routes")
def routes_create(body: SavedRouteBody, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    if not user.pro and sroutes.count_routes(settings, user) >= sroutes.FREE_SAVED_ROUTES:
        raise HTTPException(402, f"Free accounts can save {sroutes.FREE_SAVED_ROUTES} routes. Delete one, or upgrade to "
                                 f"{billing.PLAN_NAME} for unlimited.")
    stops = sroutes.clean_stops([s.model_dump() for s in body.stops])
    return sroutes.create_route(settings, user, body.name.strip(), stops,
                                sroutes.clean_start(body.start.model_dump() if body.start else None))


@app.get("/v1/routes/{route_id}")
def routes_get(route_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return sroutes.get_route(settings, user, route_id)


@app.put("/v1/routes/{route_id}")
def routes_edit(route_id: int, body: SavedRouteEdit, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    fields: dict = {}
    if body.name is not None:
        fields["name"] = body.name.strip()
    if body.stops is not None:
        fields["stops"] = sroutes.clean_stops([s.model_dump() for s in body.stops])
        if not body.reset_visits:  # keep check-offs for stops still on the route
            ids = {s["id"] for s in fields["stops"]}
            fields["visits"] = {k: v for k, v in (sroutes.get_route(settings, user, route_id).get("visits") or {}).items()
                                if k in ids}
    if body.start is not None:
        fields["start"] = sroutes.clean_start(body.start.model_dump())
    elif body.clear_start:
        fields["start"] = None
    if body.reset_visits:
        fields["visits"] = {}
    if not fields:
        return sroutes.get_route(settings, user, route_id)
    return sroutes.update_route(settings, user, route_id, fields)


@app.post("/v1/routes/{route_id}/visit")
def routes_visit(route_id: int, body: RouteVisit, user: User = Depends(current_user),
                 settings: Settings = Depends(get_settings)) -> dict:
    route = sroutes.get_route(settings, user, route_id)
    ids = {s.get("id") for s in route.get("stops") or []}
    visits = sroutes.mark_visit(route.get("visits") or {}, ids, body.stop_id, body.outcome)
    return sroutes.update_route(settings, user, route_id, {"visits": visits})


@app.delete("/v1/routes/{route_id}")
def routes_delete(route_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    sroutes.delete_route(settings, user, route_id)
    return {"deleted": route_id}


class DigestSettings(BaseModel):
    active: bool = True
    trade: str = trades.DEFAULT_TRADE
    territory: str = Field(digest.DEFAULT_TERRITORY, max_length=500)
    sources: list[str] = Field(default_factory=lambda: list(digest.SOURCES))
    frequency: Literal["daily", "weekly"] = "weekly"
    include_calls: bool = True


@app.get("/v1/digest")
def digest_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    sub = digest.get_subscription(settings, user.id) or {
        "active": False, "territory": digest.DEFAULT_TERRITORY, "sources": list(digest.SOURCES), "last_sent_at": None}
    out = {k: sub.get(k) for k in digest.PUBLIC}
    out["frequency"] = out.get("frequency") or "weekly"
    out["include_calls"] = out.get("include_calls") is not False
    return {**out, "email": user.email, "sources_available": digest.SOURCES}


@app.put("/v1/digest")
def digest_put(body: DigestSettings, user: User = Depends(current_user),
               settings: Settings = Depends(get_settings)) -> dict:
    if body.active:
        billing.require_pro(user.pro, "The weekly email")
    _cities(body.territory)  # 422 for an unusable territory
    sources = [s for s in body.sources if s in digest.SOURCES]
    if body.active and not sources:
        raise HTTPException(422, "Pick at least one source.")
    sub = digest.save_subscription(settings, user.id, user.email, body.active, body.territory, sources,
                                   body.frequency, body.include_calls)
    out = {k: sub.get(k) for k in digest.PUBLIC}
    out["frequency"] = out.get("frequency") or "weekly"
    out["include_calls"] = out.get("include_calls") is not False
    return out


@app.post("/v1/digest/test")
def digest_test(body: DigestSettings, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    billing.require_pro(user.pro, "The weekly email")
    _throttle(f"digest-test:{user.id}", 120)
    sources = [s for s in body.sources if s in digest.SOURCES] or list(digest.SOURCES)
    return digest.send_test(settings, user.email, body.territory, sources, DIGEST_LOADERS, _cities, body.trade,
                            user.id, body.frequency, body.include_calls)


@app.post("/internal/digest/run")
def digest_run(x_digest_secret: str = Header(default=""), dry_run: bool = False,
               settings: Settings = Depends(get_settings)) -> dict:
    if not settings.digest_secret or not hmac.compare_digest(x_digest_secret, settings.digest_secret):
        raise HTTPException(403, "Forbidden.")
    cache.sweep(force=True)  # make room first: this is the biggest job the instance does
    report = digest.run_all(settings, DIGEST_LOADERS, _cities, dry_run=dry_run)
    try:
        report["payday_late"] = payday_alerts.run_all(settings, dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001 — the lead emails above already went out
        report["payday_late"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    try:
        report["jobs"] = care.run_all(settings, lambda u: payday.list_sales(settings, u), dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001
        report["jobs"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    try:
        report["booked"] = booked_mod.send_reminders(settings, dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001
        report["booked"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    try:
        report["tolls"] = tolls_mod.send_reminders(settings, dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001
        report["tolls"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    try:
        report["spots"] = spots_mod.run_alerts(settings, SPOT_LOADERS, local_today(None), dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001
        report["spots"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    try:
        report["sources"] = _source_health(settings, dry_run=dry_run)
    except Exception as exc:  # noqa: BLE001
        report["sources"] = {"failed": 1, "errors": [getattr(exc, "detail", type(exc).__name__)]}
    cache.sweep(force=True)
    report["cache"] = cache.stats()
    return report


# --------------------------------------------------------------------------- #
# Lead-source health: does each source still give leads? (daily, with the scheduler)
# --------------------------------------------------------------------------- #
HEALTH_BOX = trigger_leads.CITY_BBOXES["Palo Alto"]


def source_checks() -> list[health.Check]:
    """Each source, asked the way the app asks it, with the least it should give on a normal day."""
    since = date.today() - timedelta(days=60)
    return [
        health.Check("Palo Alto permits", lambda: len(permits.parse_palo_alto(palo_alto_csv(), days=90)), 10,
                     "data.paloalto.gov dashboard 7712: the newest slice and its date/money formats (permits.py)"),
        health.Check("San Jose permits", lambda: len(permits.parse_san_jose(san_jose_csv(), days=90)), 5,
                     "data.sanjoseca.gov building permit CSVs (permits.SAN_JOSE_CSVS)"),
        health.Check("San Francisco permits", lambda: len(permits.parse_san_francisco(san_francisco_rows(90), days=90)), 5,
                     "DataSF building permits API (permits.download_san_francisco)"),
        health.Check("Liquor licenses", lambda: len(trigger_leads.parse_abc(
            abc_csv(), ["San Jose", "San Francisco", "Oakland", "Palo Alto"], issued_days=60)), 5,
                     "California ABC daily license file (trigger_leads.download_abc_csv)"),
        health.Check("Local news", lambda: len(news(("San Jose", "San Francisco", "Palo Alto"), 30)), 1,
                     "Google News RSS (trigger_leads.fetch_news)"),
        health.Check("Map (Discover)", lambda: len(discover_fetch(discover_core.build_query(HEALTH_BOX, ["Restaurant & Café"], 300))), 50,
                     "Overpass map servers (discover_core.fetch_overpass)"),
        health.Check("New on the map", lambda: len(trigger_leads.parse_new_on_map(
            overpass(trigger_leads.osm_new_query(HEALTH_BOX, since), trigger_leads.NEW_ON_MAP_MIRRORS), hide_chains=False)), 1,
                     "Overpass map servers, new listings (trigger_leads.osm_new_query)"),
    ]


def _source_health(settings: Settings, dry_run: bool = False, checks: list[health.Check] | None = None) -> dict:
    to = settings.health_alert_email
    send = (lambda subject, text, body: digest.send_email(settings, to, subject, text, body)) if to else None
    return health.report(health.run(checks or source_checks()), send, dry_run=dry_run)


@app.get("/internal/health/sources")
def source_health(x_digest_secret: str = Header(default=""), alert: bool = False,
                  settings: Settings = Depends(get_settings)) -> dict:
    """Check every lead source now. Sends the alert email only with ?alert=1."""
    if not settings.digest_secret or not hmac.compare_digest(x_digest_secret, settings.digest_secret):
        raise HTTPException(403, "Forbidden.")
    return _source_health(settings, dry_run=not alert)


# --------------------------------------------------------------------------- #
# Payday: commission tracking
# --------------------------------------------------------------------------- #
class PaydaySale(BaseModel):
    sold_on: date | None = None
    customer: str = Field("", max_length=200)
    product: str = Field("", max_length=200)
    sale_amount: float = Field(0, ge=0, le=10_000_000)
    commission: float = Field(0, ge=0, le=10_000_000)
    status: str = "pending"
    expected_pay_date: date | None = None
    paid_on: date | None = None
    note: str = Field("", max_length=4000)
    prospect_id: str | None = Field(None, max_length=200)  # only used when creating, from a FirstKnock lead
    rule_id: int | None = None  # a payout rule: splits the commission into scheduled payments
    clawback_days: int | None = Field(None, ge=0, le=365)
    deal_ref: str = Field("", max_length=80)  # the company's deal or contract number, for paycheck audits
    installed_on: date | None = None  # the real install date: moves the install payment (and later ones) to match


class SaleInstalled(BaseModel):
    installed_on: date | None = None  # blank clears it (back to the rule's guess)


class PayoutPart(BaseModel):
    label: str = Field("", max_length=60)
    kind: Literal["percent", "flat", "share"] = "percent"
    amount: float = Field(..., gt=0, le=1_000_000)
    when: Literal["signing", "days_after", "next_payday"] = "signing"
    days: int = Field(0, ge=0, le=365)


class PayoutSchedule(BaseModel):
    every: Literal["weekly", "biweekly", "semimonthly", "monthly"]
    anchor: date  # one known payday


class PayoutRule(BaseModel):
    name: str = Field("My payout rule", max_length=80)
    parts: list[PayoutPart] = Field(..., min_length=1, max_length=6)
    schedule: PayoutSchedule | None = None
    clawback_days: int = Field(0, ge=0, le=365)
    is_default: bool = False


class RuleText(BaseModel):
    text: str = Field(..., min_length=3, max_length=1000)
    today: date | None = None


class PayoutUpdate(BaseModel):
    status: Literal["pending", "paid", "clawed_back", "cancelled"]
    paid_on: date | None = None


class PaydaySettings(BaseModel):
    monthly_goal: float = Field(0, ge=0, le=10_000_000)
    tax_rate: float = Field(25, ge=0, le=100)
    late_alerts: bool | None = None  # email when a payment is late (None: leave as is)


@app.get("/v1/payday/sales")
def payday_sales(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rows = payday.list_sales(settings, user)
    return {"count": len(rows), "sales": rows, "statuses": payday.STATUSES, "payouts": payday.list_payouts(settings, user)}


@app.post("/v1/payday/sales")
def payday_create(body: PaydaySale, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    if not user.pro and payday.count_logged_since(settings, user, date.today().replace(day=1)) >= billing.PAYDAY_FREE_SALES:
        raise HTTPException(402, f"Free accounts can log {billing.PAYDAY_FREE_SALES} sales a month. "
                                 f"Upgrade to {billing.PLAN_NAME} for unlimited.")
    sale = payday.clean_sale(body.model_dump())
    planned = _apply_rule(settings, user, sale)
    created = payday.create_sale(settings, user, sale, body.prospect_id)
    if planned:
        payday.add_payouts(settings, user, created["id"], planned)
        if sale["status"] != "pending":  # logged as already paid (or cancelled): its payments are too
            _cascade_status(settings, user, created["id"], sale["status"], sale.get("paid_on"))
    return created


def _apply_rule(settings: Settings, user: User, sale: dict, keep_labels: set[str] | None = None) -> list[dict]:
    """With a payout rule: the sale's commission becomes the sum of its scheduled payments (a rule that splits
    the commission splits the one entered), its expected pay
    date the first of them, and its clawback window the rule's (unless set on the sale). Returns the plan."""
    if not sale.get("rule_id"):
        return []
    rule = payday.get_rule(settings, user, sale["rule_id"])
    if prules.splits_commission(rule) and not sale.get("commission"):
        raise HTTPException(422, "Enter your commission for this sale. Your payout rule splits it into payments.")
    installed = date.fromisoformat(sale["installed_on"]) if sale.get("installed_on") else None
    planned = prules.plan(sale["sale_amount"], date.fromisoformat(sale["sold_on"]), rule, sale.get("commission") or 0, installed)
    sale["commission"] = round(sum(p["amount"] for p in planned), 2)
    pending = [p for p in planned if p["label"] not in (keep_labels or set())]
    if sale["status"] == "pending" and pending:
        sale["expected_pay_date"] = min(p["expected_on"] for p in pending)
    if not sale.get("clawback_days") and rule.get("clawback_days"):
        sale["clawback_days"] = rule["clawback_days"]
    return pending


@app.put("/v1/payday/sales/{sale_id}")
def payday_update(sale_id: int, body: PaydaySale, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    return _save_sale(settings, user, sale_id, payday.clean_sale(body.model_dump()))


@app.post("/v1/payday/sales/{sale_id}/installed")
def payday_installed(sale_id: int, body: SaleInstalled, user: User = Depends(current_user),
                     settings: Settings = Depends(get_settings)) -> dict:
    """The job was installed on this date: the install payment, and the ones after it, are re-dated from it."""
    saved = _sale_installed(settings, user, sale_id, body.installed_on)
    job = care.job_for_sale(settings, user, sale_id)  # keep the job on the Jobs tab in step
    on = body.installed_on.isoformat() if body.installed_on else None
    if job and job.get("installed_on") != on:
        try:
            care.update_job(settings, user, job["id"], {"installed_on": on})
            care.add_event(settings, user, job["id"], "installed", {"on": on, "from": "sales"})
        except Exception as exc:  # noqa: BLE001 — the sale saved; the job catches up next edit
            log.warning("Payday: job install date not synced: %s", getattr(exc, "detail", exc))
    return saved


def _sale_installed(settings: Settings, user: User, sale_id: int, installed_on: date | None) -> dict:
    row = payday.get_sale(settings, user, sale_id)
    if "installed_on" not in row:
        raise HTTPException(503, "Run migrations/030_payday_installed.sql in Supabase to record install dates.")
    sale = payday.clean_sale({**row, "installed_on": installed_on})
    return _save_sale(settings, user, sale_id, sale)


def _save_sale(settings: Settings, user: User, sale_id: int, sale: dict) -> dict:
    paid_labels = {p["label"] for p in payday.list_payouts(settings, user, sale_id) if p["status"] == "paid"} \
        if sale.get("rule_id") else set()
    planned = _apply_rule(settings, user, sale, paid_labels)
    saved = payday.update_sale(settings, user, sale_id, sale)
    if sale.get("rule_id"):  # re-plan what hasn't been paid yet (amount, date or rule may have changed)
        payday.delete_payouts(settings, user, sale_id, status="pending")
        if sale["status"] == "pending":
            payday.add_payouts(settings, user, sale_id, planned)
    if sale.get("rule_id") or sale["status"] != "pending":
        _cascade_status(settings, user, sale_id, sale["status"], sale.get("paid_on"))
    if sale["status"] in ("cancelled", "clawed_back"):  # cancelled on the Sales page: the job is too
        try:
            job = care.job_for_sale(settings, user, sale_id)
            if job and not job.get("cancelled_on"):
                care.update_job(settings, user, job["id"], {"cancelled_on": local_today(None).isoformat(),
                                                            "cancel_reason": job.get("cancel_reason") or "Other"})
                care.add_event(settings, user, job["id"], "cancelled", {"from": "sales", "status": sale["status"]})
        except Exception as exc:  # noqa: BLE001 — the sale saved; the job catches up next edit
            log.warning("Payday: job not cancelled: %s", getattr(exc, "detail", exc))
    return saved


def _cascade_status(settings: Settings, user: User, sale_id: int, status: str, paid_on: str | None) -> None:
    """Marking a whole sale paid, clawed back or cancelled carries through to its scheduled payments."""
    if status == "paid":
        payday.set_payouts(settings, user, sale_id, {"status": "paid", "paid_on": paid_on or date.today().isoformat()},
                           where_status="pending")
    elif status == "clawed_back":
        payday.set_payouts(settings, user, sale_id, {"status": "clawed_back"}, where_status="paid")
        payday.set_payouts(settings, user, sale_id, {"status": "cancelled"}, where_status="pending")
    elif status == "cancelled":
        payday.set_payouts(settings, user, sale_id, {"status": "cancelled"}, where_status="pending")


@app.put("/v1/payday/payouts/{payout_id}")
def payday_payout_update(payout_id: int, body: PayoutUpdate, user: User = Depends(current_user),
                         settings: Settings = Depends(get_settings)) -> dict:
    """Mark one scheduled payment paid (or back to pending, clawed back...). The sale follows: paid once
    every payment is, pending while any still is."""
    payout = payday.get_payout(settings, user, payout_id)
    paid_on = (body.paid_on or date.today()).isoformat() if body.status == "paid" else None
    payday.set_payouts(settings, user, payout["sale_id"], {"status": body.status, "paid_on": paid_on}, payout_id=payout_id)
    rest = payday.list_payouts(settings, user, payout["sale_id"])
    sale = payday.get_sale(settings, user, payout["sale_id"])
    live = [p for p in rest if p["status"] != "cancelled"]
    new_status = "paid" if live and all(p["status"] == "paid" for p in live) else \
        "pending" if any(p["status"] == "pending" for p in live) else sale["status"]
    pending_dates = sorted(p["expected_on"] for p in live if p["status"] == "pending" and p.get("expected_on"))
    fields = {"status": new_status, "expected_pay_date": pending_dates[0] if pending_dates else sale.get("expected_pay_date"),
              "paid_on": max((p["paid_on"] for p in live if p.get("paid_on")), default=None) if new_status == "paid" else sale.get("paid_on")}
    payday.update_sale(settings, user, payout["sale_id"], fields)
    return {"payouts": rest, "sale_status": new_status}


@app.get("/v1/payday/rules")
def payday_rules_list(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rules = payday.list_rules(settings, user)
    return {"rules": [{**r, "description": prules.describe(r)} for r in rules]}


@app.post("/v1/payday/rules")
def payday_rule_create(body: PayoutRule, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rule = prules.clean_rule(body.model_dump(mode="json"))
    if not payday.list_rules(settings, user):
        rule["is_default"] = True  # a rep's first rule is the one new sales use
    saved = payday.save_rule(settings, user, rule)
    return {**saved, "description": prules.describe(saved)}


@app.put("/v1/payday/rules/{rule_id}")
def payday_rule_update(rule_id: int, body: PayoutRule, user: User = Depends(current_user),
                       settings: Settings = Depends(get_settings)) -> dict:
    saved = payday.save_rule(settings, user, prules.clean_rule(body.model_dump(mode="json")), rule_id)
    return {**saved, "description": prules.describe(saved)}


@app.delete("/v1/payday/rules/{rule_id}")
def payday_rule_delete(rule_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    payday.delete_rule(settings, user, rule_id)
    return {"deleted": rule_id}


@app.post("/v1/payday/rules/parse")
def payday_rule_parse(body: RuleText, user: User = Depends(current_user)) -> dict:
    """Read a rule written in the rep's own words: built-in reader first (free, instant), Claude for unusual
    wording when the server has an Anthropic key. The result fills the builder for the rep to check."""
    today = local_today(body.today)
    rule = prules.parse_text(body.text, today)
    source = "reader"
    if not rule:
        limits.limit(f"rule-ai:{user.id}", 20, 3600, "That's a lot of rules to read in an hour. Use the builder, or try again later.")
        rule, source = prules.ai_parse(body.text, today), "ai"
    if not rule:
        raise HTTPException(422, "Couldn't read that as a payout rule. Try something like "
                                 "\"10% at signing, 10% 30 days later, paid every other Friday\" or use the builder.")
    return {"rule": rule, "description": prules.describe(rule), "source": source}


@app.get("/v1/payday/timeline")
def payday_timeline(today: date | None = None, user: User = Depends(current_user),
                    settings: Settings = Depends(get_settings)) -> dict:
    return prules.timeline(payday.list_sales(settings, user), payday.list_payouts(settings, user), local_today(today))


@app.get("/v1/payday/audit")
def payday_audit(start: date, end: date, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    if end < start or (end - start).days > 120:
        raise HTTPException(422, "Pick a period of up to four months.")
    return prules.audit(payday.list_sales(settings, user), payday.list_payouts(settings, user), start, end)


# --------------------------------------------------------------------------- #
# Payday Jobs (Aftercare): from signed to installed and safe
# --------------------------------------------------------------------------- #
class JobIn(BaseModel):
    customer_name: str = Field("", max_length=120)
    customer_phone: str | None = Field(None, max_length=40)
    customer_email: str | None = Field(None, max_length=160)
    address: str | None = Field(None, max_length=200)
    product: str = Field("", max_length=200)
    signed_on: date | None = None
    install_on: date | None = None
    note: str = Field("", max_length=4000)
    payday_sale_id: int | None = None  # "Track job" on a Payday sale: the rest is filled in from the sale


class JobEdit(BaseModel):
    model_config = {"extra": "forbid"}
    customer_name: str | None = Field(None, max_length=120)
    customer_phone: str | None = Field(None, max_length=40)
    customer_email: str | None = Field(None, max_length=160)
    address: str | None = Field(None, max_length=200)
    product: str | None = Field(None, max_length=200)
    install_on: date | None = None
    note: str | None = Field(None, max_length=4000)
    trade: str | None = Field(None, max_length=20)  # blank: the rep's default trade (needs migration 041)


class JobStep(BaseModel):
    key: str = Field(..., max_length=20)
    done: bool = True
    on: date | None = None  # the day it was done; today when left out


class JobInstalled(BaseModel):
    installed_on: date


class JobCancel(BaseModel):
    reason: str = Field(..., max_length=80)


class JobHold(BaseModel):
    on_hold: bool


class JobContact(BaseModel):
    note: str = Field("", max_length=1000)


class JobSettingsIn(BaseModel):
    cancel_business_days: int = Field(3, ge=0, le=30)
    unscheduled_days: int = Field(7, ge=1, le=90)
    hold_days: int = Field(14, ge=1, le=180)
    email_alerts: bool = True
    review_url: str = Field("", max_length=500)  # where reviews go: Google Business review link, Yelp...
    trade: str = Field("general", max_length=20)  # whose steps jobs follow (care.TRADES)


class JobReferral(BaseModel):
    reward: str = Field("", max_length=120)  # what the rep promises per friend who signs up, e.g. "a $50 gift card"


class JobMessage(BaseModel):
    kind: Literal["question", "reschedule"]
    text: str = Field(..., max_length=1000)
    reply_to: str = Field("", max_length=160)


def _job_view(settings: Settings, user: User, job: dict, today: date, sales: list[dict] | None = None) -> dict:
    sales = sales if sales is not None else payday.list_sales(settings, user)
    sale = next((s for s in sales if s["id"] == job.get("payday_sale_id")), None)
    return care.enrich(job, today, care.get_prefs(settings, user.id), sale)


@app.get("/v1/payday/jobs")
def jobs_list(today: date | None = None, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    t = local_today(today)
    prefs = care.get_prefs(settings, user.id)
    out = care.board(care.list_jobs(settings, user), payday.list_sales(settings, user), t, prefs)
    return {**out, "settings": prefs, "stages": care.STAGE_LABEL, "cancel_reasons": care.CANCEL_REASONS,
            "trades": [{"key": k, "label": t["label"], "steps": [label for _, label, _ in t["steps"]]} for k, t in care.TRADES.items()],
            "free_open_jobs": None if user.pro else care.FREE_OPEN_JOBS}


@app.post("/v1/payday/jobs")
def jobs_create(body: JobIn, today: date | None = None, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    t = local_today(today)
    sales = payday.list_sales(settings, user)
    if not user.pro and care.open_count(care.list_jobs(settings, user), sales, t) >= care.FREE_OPEN_JOBS:
        raise HTTPException(402, f"Free accounts can track {care.FREE_OPEN_JOBS} open jobs at a time. "
                                 f"Upgrade to {billing.PLAN_NAME} for unlimited.")
    prefs = care.get_prefs(settings, user.id)
    if body.payday_sale_id:
        sale = next((s for s in sales if s["id"] == body.payday_sale_id), None)
        if not sale:
            raise HTTPException(404, "Sale not found.")
        job = care.job_from_sale(sale, prefs)
    else:
        raw = body.model_dump(mode="json")
        job = care.clean_job({**raw, "signed_on": raw.get("signed_on") or t.isoformat()})
        job["cancel_window_ends"] = care._iso(care.cancel_window_end(date.fromisoformat(job["signed_on"]),  # noqa: SLF001
                                                                     int(prefs["cancel_business_days"])))
    return _job_view(settings, user, care.create_job(settings, user, job), t, sales)


@app.get("/v1/payday/jobs-settings")
def jobs_settings_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return care.get_prefs(settings, user.id)


@app.put("/v1/payday/jobs-settings")
def jobs_settings_put(body: JobSettingsIn, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return care.save_prefs(settings, user.id, care.clean_settings(body.model_dump()))


@app.get("/v1/payday/jobs/{job_id}")
def jobs_get(job_id: int, today: date | None = None, user: User = Depends(current_user),
             settings: Settings = Depends(get_settings)) -> dict:
    job = care.get_job(settings, user, job_id)
    return {**_job_view(settings, user, job, local_today(today)), "events": care.list_events(settings, user, job_id),
            "referral": _job_referral(settings, user, job), "review": _job_review(settings, user, job)}


def _job_review(settings: Settings, user: User, job: dict) -> dict | None:
    """The review ask: the rep's review link and a message, or url None when no link is set. None before 040."""
    if "review_asked_at" not in job:
        return None
    url = care.get_prefs(settings, user.id).get("review_url") or None
    return {"url": url, "message": care.review_message(job, url) if url else None, "asked_at": job.get("review_asked_at")}


@app.post("/v1/payday/jobs/{job_id}/step")
def jobs_step(job_id: int, body: JobStep, today: date | None = None, user: User = Depends(current_user),
              settings: Settings = Depends(get_settings)) -> dict:
    """Tick (or untick) one of the trade's steps other than the install, e.g. permit approved or system activated."""
    t = local_today(today)
    job = care.get_job(settings, user, job_id)
    if "steps" not in job:
        raise HTTPException(503, "Run migrations/041_aftercare_trade_steps.sql in Supabase to track steps.")
    if job.get("cancelled_on"):
        raise HTTPException(409, "This job was cancelled. Reopen it first.")
    step = care.clean_step(care.trade_of(job, care.get_prefs(settings, user.id)), body.key)
    if body.on and body.on > t:
        raise HTTPException(422, "Pick today or a day before.")
    steps = {**(job.get("steps") or {})}
    if body.done:
        steps[step["key"]] = (body.on or t).isoformat()
    else:
        steps.pop(step["key"], None)
    job = care.update_job(settings, user, job_id, {"steps": steps})
    care.add_event(settings, user, job_id, "step", {**step, "done": body.done, "on": steps.get(step["key"])})
    return _job_view(settings, user, job, t)


@app.post("/v1/payday/jobs/{job_id}/review-asked")
def jobs_review_asked(job_id: int, today: date | None = None, user: User = Depends(current_user),
                      settings: Settings = Depends(get_settings)) -> dict:
    """The rep sent the review ask (Text it / Email it / Copy): note it so the job stops asking."""
    job = care.get_job(settings, user, job_id)
    if "review_asked_at" not in job:
        raise HTTPException(503, "Run migrations/040_aftercare_reviews.sql in Supabase to ask for reviews from Jobs.")
    if job.get("cancelled_on") or not job.get("installed_on"):
        raise HTTPException(409, "Ask for a review once the job is installed.")
    if not job.get("review_asked_at"):
        job = care.update_job(settings, user, job_id, {"review_asked_at": care.now_iso()})
        care.add_event(settings, user, job_id, "review_asked")
    return {**_job_view(settings, user, job, local_today(today)), "review": _job_review(settings, user, job)}


def _job_referral(settings: Settings, user: User, job: dict) -> dict | None:
    """The referral link this job made, its message, and how many friends signed up through it."""
    if not job.get("referrer_id"):
        return None
    try:
        ref = next((r for r in ref_mod.list_referrers(settings, user) if r["id"] == job["referrer_id"]), None)
        if not ref:
            return None
        friends = sum(1 for f in ref_mod.list_referrals(settings, user) if f.get("referrer_id") == ref["id"])
    except HTTPException:
        return None
    link = care.referral_link(ref["code"])
    return {"link": link, "message": care.referral_message(job, link, ref.get("reward")), "reward": ref.get("reward"),
            "active": ref.get("active"), "friends": friends, "asked_at": job.get("referral_asked_at")}


@app.post("/v1/payday/jobs/{job_id}/referral")
def jobs_referral(job_id: int, body: JobReferral, today: date | None = None, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    """Ask a happy customer for referrals: make (or reuse) their Referrals link and hand back a message to send.
    Friends who use it land in the rep's FirstKnock pipeline, as with any referral link."""
    job = care.get_job(settings, user, job_id)
    if "referrer_id" not in job:
        raise HTTPException(503, "Run migrations/039_aftercare_referrals.sql in Supabase to ask for referrals from Jobs.")
    if job.get("cancelled_on") or not job.get("installed_on"):
        raise HTTPException(409, "Ask for referrals once the job is installed.")
    existing = _job_referral(settings, user, job)
    if not existing or not existing["active"]:
        if not user.pro and sum(1 for r in ref_mod.list_referrers(settings, user) if r.get("active")) >= ref_mod.FREE_ACTIVE_LINKS:
            raise HTTPException(402, f"Free accounts can have {ref_mod.FREE_ACTIVE_LINKS} referral links on at a time. Turn one off "
                                     f"in FirstKnock's Referrals, or upgrade to {billing.PLAN_NAME} for unlimited.")
        contact = job.get("customer_phone") or job.get("customer_email")
        ref = ref_mod.create_referrer(settings, user, ref_mod.clean_referrer(
            {"customer_name": job["customer_name"], "customer_contact": contact, "reward": body.reward,
             "note": f"From Payday Jobs: {job.get('product') or 'job'} installed {job['installed_on']}"}))
        job = care.update_job(settings, user, job_id, {"referrer_id": ref["id"], "referral_asked_at": care.now_iso()})
        care.add_event(settings, user, job_id, "referral_asked", {"reward": body.reward} if body.reward else {})
    elif not job.get("referral_asked_at"):
        job = care.update_job(settings, user, job_id, {"referral_asked_at": care.now_iso()})
    return {**_job_view(settings, user, job, local_today(today)), "referral": _job_referral(settings, user, job)}


@app.put("/v1/payday/jobs/{job_id}")
def jobs_update(job_id: int, body: JobEdit, today: date | None = None, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    before = care.get_job(settings, user, job_id)
    fields = care.clean_job(body.model_dump(mode="json", exclude_unset=True), partial=True)
    if "trade" in fields and "steps" not in before:
        raise HTTPException(503, "Run migrations/041_aftercare_trade_steps.sql in Supabase to pick a trade per job.")
    job = care.update_job(settings, user, job_id, fields) if fields else before
    if "install_on" in fields and fields["install_on"] != before.get("install_on"):
        care.add_event(settings, user, job_id, "scheduled", {"on": fields["install_on"], "was": before.get("install_on")})
    return _job_view(settings, user, job, local_today(today))


@app.post("/v1/payday/jobs/{job_id}/installed")
def jobs_installed(job_id: int, body: JobInstalled, today: date | None = None, user: User = Depends(current_user),
                   settings: Settings = Depends(get_settings)) -> dict:
    """Installed: the Payday sale's install payment (and the ones after it) are re-dated from this day."""
    t = local_today(today)
    if body.installed_on > t:
        raise HTTPException(422, "The install date can't be in the future. Set it as the scheduled date instead.")
    job = care.get_job(settings, user, job_id)
    if job.get("cancelled_on"):
        raise HTTPException(409, "This job is cancelled. Reopen it first.")
    job = care.update_job(settings, user, job_id, {"installed_on": body.installed_on.isoformat(), "on_hold": False})
    if job.get("payday_sale_id"):
        _sale_installed(settings, user, job["payday_sale_id"], body.installed_on)
    care.add_event(settings, user, job_id, "installed", {"on": body.installed_on.isoformat()})
    return _job_view(settings, user, job, t)


@app.post("/v1/payday/jobs/{job_id}/cancel")
def jobs_cancel(job_id: int, body: JobCancel, today: date | None = None, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    """Cancelled: the Payday sale is cancelled, or clawed back if any of it was already paid."""
    t = local_today(today)
    job = care.get_job(settings, user, job_id)
    reason = body.reason.strip() or "Other"
    job = care.update_job(settings, user, job_id, {"cancelled_on": t.isoformat(), "cancel_reason": reason})
    care.add_event(settings, user, job_id, "cancelled", {"reason": reason})
    if job.get("payday_sale_id"):
        try:
            sale = payday.get_sale(settings, user, job["payday_sale_id"])
            status = care.cancel_status(sale, payday.list_payouts(settings, user, sale["id"]))
            if sale["status"] != status:
                _save_sale(settings, user, sale["id"], payday.clean_sale({**sale, "status": status}))
        except HTTPException as exc:
            if exc.status_code != 404:  # a deleted sale: nothing to cancel
                raise
    return _job_view(settings, user, job, t)


@app.post("/v1/payday/jobs/{job_id}/reopen")
def jobs_reopen(job_id: int, today: date | None = None, user: User = Depends(current_user),
                settings: Settings = Depends(get_settings)) -> dict:
    """Undo a cancel. The Payday sale goes back to waiting on pay if it was cancelled (clawbacks stay: the money left)."""
    job = care.update_job(settings, user, job_id, {"cancelled_on": None, "cancel_reason": None})
    care.add_event(settings, user, job_id, "reopened")
    if job.get("payday_sale_id"):
        try:
            sale = payday.get_sale(settings, user, job["payday_sale_id"])
            if sale["status"] == "cancelled":
                _save_sale(settings, user, sale["id"], payday.clean_sale({**sale, "status": "pending"}))
        except HTTPException as exc:
            if exc.status_code != 404:
                raise
    return _job_view(settings, user, job, local_today(today))


@app.post("/v1/payday/jobs/{job_id}/hold")
def jobs_hold(job_id: int, body: JobHold, today: date | None = None, user: User = Depends(current_user),
              settings: Settings = Depends(get_settings)) -> dict:
    job = care.update_job(settings, user, job_id, {"on_hold": body.on_hold, "held_at": care.now_iso() if body.on_hold else None})
    care.add_event(settings, user, job_id, "hold" if body.on_hold else "resume")
    return _job_view(settings, user, job, local_today(today))


@app.post("/v1/payday/jobs/{job_id}/contact")
def jobs_contact(job_id: int, body: JobContact, today: date | None = None, user: User = Depends(current_user),
                 settings: Settings = Depends(get_settings)) -> dict:
    """The rep checked in with the customer (and answered anything they asked on the status page)."""
    job = care.update_job(settings, user, job_id, {"last_contact_at": care.now_iso()})
    care.add_event(settings, user, job_id, "contact", {"note": body.note.strip()} if body.note.strip() else {})
    return _job_view(settings, user, job, local_today(today))


@app.post("/v1/payday/jobs/{job_id}/link-sent")
def jobs_link_sent(job_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    care.get_job(settings, user, job_id)
    care.add_event(settings, user, job_id, "link_sent")
    return {"ok": True}


@app.delete("/v1/payday/jobs/{job_id}")
def jobs_delete(job_id: int, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    """Stop tracking the job. The Payday sale stays as it is."""
    care.delete_job(settings, user, job_id)
    return {"deleted": job_id}


@app.get("/v1/public/job/{code}")
def job_public(code: str, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    limits.limit(f"job-view:{_client_ip(request)}", 240, 3600, "Too many requests. Try again later.")
    job = care.by_code(settings, code)
    care.mark_seen(settings, code)
    prefs = care.get_prefs(settings, job["owner_user_id"]) if "steps" in job and not job.get("trade") else {}
    return care.public_view(job, closer_mod.get_profile(settings, job["owner_user_id"]), prefs)


@app.post("/v1/public/job/{code}/message")
def job_public_message(code: str, body: JobMessage, request: Request, settings: Settings = Depends(get_settings)) -> dict:
    """A question or reschedule request from the customer: saved on the job and emailed to the rep."""
    limits.limit(f"job-msg:{_client_ip(request)}", 5, 3600, "Too many messages. Call your rep instead.")
    limits.limit(f"job-msg-code:{code}", 10, 86400, "Too many messages today. Call your rep instead.")
    job = care.by_code(settings, code)
    if job.get("cancelled_on"):
        raise HTTPException(409, "This job was cancelled. Call your rep if that's a mistake.")
    msg = care.clean_message(body.model_dump())
    care.record_message(settings, job, msg)
    sent = False
    if job.get("owner_email"):
        subject, text, html_body = care.message_email(job, msg)
        try:
            digest.send_email(settings, job["owner_email"], subject, text, html_body)
            sent = True
        except Exception as exc:  # noqa: BLE001 — it's saved on the job either way
            log.warning("Job message email failed: %s", getattr(exc, "detail", exc))
    return {"ok": True, "emailed": sent}


@app.delete("/v1/payday/sales/{sale_id}")
def payday_delete(sale_id: int, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    payday.delete_sale(settings, user, sale_id)
    return {"deleted": sale_id}


@app.get("/v1/payday/summary")
def payday_summary(month: str = "", today: date | None = None, user: User = Depends(current_user),
                   settings: Settings = Depends(get_settings)) -> dict:
    return payday.summarize(payday.list_sales(settings, user), payday.get_settings_row(settings, user),
                            local_today(today), month or None, payday.list_payouts(settings, user))


@app.get("/v1/payday/settings")
def payday_settings_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return payday.get_settings_row(settings, user)


@app.put("/v1/payday/settings")
def payday_settings_put(body: PaydaySettings, user: User = Depends(current_user),
                        settings: Settings = Depends(get_settings)) -> dict:
    return payday.save_settings_row(settings, user, body.monthly_goal, body.tax_rate, body.late_alerts)


@app.get("/v1/payday/won")
def payday_won(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    rows = payday.won_not_logged(pipe.list_entries(settings, user), payday.list_sales(settings, user))
    return {"count": len(rows), "deals": rows}


# --------------------------------------------------------------------------- #
# Crew: teams for sales managers
# --------------------------------------------------------------------------- #
class CrewCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    display_name: str = Field("", max_length=60)


class CrewJoin(BaseModel):
    code: str = Field(..., min_length=4, max_length=20)
    display_name: str = Field("", max_length=60)


class CrewRename(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)


class CrewMemberEdit(BaseModel):
    display_name: str | None = Field(None, min_length=1, max_length=60)
    territory: str | None = Field(None, max_length=200)


class CrewContest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    metric: Literal["doors", "closes", "leads_worked", "leads_added", "commission"] = "closes"
    starts_on: date
    ends_on: date
    prize: str = Field("", max_length=200)


def _crew_member(settings: Settings, user: User) -> dict:
    me = crew.my_membership(settings, user)
    if not me:
        raise HTTPException(404, "You're not on a team yet.")
    return me


def _crew_manager(settings: Settings, user: User) -> dict:
    me = _crew_member(settings, user)
    if me["role"] != "manager":
        raise HTTPException(403, "Only the team's manager can do that.")
    return me


def _crew_view(settings: Settings, user: User) -> dict:
    me = crew.my_membership(settings, user)
    if not me:
        return {"team": None}
    team = crew.get_team(settings, me["team_id"]) or {}
    manager = me["role"] == "manager"
    members = crew.list_members(settings, me["team_id"])
    if not manager:  # reps see teammates' names and territories, not their emails
        members = [{k: v for k, v in m.items() if k != "email"} for m in members]
    plan = crew.team_plan(settings, me["team_id"])
    reps = crew.rep_count(members)
    paid = billing.team_plan_active(plan["plan_status"])
    return {
        "team": {"id": team.get("id"), "name": team.get("name"), **({"join_code": team.get("join_code")} if manager else {})},
        "me": {"user_id": user.id, "role": me["role"], "display_name": me["display_name"], "territory": me["territory"]},
        "members": members,
        "metrics": crew.METRICS,
        "plan": {"name": billing.TEAM_PLAN_NAME if paid else "Free", "paid": paid, "reps": reps,
                 "free_reps": billing.FREE_TEAM_REPS, "seat_price": 25,
                 **({"status": plan["plan_status"], "seats": plan["seats"], "renews_at": plan["plan_renews_at"],
                     "has_billing": bool(plan["stripe_customer_id"])} if manager else {})},
    }


def _crew_sync_seats(settings: Settings, team_id: str) -> None:
    """Keep a paid team's Stripe seat count equal to its reps. A Stripe hiccup doesn't undo the membership change."""
    plan = crew.team_plan(settings, team_id)
    if not billing.team_plan_active(plan["plan_status"]) or not plan["stripe_subscription_id"]:
        return
    try:
        billing.sync_team_seats(settings, plan["stripe_subscription_id"], crew.rep_count(crew.list_members(settings, team_id)))
    except HTTPException:
        pass


@app.get("/v1/crew")
def crew_get(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    return _crew_view(settings, user)


@app.post("/v1/crew")
def crew_create(body: CrewCreate, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    crew.create_team(settings, user, body.name.strip(), body.display_name.strip())
    return _crew_view(settings, user)


@app.put("/v1/crew")
def crew_rename(body: CrewRename, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    crew.update_team(settings, me["team_id"], {"name": body.name.strip()})
    return _crew_view(settings, user)


@app.delete("/v1/crew")
def crew_delete(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    if billing.team_plan_active(crew.team_plan(settings, me["team_id"])["plan_status"]):
        raise HTTPException(409, "Cancel the team plan in Manage billing before deleting the team.")
    crew.delete_team(settings, me["team_id"])
    return {"team": None}


@app.post("/v1/crew/join")
def crew_join(body: CrewJoin, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    # Join codes are 8 characters from 31; still, stop anyone trying codes one after another.
    limits.limit(f"crew-join:{user.id}", 10, 600, "Too many join attempts. Check the code with your manager and try again in a few minutes.")
    team = crew.team_by_code(settings, crew.clean_code(body.code))
    if not team:
        raise HTTPException(404, "That join code doesn't match a team. Check it with your manager.")
    members = crew.list_members(settings, team["id"])
    if len(members) >= crew.MAX_MEMBERS:
        raise HTTPException(409, "That team is full.")
    if crew.rep_count(members) >= billing.FREE_TEAM_REPS \
            and not billing.team_plan_active(crew.team_plan(settings, team["id"])["plan_status"]):
        raise HTTPException(402, f"This team is on the free plan (up to {billing.FREE_TEAM_REPS} reps). "
                                 f"Ask your manager to start the {billing.TEAM_PLAN_NAME} plan.")
    crew.add_member(settings, team["id"], user, body.display_name.strip(), "rep")
    _crew_sync_seats(settings, team["id"])
    return _crew_view(settings, user)


@app.post("/v1/crew/leave")
def crew_leave(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_member(settings, user)
    if me["role"] == "manager":
        raise HTTPException(409, "You manage this team. Delete the team instead of leaving it.")
    crew.remove_member(settings, me["team_id"], user.id)
    _crew_sync_seats(settings, me["team_id"])
    return {"team": None}


@app.post("/v1/crew/code")
def crew_new_code(user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    crew.update_team(settings, me["team_id"], {"join_code": crew.new_code()})
    return _crew_view(settings, user)


@app.put("/v1/crew/members/{member_id}")
def crew_member_edit(member_id: str, body: CrewMemberEdit, user: User = Depends(current_user),
                     settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_member(settings, user)
    fields = {k: v.strip() for k, v in body.model_dump(exclude_none=True).items()}
    if member_id != user.id:
        _crew_manager(settings, user)  # only managers edit others
    elif me["role"] != "manager":
        fields.pop("territory", None)  # reps set their own name; the manager assigns territories
    if fields:
        crew.update_member(settings, me["team_id"], member_id, fields)
    return _crew_view(settings, user)


@app.delete("/v1/crew/members/{member_id}")
def crew_member_remove(member_id: str, user: User = Depends(current_user),
                       settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    if member_id == user.id:
        raise HTTPException(409, "You manage this team. Delete the team instead of removing yourself.")
    crew.remove_member(settings, me["team_id"], member_id)
    _crew_sync_seats(settings, me["team_id"])
    return _crew_view(settings, user)


@app.get("/v1/crew/leaderboard")
def crew_leaderboard(period: str = "week", metric: str = "closes", today: date | None = None,
                     user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_member(settings, user)
    manager = me["role"] == "manager"
    if metric not in crew.METRICS or (metric in crew.MANAGER_ONLY_METRICS and not manager):
        metric = "closes"
    start, end = crew.period_range(period, local_today(today))
    members = crew.list_members(settings, me["team_id"])
    ids = [m["user_id"] for m in members]
    pipeline_rows, sales = crew.team_activity(settings, ids, start)
    stats = crew.score(ids, pipeline_rows, sales, start, end, visits.list_visits(settings, ids, start))
    return {"period": period, "start": start.isoformat(), "end": end.isoformat(), "metric": metric,
            "rows": crew.leaderboard(members, stats, metric, manager), "totals": crew.totals(stats, manager)}


@app.get("/v1/crew/jobs")
def crew_jobs(today: date | None = None, user: User = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    """Managers: the team's Payday Jobs (jobs at risk, cancel rate and days to install by rep, why jobs cancel)."""
    me = _crew_manager(settings, user)
    t = local_today(today)
    members = crew.list_members(settings, me["team_id"])
    ids = [m["user_id"] for m in members]
    jobs = care.team_jobs(settings, ids, t - timedelta(days=crew.JOB_WINDOW_DAYS))
    return crew.job_report(members, jobs, care.team_sales(settings, ids), care.team_prefs(settings, ids), t)


@app.get("/v1/crew/contests")
def crew_contests(today: date | None = None, user: User = Depends(current_user),
                  settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_member(settings, user)
    manager = me["role"] == "manager"
    contests = crew.list_contests(settings, me["team_id"])
    today = local_today(today)
    live = [c for c in contests if crew._d(c["ends_on"]) >= today - timedelta(days=30)]
    if live:
        members = crew.list_members(settings, me["team_id"])
        ids = [m["user_id"] for m in members]
        since = min(crew._d(c["starts_on"]) for c in live)
        pipeline_rows, sales = crew.team_activity(settings, ids, since)
        knocks = visits.list_visits(settings, ids, since)
        for c in live:
            start, end = crew._d(c["starts_on"]), min(crew._d(c["ends_on"]), today)
            stats = crew.score(ids, pipeline_rows, sales, start, end, knocks) if start <= today else crew.score(ids, [], [], start, start)
            rows = crew.leaderboard(members, stats, c["metric"], show_money=True)
            # Money contests: reps see the standings, not each other's dollar amounts.
            c["standings"] = [{"rank": r["rank"], "name": r["name"], "user_id": r["user_id"],
                               "value": r.get(c["metric"]) if (manager or c["metric"] not in crew.MANAGER_ONLY_METRICS
                                                              or r["user_id"] == user.id) else None}
                              for r in rows]
            c["status"] = "upcoming" if start > today else "ended" if crew._d(c["ends_on"]) < today else "live"
    return {"contests": contests}


@app.post("/v1/crew/contests")
def crew_contest_create(body: CrewContest, user: User = Depends(current_user),
                        settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    if body.ends_on < body.starts_on:
        raise HTTPException(422, "The contest has to end on or after the day it starts.")
    if (body.ends_on - body.starts_on).days > 92:
        raise HTTPException(422, "Keep contests to three months or less.")
    return crew.create_contest(settings, me["team_id"], {**body.model_dump(), "starts_on": body.starts_on.isoformat(),
                                                         "ends_on": body.ends_on.isoformat()})


@app.delete("/v1/crew/contests/{contest_id}")
def crew_contest_delete(contest_id: int, user: User = Depends(current_user),
                        settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    crew.delete_contest(settings, me["team_id"], contest_id)
    return {"deleted": contest_id}


class CheckoutBody(BaseModel):
    interval: str = Field("month", pattern="^(month|year)$")
    return_to: str = Field("", max_length=500)  # an HS Finest page to come back to (FirstKnock's Account page if blank)


class PortalBody(BaseModel):
    return_to: str = Field("", max_length=500)


@app.post("/v1/billing/checkout")
def billing_checkout(body: CheckoutBody, user: User = Depends(current_user),
                     settings: Settings = Depends(get_settings)) -> dict:
    if user.plan_source == "team":
        raise HTTPException(409, f"Your team's plan already includes {billing.PLAN_NAME}.")
    if user.pro:
        raise HTTPException(409, f"You're already on {billing.PLAN_NAME}.")
    return {"url": billing.checkout_url(settings, user.id, user.email, body.interval, user.customer_id, body.return_to)}


@app.post("/v1/billing/portal")
def billing_portal(body: PortalBody | None = None, user: User = Depends(current_user),
                   settings: Settings = Depends(get_settings)) -> dict:
    return {"url": billing.portal_url(settings, user.customer_id, body.return_to if body else "")}


@app.post("/v1/crew/billing/checkout")
def crew_billing_checkout(body: CheckoutBody, user: User = Depends(current_user),
                          settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    plan = crew.team_plan(settings, me["team_id"])
    if billing.team_plan_active(plan["plan_status"]):
        raise HTTPException(409, f"This team is already on {billing.TEAM_PLAN_NAME}.")
    reps = crew.rep_count(crew.list_members(settings, me["team_id"]))
    return {"url": billing.team_checkout_url(settings, me["team_id"], user.id, user.email, body.interval, reps,
                                             plan["stripe_customer_id"] or "", body.return_to)}


@app.post("/v1/crew/billing/portal")
def crew_billing_portal(body: PortalBody | None = None, user: User = Depends(current_user),
                        settings: Settings = Depends(get_settings)) -> dict:
    me = _crew_manager(settings, user)
    plan = crew.team_plan(settings, me["team_id"])
    return {"url": billing.portal_url(settings, plan["stripe_customer_id"] or "",
                                      body.return_to if body else "https://crew.hsfinest.com/team/")}


@app.post("/webhooks/stripe")
async def stripe_webhook(request: Request, stripe_signature: str = Header(default=""),
                         settings: Settings = Depends(get_settings)) -> dict:
    event = billing.verify_signature(await request.body(), stripe_signature, settings.stripe_webhook_secret)
    return {"result": billing.handle_event(settings, event)}
