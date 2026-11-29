"""Payday: commission tracking for door-to-door reps (payday.hsfinest.com).

Sales live in Supabase `payday_sales`, one settings row per rep in `payday_settings`, both scoped to
the signed-in user and written only with the service key. `summarize` is pure so it can be tested
without a database.
"""
from __future__ import annotations

import calendar
import math
from datetime import date, datetime, timedelta, timezone

import requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

STATUSES = ["pending", "paid", "clawed_back", "cancelled"]
SALE_FIELDS = ["id", "sold_on", "customer", "product", "sale_amount", "commission", "status",
               "expected_pay_date", "paid_on", "prospect_id", "note", "updated_at"]
DEFAULT_SETTINGS = {"monthly_goal": 0.0, "tax_rate": 25.0}


# --------------------------------------------------------------------------- #
# Money math (pure)
# --------------------------------------------------------------------------- #
def _d(value) -> date | None:
    if not value:
        return None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _money(value) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def parse_month(month: str | None, today: date) -> tuple[date, date]:
    """'2026-11' -> (first day, last day). Blank means the current month."""
    if not month:
        y, m = today.year, today.month
    else:
        try:
            y, m = (int(p) for p in month.split("-", 1))
            if not 1 <= m <= 12 or not 2000 <= y <= 2100:
                raise ValueError
        except ValueError as exc:
            raise HTTPException(422, "Month must look like 2026-11.") from exc
    return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])


def _earned(sale: dict) -> float:
    """What a sale counts toward earnings: cancelled and clawed-back sales count nothing."""
    return _money(sale.get("commission")) if sale.get("status") in ("pending", "paid") else 0.0


def summarize(sales: list[dict], settings: dict, today: date, month: str | None = None) -> dict:
    start, end = parse_month(month, today)
    goal = _money(settings.get("monthly_goal"))
    tax_rate = max(0.0, min(100.0, float(settings.get("tax_rate") or 0)))

    in_month = [s for s in sales if (d := _d(s.get("sold_on"))) and start <= d <= end]
    earned = round(sum(_earned(s) for s in in_month), 2)
    closes = sum(1 for s in in_month if s.get("status") in ("pending", "paid"))
    paid_in_month = round(sum(_money(s.get("commission")) for s in sales if s.get("status") == "paid"
                              and (d := _d(s.get("paid_on"))) and start <= d <= end), 2)
    clawed_in_month = round(sum(_money(s.get("commission")) for s in in_month if s.get("status") == "clawed_back"), 2)

    pending = [s for s in sales if s.get("status") == "pending"]
    owed = round(sum(_money(s.get("commission")) for s in pending), 2)
    upcoming = sorted((s for s in pending if _d(s.get("expected_pay_date"))),
                      key=lambda s: _d(s.get("expected_pay_date")))[:5]
    overdue = [s for s in pending if (d := _d(s.get("expected_pay_date"))) and d < today]

    # Average commission per close over the last 90 days, for "closes to goal".
    recent = [s for s in sales if s.get("status") in ("pending", "paid")
              and (d := _d(s.get("sold_on"))) and today - timedelta(days=90) <= d <= today]
    avg = round(sum(_money(s.get("commission")) for s in recent) / len(recent), 2) if recent else 0.0
    remaining = round(max(goal - earned, 0.0), 2)
    closes_to_goal = math.ceil(remaining / avg) if remaining and avg else (0 if goal and not remaining else None)

    # Run-rate forecast for the current month only; past months are final, future months are empty.
    if start <= today <= end:
        days_in, elapsed = end.day, today.day
        forecast = round(earned / elapsed * days_in, 2) if elapsed else earned
    else:
        forecast = earned

    ytd_paid = round(sum(_money(s.get("commission")) for s in sales if s.get("status") == "paid"
                         and (d := _d(s.get("paid_on"))) and d.year == start.year), 2)

    history = []
    y, m = start.year, start.month
    for _ in range(6):
        first = date(y, m, 1)
        last = date(y, m, calendar.monthrange(y, m)[1])
        history.append({"month": f"{y:04d}-{m:02d}",
                        "earned": round(sum(_earned(s) for s in sales
                                            if (d := _d(s.get("sold_on"))) and first <= d <= last), 2)})
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)

    return {
        "month": f"{start.year:04d}-{start.month:02d}",
        "earned": earned,
        "closes": closes,
        "paid": paid_in_month,
        "clawed_back": clawed_in_month,
        "owed": owed,
        "overdue_count": len(overdue),
        "upcoming": [{k: s.get(k) for k in ("id", "customer", "commission", "expected_pay_date")} for s in upcoming],
        "goal": goal,
        "goal_remaining": remaining,
        "goal_pct": round(min(earned / goal * 100, 100.0), 1) if goal else None,
        "avg_commission": avg,
        "closes_to_goal": closes_to_goal,
        "forecast": forecast,
        "tax_rate": tax_rate,
        "tax_set_aside": round(paid_in_month * tax_rate / 100, 2),
        "ytd_paid": ytd_paid,
        "ytd_tax_set_aside": round(ytd_paid * tax_rate / 100, 2),
        "history": list(reversed(history)),
    }


