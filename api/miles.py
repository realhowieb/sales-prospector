"""Miles by HS Finest: business miles and expenses for field reps, and what they're worth at tax time.

Trips (`miles_trips`) and expenses (`miles_expenses`) live in Supabase (migrations/033_miles.sql), scoped to the
signed-in person and written only with the service key. `summary` turns a year of them into the deduction
(miles x the per-mile rate the rep sets, plus expenses by category, plus paid business tolls from api/tolls.py). `route_suggestions` turns the stops a rep
checked off on a saved FirstKnock knock route into suggested trips for that day: an estimate (straight-line
distance between stops times a road factor) that the rep checks and edits before saving. Everything but the
Supabase calls is pure, for tests.
"""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api import supa_http as requests
from fastapi import HTTPException

from api import near
from api.auth import User
from api.settings import Settings

CATEGORIES = {
    "gas": "Gas & charging", "tolls": "Tolls & parking", "meals": "Meals", "supplies": "Supplies & samples",
    "phone": "Phone & internet", "maintenance": "Car maintenance", "other": "Other",
}
# The per-mile rate is the rep's to set (it changes every year); this is only the starting value.
DEFAULT_RATE = 0.70
ROAD_FACTOR = 1.25          # driving distance is longer than straight-line; a conservative everyday ratio
FREE_ENTRIES_PER_MONTH = 30
LOCAL_TZ = ZoneInfo("America/Los_Angeles")
TRIP_FIELDS = "id,trip_date,miles,purpose,from_label,to_label,source,source_ref,created_at"
EXPENSE_FIELDS = "id,spent_on,amount,category,vendor,note,created_at"


def _d(v) -> date | None:
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _money(v) -> float:
    try:
        return round(float(v or 0), 2)
    except (TypeError, ValueError):
        return 0.0


# --------------------------------------------------------------------------- #
# Validation
# --------------------------------------------------------------------------- #
def clean_trip(body: dict) -> dict:
    day = _d(body.get("trip_date")) or date.today()
    miles = round(float(body.get("miles") or 0), 1)
    if not 0 < miles <= 2000:
        raise HTTPException(422, "Miles should be between 0.1 and 2,000 for one day.")
    purpose = str(body.get("purpose") or "").strip()[:200]
    if not purpose:
        raise HTTPException(422, "Add the business purpose (for example: knocking Redwood City, visiting a customer). The IRS asks for it.")
    return {"trip_date": day.isoformat(), "miles": miles, "purpose": purpose,
            "from_label": str(body.get("from_label") or "").strip()[:120] or None,
            "to_label": str(body.get("to_label") or "").strip()[:120] or None,
            "source": body.get("source") if body.get("source") in ("manual", "route") else "manual",
            "source_ref": str(body.get("source_ref") or "")[:80] or None}


def clean_expense(body: dict) -> dict:
    day = _d(body.get("spent_on")) or date.today()
    amount = _money(body.get("amount"))
    if not 0 < amount <= 100_000:
        raise HTTPException(422, "Amount should be more than $0.")
    cat = body.get("category") if body.get("category") in CATEGORIES else "other"
    return {"spent_on": day.isoformat(), "amount": amount, "category": cat,
            "vendor": str(body.get("vendor") or "").strip()[:120] or None,
            "note": str(body.get("note") or "").strip()[:300] or None}


# --------------------------------------------------------------------------- #
# The year in numbers
# --------------------------------------------------------------------------- #
def summary(trips: list[dict], expenses: list[dict], year: int, rate: float, today: date, tolls: list[dict] | None = None) -> dict:
    """The year's deduction. Paid business tolls and parking from the Tolls tab count under "Tolls & parking";
    fines and late fees are reported but not deducted."""
    from api import tolls as tolls_mod
    t = [x for x in trips if (d := _d(x.get("trip_date"))) and d.year == year]
    e = [x for x in expenses if (d := _d(x.get("spent_on"))) and d.year == year]
    miles = round(sum(float(x.get("miles") or 0) for x in t), 1)
    mileage = round(miles * rate, 2)
    by_cat = {k: 0.0 for k in CATEGORIES}
    for x in e:
        by_cat[x.get("category") if x.get("category") in by_cat else "other"] += _money(x.get("amount"))
    toll_year = tolls_mod.year_totals(tolls or [], year)
    by_cat["tolls"] += toll_year["deductible"]
    spent = round(sum(by_cat.values()), 2)
    months = []
    for m in range(1, 13):
        mm = [x for x in t if _d(x["trip_date"]).month == m]
        ee = [x for x in e if _d(x["spent_on"]).month == m]
        months.append({"month": f"{year}-{m:02d}", "label": calendar.month_abbr[m],
                       "miles": round(sum(float(x.get("miles") or 0) for x in mm), 1),
                       "spent": round(sum(_money(x.get("amount")) for x in ee), 2)})
    week_start = today - timedelta(days=today.weekday())
    this_week = round(sum(float(x.get("miles") or 0) for x in t if _d(x["trip_date"]) >= week_start), 1)
    return {"year": year, "rate": rate, "miles": miles, "mileage_deduction": mileage,
            "expenses": spent, "by_category": [{"category": k, "label": CATEGORIES[k], "amount": round(v, 2)} for k, v in by_cat.items() if v],
            "total_deduction": round(mileage + spent, 2), "trips": len(t),
            "tolls": {"deductible": toll_year["deductible"], "fines": toll_year["fines"]}, "this_week_miles": this_week, "months": months}


