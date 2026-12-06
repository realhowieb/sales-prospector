"""Payday: commission tracking for door-to-door reps (payday.hsfinest.com).

Sales live in Supabase `payday_sales`, one settings row per rep in `payday_settings`, both scoped to
the signed-in user and written only with the service key. `summarize` is pure so it can be tested
without a database.
"""
from __future__ import annotations

import calendar
import math
from datetime import date, datetime, timedelta, timezone

from api import supa_http as requests
from fastapi import HTTPException

from api.auth import User
from api.settings import Settings

STATUSES = ["pending", "paid", "clawed_back", "cancelled"]
SALE_FIELDS = ["id", "sold_on", "customer", "product", "sale_amount", "commission", "status",
               "expected_pay_date", "paid_on", "prospect_id", "note", "updated_at"]
# Added by migrations/029_payday_payouts.sql. Until that's run, reads and writes quietly skip them.
SALE_EXTRA_029 = ["rule_id", "clawback_days", "deal_ref"]   # migrations/029
SALE_EXTRA = SALE_EXTRA_029 + ["installed_on"]                # migrations/030
# Columns to try, newest first, so a database a migration behind keeps working with what it has.
_SALE_TIERS = (SALE_EXTRA, SALE_EXTRA_029, [])
PAYOUT_FIELDS = "id,sale_id,label,amount,expected_on,status,paid_on"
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


def summarize(sales: list[dict], settings: dict, today: date, month: str | None = None,
              payouts: list[dict] | None = None) -> dict:
    """The dashboard numbers. Money paid and owed adds up payment by payment, so marking one scheduled
    payment "Got it" moves it from owed to paid; a sale without scheduled payments counts as one."""
    from api.payday_rules import payments  # noqa: PLC0415 (kept local: payday_rules is pure, no database code)
    pays = payments(sales, payouts or [])
    start, end = parse_month(month, today)
    goal = _money(settings.get("monthly_goal"))
    tax_rate = max(0.0, min(100.0, float(settings.get("tax_rate") or 0)))

    in_month = [s for s in sales if (d := _d(s.get("sold_on"))) and start <= d <= end]
    earned = round(sum(_earned(s) for s in in_month), 2)
    closes = sum(1 for s in in_month if s.get("status") in ("pending", "paid"))
    paid_in_month = round(sum(p["amount"] for p in pays if p["status"] == "paid"
                              and (d := _d(p["paid_on"])) and start <= d <= end), 2)
    clawed_in_month = round(sum(_money(s.get("commission")) for s in in_month if s.get("status") == "clawed_back"), 2)

    pending = [p for p in pays if p["status"] == "pending"]
    owed = round(sum(p["amount"] for p in pending), 2)
    upcoming = sorted((p for p in pending if _d(p["expected_on"])), key=lambda p: _d(p["expected_on"]))[:5]
    overdue = [p for p in pending if (d := _d(p["expected_on"])) and d < today]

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

    ytd_paid = round(sum(p["amount"] for p in pays if p["status"] == "paid"
                         and (d := _d(p["paid_on"])) and d.year == start.year), 2)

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
        "upcoming": [{"id": p["sale_id"], "customer": p["customer"], "commission": p["amount"], "label": p["label"],
                      "expected_pay_date": p["expected_on"]} for p in upcoming],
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
        "deal_ref": str(body.get("deal_ref") or "")[:80] or None,
        "clawback_days": max(0, min(int(body.get("clawback_days") or 0), 365)) or None,
        "rule_id": int(body["rule_id"]) if body.get("rule_id") else None,
        "installed_on": inst.isoformat() if (inst := _d(body.get("installed_on"))) else None,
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


def _missing_column(r) -> bool:
    return r.status_code == 400 and ("column" in r.text.lower() or "PGRST204" in r.text or "42703" in r.text)


def _without_extra(row: dict, keep: list[str] | None = None) -> dict:
    return {k: v for k, v in row.items() if k not in SALE_EXTRA or k in (keep or [])}


def _try_tiers(call):
    """Run `call(extra_columns)` with the newest columns first, falling back while a column is missing."""
    for extra in _SALE_TIERS:
        r = call(extra)
        if not _missing_column(r):
            return r
    return r