def clean_sale(body: dict) -> dict:
    """Validate and normalise a sale coming from the website."""
    status = body.get("status") or "pending"
    if status not in STATUSES:
        raise HTTPException(422, "Unknown status.")
    sold_on = _d(body.get("sold_on")) or date.today()
    paid_on = _d(body.get("paid_on"))
    if status == "paid" and not paid_on:
        paid_on = date.today()
    if status != "paid" and status != "clawed_back":
        paid_on = None
    expected = _d(body.get("expected_pay_date"))
    for label, value in (("Sale amount", body.get("sale_amount")), ("Commission", body.get("commission"))):
        if _money(value) < 0 or _money(value) > 10_000_000:
            raise HTTPException(422, f"{label} must be between $0 and $10,000,000.")
    return {
        "sold_on": sold_on.isoformat(),
        "customer": str(body.get("customer") or "")[:200],
        "product": str(body.get("product") or "")[:200],
        "sale_amount": _money(body.get("sale_amount")),
        "commission": _money(body.get("commission")),
        "status": status,
        "expected_pay_date": expected.isoformat() if expected else None,
        "paid_on": paid_on.isoformat() if paid_on else None,
        "note": str(body.get("note") or "")[:4000],
    }


# --------------------------------------------------------------------------- #
# Supabase
# --------------------------------------------------------------------------- #
def _headers(settings: Settings, extra: dict | None = None) -> dict:
    if not settings.supabase_service_key:
        raise HTTPException(503, "Payday is not configured on this server.")
    h = {"apikey": settings.supabase_service_key, "Authorization": f"Bearer {settings.supabase_service_key}",
         "Content-Type": "application/json"}
    return {**h, **(extra or {})}


def _check(r) -> None:
    if r.status_code == 409:
        raise HTTPException(409, "That FirstKnock deal is already logged.")
    if r.status_code >= 400:
        raise HTTPException(502, f"Database error ({r.status_code}). Try again.")


def _sales_url(settings: Settings) -> str:
    return f"{settings.supabase_url}/rest/v1/payday_sales"


def list_sales(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_sales_url(settings), headers=_headers(settings),
                     params={"select": ",".join(SALE_FIELDS), "owner_user_id": f"eq.{user.id}",
                             "order": "sold_on.desc,id.desc", "limit": "5000"}, timeout=20)
    _check(r)
    return r.json()


def count_logged_since(settings: Settings, user: User, since: date) -> int:
    """Sales this person logged (created) on or after `since`, for the free plan's monthly limit."""
    r = requests.get(_sales_url(settings), headers=_headers(settings, {"Prefer": "count=exact", "Range": "0-0"}),
                     params={"select": "id", "owner_user_id": f"eq.{user.id}", "created_at": f"gte.{since.isoformat()}"},
                     timeout=20)
    _check(r)
    total = r.headers.get("content-range", "*/0").rsplit("/", 1)[-1]
    return int(total) if total.isdigit() else len(r.json())


def create_sale(settings: Settings, user: User, sale: dict, prospect_id: str | None = None) -> dict:
    row = {**sale, "owner_user_id": user.id, "prospect_id": prospect_id or None}
    r = requests.post(_sales_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                      json=[row], timeout=20)
    _check(r)
    rows = r.json()
    return {k: rows[0].get(k) for k in SALE_FIELDS} if rows else row


def update_sale(settings: Settings, user: User, sale_id: int, sale: dict) -> dict:
    r = requests.patch(_sales_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params={"id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}, json=sale, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Sale not found.")
    return {k: rows[0].get(k) for k in SALE_FIELDS}


def delete_sale(settings: Settings, user: User, sale_id: int) -> None:
    r = requests.delete(_sales_url(settings), headers=_headers(settings),
                        params={"id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def get_settings_row(settings: Settings, user: User) -> dict:
    r = requests.get(f"{settings.supabase_url}/rest/v1/payday_settings", headers=_headers(settings),
                     params={"select": "monthly_goal,tax_rate", "user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        return dict(DEFAULT_SETTINGS)
    return {"monthly_goal": _money(rows[0].get("monthly_goal")), "tax_rate": _money(rows[0].get("tax_rate"))}


def save_settings_row(settings: Settings, user: User, monthly_goal: float, tax_rate: float) -> dict:
    row = {"user_id": user.id, "monthly_goal": _money(monthly_goal), "tax_rate": _money(tax_rate),
           "updated_at": datetime.now(timezone.utc).isoformat()}
    r = requests.post(f"{settings.supabase_url}/rest/v1/payday_settings",
                      headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                      params={"on_conflict": "user_id"}, json=[row], timeout=20)
    _check(r)
    return {"monthly_goal": row["monthly_goal"], "tax_rate": row["tax_rate"]}


def won_not_logged(pipeline_rows: list[dict], sales: list[dict]) -> list[dict]:
    """FirstKnock pipeline leads marked Won that have no Payday sale yet."""
    logged = {s.get("prospect_id") for s in sales if s.get("prospect_id")}
    return [{k: p.get(k) for k in ("prospect_id", "name", "category", "outcome", "updated_at")}
            for p in pipeline_rows if p.get("stage") == "Won" and p.get("prospect_id") not in logged]