def route_suggestions(routes: list[dict], logged_refs: set[str], tz=LOCAL_TZ) -> list[dict]:
    """Saved knock routes -> one suggested trip per route per day stops were checked off, newest first. The
    miles are an estimate (start point, then the checked-off stops in route order, straight line x ROAD_FACTOR)."""
    out = []
    for r in routes:
        stops = [s for s in (r.get("stops") or []) if s.get("lat") is not None and s.get("lon") is not None]
        visits = r.get("visits") or {}
        by_day: dict[str, list[dict]] = {}
        for s in stops:
            v = visits.get(s.get("id"))
            if not v or not v.get("at"):
                continue
            try:
                day = datetime.fromisoformat(str(v["at"]).replace("Z", "+00:00")).astimezone(tz).date().isoformat()
            except ValueError:
                continue
            by_day.setdefault(day, []).append(s)
        for day, done in by_day.items():
            ref = f"route:{r.get('id')}:{day}"
            if ref in logged_refs:
                continue
            points = ([r["start"]] if isinstance(r.get("start"), dict) and r["start"].get("lat") is not None else []) + done
            legs = sum(near.miles(float(a["lat"]), float(a["lon"]), float(b["lat"]), float(b["lon"])) for a, b in zip(points, points[1:]))
            miles = round(legs * ROAD_FACTOR, 1)
            if miles < 0.1:
                continue
            out.append({"source_ref": ref, "trip_date": day, "miles": miles, "stops": len(done),
                        "purpose": f"Door-to-door: {r.get('name') or 'knock route'} ({len(done)} stop{'s' if len(done) != 1 else ''})",
                        "from_label": (done[0].get("name") or "")[:120], "to_label": (done[-1].get("name") or "")[:120]})
    return sorted(out, key=lambda x: x["trip_date"], reverse=True)


def local_today(now: datetime | None = None) -> date:
    return (now or datetime.now(timezone.utc)).astimezone(LOCAL_TZ).date()


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Miles is not configured on this server.")
    return {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
            "Content-Type": "application/json", **(extra or {})}