def list_sales(settings: Settings, user: User) -> list[dict]:
    def get(fields):
        return requests.get(_sales_url(settings), headers=_headers(settings),
                            params={"select": ",".join(fields), "owner_user_id": f"eq.{user.id}",
                                    "order": "sold_on.desc,id.desc", "limit": "5000"}, timeout=20)
    r = _try_tiers(lambda extra: get(SALE_FIELDS + extra))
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

    def post(body):
        return requests.post(_sales_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                             json=[body], timeout=20)
    r = _try_tiers(lambda extra: post(_without_extra(row, extra)))
    _check(r)
    rows = r.json()
    return {k: rows[0].get(k) for k in SALE_FIELDS + SALE_EXTRA if k in rows[0]} if rows else row


def update_sale(settings: Settings, user: User, sale_id: int, sale: dict) -> dict:
    def patch(body):
        return requests.patch(_sales_url(settings), headers=_headers(settings, {"Prefer": "return=representation"}),
                              params={"id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}, json=body, timeout=20)
    r = _try_tiers(lambda extra: patch(_without_extra(sale, extra)))
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Sale not found.")
    return {k: rows[0].get(k) for k in SALE_FIELDS + SALE_EXTRA if k in rows[0]}


def get_sale(settings: Settings, user: User, sale_id: int) -> dict:
    r = requests.get(_sales_url(settings), headers=_headers(settings),
                     params={"select": "*", "id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Sale not found.")
    return rows[0]


# ---- Payout rules and scheduled payments (migrations/029) ------------------------------------------
def _table(settings: Settings, name: str) -> str:
    return f"{settings.supabase_url}/rest/v1/{name}"


def _not_set_up(r) -> bool:
    return r.status_code == 404 or (r.status_code == 400 and ("does not exist" in r.text or "PGRST205" in r.text))


def list_rules(settings: Settings, user: User) -> list[dict]:
    r = requests.get(_table(settings, "payday_rules"), headers=_headers(settings),
                     params={"select": "id,name,parts,schedule,clawback_days,is_default", "owner_user_id": f"eq.{user.id}",
                             "order": "is_default.desc,id.asc"}, timeout=20)
    if _not_set_up(r):
        return []
    _check(r)
    return r.json()


def get_rule(settings: Settings, user: User, rule_id: int) -> dict:
    rows = [x for x in list_rules(settings, user) if x["id"] == rule_id]
    if not rows:
        raise HTTPException(404, "Payout rule not found.")
    return rows[0]


def _clear_default(settings: Settings, user: User) -> None:
    requests.patch(_table(settings, "payday_rules"), headers=_headers(settings),
                   params={"owner_user_id": f"eq.{user.id}", "is_default": "eq.true"}, json={"is_default": False}, timeout=20)


def save_rule(settings: Settings, user: User, rule: dict, rule_id: int | None = None) -> dict:
    if rule.get("is_default"):
        _clear_default(settings, user)
    if rule_id:
        r = requests.patch(_table(settings, "payday_rules"), headers=_headers(settings, {"Prefer": "return=representation"}),
                           params={"id": f"eq.{rule_id}", "owner_user_id": f"eq.{user.id}"}, json=rule, timeout=20)
    else:
        r = requests.post(_table(settings, "payday_rules"), headers=_headers(settings, {"Prefer": "return=representation"}),
                          json=[{**rule, "owner_user_id": user.id}], timeout=20)
    if _not_set_up(r):
        raise HTTPException(503, "Payout rules aren't set up on this server yet.")
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Payout rule not found.")
    return rows[0]


def delete_rule(settings: Settings, user: User, rule_id: int) -> None:
    r = requests.delete(_table(settings, "payday_rules"), headers=_headers(settings),
                        params={"id": f"eq.{rule_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def list_payouts(settings: Settings, user: User, sale_id: int | None = None) -> list[dict]:
    params = {"select": PAYOUT_FIELDS, "owner_user_id": f"eq.{user.id}", "order": "expected_on.asc,id.asc", "limit": "20000"}
    if sale_id:
        params["sale_id"] = f"eq.{sale_id}"
    r = requests.get(_table(settings, "payday_payouts"), headers=_headers(settings), params=params, timeout=20)
    if _not_set_up(r):
        return []
    _check(r)
    return r.json()


def add_payouts(settings: Settings, user: User, sale_id: int, planned: list[dict]) -> None:
    if not planned:
        return
    rows = [{"owner_user_id": user.id, "sale_id": sale_id, "label": p["label"], "amount": p["amount"],
             "expected_on": p["expected_on"], "status": "pending"} for p in planned]
    r = requests.post(_table(settings, "payday_payouts"), headers=_headers(settings), json=rows, timeout=20)
    if _not_set_up(r):
        raise HTTPException(503, "Payout rules aren't set up on this server yet.")
    _check(r)


def delete_payouts(settings: Settings, user: User, sale_id: int, status: str | None = None) -> None:
    params = {"sale_id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}
    if status:
        params["status"] = f"eq.{status}"
    r = requests.delete(_table(settings, "payday_payouts"), headers=_headers(settings), params=params, timeout=20)
    if not _not_set_up(r):
        _check(r)


def set_payouts(settings: Settings, user: User, sale_id: int, fields: dict, payout_id: int | None = None,
                where_status: str | None = None) -> list[dict]:
    params = {"sale_id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}
    if payout_id:
        params["id"] = f"eq.{payout_id}"
    if where_status:
        params["status"] = f"eq.{where_status}"
    r = requests.patch(_table(settings, "payday_payouts"), headers=_headers(settings, {"Prefer": "return=representation"}),
                       params=params, json=fields, timeout=20)
    if _not_set_up(r):
        return []
    _check(r)
    return r.json()


def get_payout(settings: Settings, user: User, payout_id: int) -> dict:
    r = requests.get(_table(settings, "payday_payouts"), headers=_headers(settings),
                     params={"select": PAYOUT_FIELDS, "id": f"eq.{payout_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)
    rows = r.json()
    if not rows:
        raise HTTPException(404, "Payment not found.")
    return rows[0]


def delete_sale(settings: Settings, user: User, sale_id: int) -> None:
    r = requests.delete(_sales_url(settings), headers=_headers(settings),
                        params={"id": f"eq.{sale_id}", "owner_user_id": f"eq.{user.id}"}, timeout=20)
    _check(r)


def get_settings_row(settings: Settings, user: User) -> dict:
    """Goal, tax rate and (after migrations/031) whether late-payment emails are on; late_alerts is None
    before that migration, so the website can hide the switch."""
    def get(fields):
        return requests.get(f"{settings.supabase_url}/rest/v1/payday_settings", headers=_headers(settings),
                            params={"select": fields, "user_id": f"eq.{user.id}"}, timeout=20)
    r = get("monthly_goal,tax_rate,late_alerts")
    has_alerts = not _missing_column(r)
    if not has_alerts:
        r = get("monthly_goal,tax_rate")
    _check(r)
    rows = r.json()
    row = rows[0] if rows else {**DEFAULT_SETTINGS, "late_alerts": True}
    return {"monthly_goal": _money(row.get("monthly_goal")), "tax_rate": _money(row.get("tax_rate")),
            "late_alerts": (row.get("late_alerts") is not False) if has_alerts else None}


def save_settings_row(settings: Settings, user: User, monthly_goal: float, tax_rate: float,
                      late_alerts: bool | None = None) -> dict:
    row = {"user_id": user.id, "monthly_goal": _money(monthly_goal), "tax_rate": _money(tax_rate),
           "updated_at": datetime.now(timezone.utc).isoformat()}
    if late_alerts is not None:
        row["late_alerts"] = bool(late_alerts)

    def post(body):
        return requests.post(f"{settings.supabase_url}/rest/v1/payday_settings",
                             headers=_headers(settings, {"Prefer": "resolution=merge-duplicates,return=representation"}),
                             params={"on_conflict": "user_id"}, json=[body], timeout=20)
    r = post(row)
    if _missing_column(r):  # before migrations/031
        row.pop("late_alerts", None)
        r = post(row)
    _check(r)
    return {"monthly_goal": row["monthly_goal"], "tax_rate": row["tax_rate"], "late_alerts": row.get("late_alerts", late_alerts)}


def won_not_logged(pipeline_rows: list[dict], sales: list[dict]) -> list[dict]:
    """FirstKnock pipeline leads marked Won that have no Payday sale yet."""
    logged = {s.get("prospect_id") for s in sales if s.get("prospect_id")}
    return [{k: p.get(k) for k in ("prospect_id", "name", "category", "outcome", "updated_at")}
            for p in pipeline_rows if p.get("stage") == "Won" and p.get("prospect_id") not in logged]