def _check(r) -> None:
    if r.status_code == 404 or (r.status_code >= 400 and ("miles_" in r.text and ("does not exist" in r.text or "PGRST205" in r.text))):
        raise HTTPException(503, "Miles isn't set up yet: run migrations/033_miles.sql in Supabase.")
    if r.status_code == 409:
        raise HTTPException(409, "That's already logged.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _url(settings: Settings, table: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{table}"


def list_rows(settings: Settings, user: User, table: str, year: int | None = None) -> list[dict]:
    fields, col = (TRIP_FIELDS, "trip_date") if table == "miles_trips" else (EXPENSE_FIELDS, "spent_on")
    params = [("select", fields), ("owner_user_id", f"eq.{user.id}"), ("order", f"{col}.desc,id.desc"), ("limit", "5000")]
    if year:
        params += [(col, f"gte.{year}-01-01"), (col, f"lte.{year}-12-31")]
    r = requests.get(_url(settings, table), headers=_headers(settings), params=params, timeout=20)
    _check(r)
    return r.json()


def count_since(settings: Settings, user: User, since: date) -> int:
    """Trips and expenses logged since `since` (by when they were entered), for the free plan's monthly limit."""
    total = 0
    for table in ("miles_trips", "miles_expenses"):
        r = requests.get(_url(settings, table), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                         params={"select": "id", "owner_user_id": f"eq.{user.id}", "created_at": f"gte.{since.isoformat()}"}, timeout=20)
        _check(r)
        n = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
        total += int(n) if n.isdigit() else len(r.json())
    return total


def create_row(settings: Settings, user: User, table: str, row: dict) -> dict:
    r = requests.post(_url(settings, table), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[{**row, "owner_user_id": user.id}], timeout=20)
    _check(r)
    return r.json()[0]


def update_row(settings: Settings, user: User, table: str, row_id: int, row: dict) -> dict:
    r = requests.patch(_url(settings, table), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{row_id}", "owner_user_id": f"eq.{user.id}"}, json=row, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Not found.")
    return rows[0]


def delete_row(settings: Settings, user: User, table: str, row_id: int) -> None:
    r = requests.delete(_url(settings, table), headers=_headers(settings),
                        params={"id": f"eq.{row_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def get_rate(settings: Settings, user: User) -> float:
    r = requests.get(_url(settings, "miles_settings"), headers=_headers(settings),
                     params={"select": "rate_per_mile", "user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    return float(rows[0]["rate_per_mile"]) if rows and rows[0].get("rate_per_mile") is not None else DEFAULT_RATE


def set_rate(settings: Settings, user: User, rate: float) -> float:
    if not 0 < rate <= 5:
        raise HTTPException(422, "The per-mile rate should be between $0.01 and $5.")
    r = requests.post(_url(settings, "miles_settings"), headers=_headers(settings, {"Prefer": "resolution=merge-duplicates"}),
                      params={"on_conflict": "user_id"},
                      json=[{"user_id": user.id, "rate_per_mile": round(rate, 3), "updated_at": datetime.now(timezone.utc).isoformat()}],
                      timeout=20)
    _check(r)
    return round(rate, 3)


def saved_routes_full(settings: Settings, user: User) -> list[dict]:
    """The rep's saved knock routes with their stops and check-offs (empty if routes aren't set up)."""
    r = requests.get(f"{settings.supabase_url}/rest/v1/saved_routes", headers=_headers(settings),
                     params={"select": "id,name,stops,start,visits", "owner_user_id": f"eq.{user.id}", "limit": "200"}, timeout=20)
    return r.json() if r.status_code < 400 else []


# --------------------------------------------------------------------------- #
# Reading a receipt (optional: needs ANTHROPIC_API_KEY on the server; the photo isn't kept)
# --------------------------------------------------------------------------- #
RECEIPT_SCHEMA = {
    "type": "object",
    "properties": {
        "is_receipt": {"type": "boolean", "description": "False if the photo isn't a receipt or bill."},
        "vendor": {"type": "string", "description": "The business name, or empty."},
        "amount": {"type": "number", "description": "The total paid, including tax and tip; 0 if not readable."},
        "date": {"type": "string", "description": "The purchase date as YYYY-MM-DD, or empty."},
        "category": {"type": "string", "enum": list(CATEGORIES)},
    },
    "required": ["is_receipt", "vendor", "amount", "date", "category"],
    "additionalProperties": False,
}
RECEIPT_SYSTEM = ("You read photos of receipts for a self-employed sales rep tracking business expenses. Copy the vendor and "
                  "the final total exactly as printed (the total actually paid, with tax and tip). Never guess a number "
                  "that isn't visible: use 0 and empty strings instead. Pick the closest category: gas and EV charging -> gas; "
                  "tolls and parking -> tolls; restaurants and coffee -> meals; office, printing and samples -> supplies; "
                  "phone and internet bills -> phone; car repairs, oil, tires, car wash -> maintenance; anything else -> other.")


def read_receipt(image: bytes, media_type: str) -> dict | None:
    import base64
    import json
    import logging
    import os

    if not os.environ.get("ANTHROPIC_API_KEY"):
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
            system=RECEIPT_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": RECEIPT_SCHEMA}},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(image).decode()}},
                {"type": "text", "text": "Read this receipt."},
            ]}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        logging.getLogger("miles").warning("Receipt reader failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("is_receipt"):
        return None
    when = _d(data.get("date"))
    return {"vendor": (data.get("vendor") or "").strip()[:120], "amount": _money(data.get("amount")) or None,
            "spent_on": when.isoformat() if when else None,
            "category": data.get("category") if data.get("category") in CATEGORIES else "other"}
