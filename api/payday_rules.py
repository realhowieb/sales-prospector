"""Payday payout rules: how a sale turns into payments, and when each one lands.

A rule is a list of parts ("10% at signing", "$250 flat 30 days later") plus an optional pay schedule
("every other Friday") and a clawback window. `plan` turns a sale into dated payments; `parse_text` reads
common plain-English wording without AI; `ai_parse` asks Claude when the wording is unusual (only if the
server has an Anthropic key). `timeline` and `audit` power the home screen and the paycheck audit.
Everything here except `ai_parse` is pure so it can be tested without a database or network.
"""
from __future__ import annotations

import calendar
import json
import logging
import os
import re
from datetime import date, timedelta

from fastapi import HTTPException

log = logging.getLogger("payday.rules")

KINDS = ("percent", "flat", "share")  # share: a percent of the rep's commission (splits that add up to 100%)
WHENS = ("signing", "days_after", "next_payday")
EVERY = ("weekly", "biweekly", "semimonthly", "monthly")
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MAX_PARTS = 6


def _d(value) -> date | None:
    if not value:
        return None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _money(v) -> float:
    try:
        return round(float(v or 0), 2)
    except (TypeError, ValueError):
        return 0.0


# --------------------------------------------------------------------------- #
# Rules
# --------------------------------------------------------------------------- #
def clean_rule(body: dict) -> dict:
    """Validate a rule from the builder (or the reader/AI) into the stored shape."""
    parts = []
    for p in (body.get("parts") or [])[:MAX_PARTS]:
        kind = p.get("kind") if p.get("kind") in KINDS else "percent"
        amount = _money(p.get("amount"))
        if amount <= 0 or (kind in ("percent", "share") and amount > 100) or amount > 1_000_000:
            raise HTTPException(422, "Each payment needs an amount: a percent from 0 to 100, or a dollar amount.")
        when = p.get("when") if p.get("when") in WHENS else "signing"
        days = max(0, min(int(p.get("days") or 0), 365)) if when == "days_after" else 0
        parts.append({"label": str(p.get("label") or default_label(when, days))[:60], "kind": kind,
                      "amount": amount, "when": when, "days": days})
    if not parts:
        raise HTTPException(422, "A rule needs at least one payment.")
    shares = [p for p in parts if p["kind"] == "share"]
    if shares:
        if len(shares) != len(parts):
            raise HTTPException(422, "A rule that splits your commission can only have \"% of commission\" payments.")
        total = round(sum(p["amount"] for p in shares), 2)
        if abs(total - 100) > 0.01:
            raise HTTPException(422, f"Your commission splits add up to {total:g}%. They should add up to 100%.")
    sched = body.get("schedule") or None
    if sched:
        every = sched.get("every")
        anchor = _d(sched.get("anchor"))
        sched = {"every": every, "anchor": anchor.isoformat()} if every in EVERY and anchor else None
    return {"name": str(body.get("name") or "My payout rule").strip()[:80] or "My payout rule", "parts": parts,
            "schedule": sched, "clawback_days": max(0, min(int(body.get("clawback_days") or 0), 365)),
            "is_default": bool(body.get("is_default"))}


def default_label(when: str, days: int) -> str:
    return "At signing" if when == "signing" else f"{days} days later" if when == "days_after" else "Next payday"


def describe(rule: dict) -> str:
    """The rule back in plain English, so the rep can check it."""
    bits = []
    for p in rule.get("parts") or []:
        amt = f"{p['amount']:g}%" if p["kind"] != "flat" else f"${p['amount']:,.2f}".replace(".00", "")
        when = {"signing": "at signing", "next_payday": "on the next payday"}.get(p["when"], f"{p['days']} days after the sale")
        bits.append({"percent": f"{amt} {when}", "share": f"{amt} of your commission {when}"}.get(p["kind"], f"{amt} flat {when}"))
    text = ", then ".join(bits) if bits else "No payments"
    s = rule.get("schedule")
    if s:
        anchor = _d(s["anchor"])
        text += {"weekly": f", paid every {WEEKDAYS[anchor.weekday()].title()}",
                 "biweekly": f", paid every other {WEEKDAYS[anchor.weekday()].title()}",
                 "semimonthly": ", paid on the 1st and 15th",
                 "monthly": f", paid on the {_ordinal(anchor.day)} of each month"}[s["every"]]
    if rule.get("clawback_days"):
        text += f". Clawback window: {rule['clawback_days']} days."
    return text[0].upper() + text[1:]


def _ordinal(n: int) -> str:
    return f"{n}{'th' if 11 <= n % 100 <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def next_payday(due: date, schedule: dict | None) -> date:
    """The first payday on or after `due` (the due date itself when there's no schedule)."""
    if not schedule:
        return due
    anchor = _d(schedule.get("anchor"))
    every = schedule.get("every")
    if not anchor or every not in EVERY:
        return due
    if every in ("weekly", "biweekly"):
        step = 7 if every == "weekly" else 14
        offset = (due - anchor).days % step
        return due if offset == 0 else due + timedelta(days=step - offset)
    if every == "semimonthly":
        if due.day <= 1:
            return due.replace(day=1)
        if due.day <= 15:
            return due.replace(day=15)
        return (due.replace(day=28) + timedelta(days=4)).replace(day=1)  # the 1st of next month
    # monthly, on the anchor's day (or the month's last day if shorter)
    def on(y, m):
        return date(y, m, min(anchor.day, calendar.monthrange(y, m)[1]))
    hit = on(due.year, due.month)
    if hit >= due:
        return hit
    y, m = (due.year + 1, 1) if due.month == 12 else (due.year, due.month + 1)
    return on(y, m)


def splits_commission(rule: dict) -> bool:
    """True when the rule splits a commission the rep enters (rather than working the commission out)."""
    return any(p["kind"] == "share" for p in rule.get("parts") or [])


def install_index(rule: dict) -> int | None:
    """The payment that waits on the install ("At install"), if the rule has one."""
    return next((i for i, p in enumerate(rule.get("parts") or [])
                 if p["when"] == "days_after" and "install" in (p.get("label") or "").lower()), None)


def plan(sale_amount: float, sold_on: date, rule: dict, commission: float = 0, installed_on: date | None = None) -> list[dict]:
    """A sale under a rule → its payments: [{label, amount, expected_on}]. Once the install date is known,
    the install payment and the ones after it count from it instead of the rule's guess."""
    out = []
    parts = rule.get("parts") or []
    inst = install_index(rule) if installed_on else None
    shared = 0.0
    for i, p in enumerate(parts):
        if p["kind"] == "share":
            # The last split gets what's left, so the payments add up to the commission to the cent.
            last = all(q["kind"] != "share" for q in parts[i + 1:])
            amount = round(commission - shared, 2) if last else round(commission * p["amount"] / 100, 2)
            shared += amount
        else:
            amount = round(sale_amount * p["amount"] / 100, 2) if p["kind"] == "percent" else round(p["amount"], 2)
        due = sold_on + timedelta(days=p["days"]) if p["when"] == "days_after" else sold_on
        if inst is not None and i >= inst and p["when"] == "days_after":
            due = installed_on + timedelta(days=max(0, p["days"] - parts[inst]["days"]))
        if p["when"] == "next_payday" and not rule.get("schedule"):
            due = sold_on
        out.append({"label": p["label"], "amount": amount, "expected_on": next_payday(due, rule.get("schedule")).isoformat()})
    return out


# --------------------------------------------------------------------------- #
# Reading plain English (no AI)
# --------------------------------------------------------------------------- #
_AMOUNT = r"(?:(\d+(?:\.\d+)?)\s*%|\$\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:dollars|bucks))"


def parse_text(text: str, today: date) -> dict | None:
    """Read common wording like "10% upfront at signing, 10% when installed 30 days later" or
    "Flat $250 per closed account paid every other Friday". None if it can't be read confidently."""
    t = " " + re.sub(r"\s+", " ", text.lower()) + " "
    parts = []
    # One payment per amount: each runs from its amount up to the next one ("10% at signing and 40% at install
    # 50% 30 days later" is three payments). Words before the first amount ("Flat $250...") belong to it.
    found = list(re.finditer(_AMOUNT, t))
    for i, m in enumerate(found):
        seg = t[(0 if i == 0 else m.start()):(found[i + 1].start() if i + 1 < len(found) else len(t))]
        if m.group(1):
            kind, amount = "percent", float(m.group(1))
        else:
            kind, amount = "flat", float((m.group(2) or m.group(3)).replace(",", ""))
        event = re.search(r"\b(install\w*|inspection|activation|first (?:payment|bill|month))", seg)
        label = f"At {event.group(1).replace('installed', 'install').replace('installation', 'install')}" if event else None
        later = re.search(r"(\d+)\s*(day|week|month)s?\s*(later|after|post|out)", seg)
        after = re.search(r"after\s*(\d+)\s*(day|week|month)s?", seg)
        prev = parts[-1]["days"] if parts else 0
        if later or after:
            g = later or after
            n = int(g.group(1)) * {"day": 1, "week": 7, "month": 30}[g.group(2)]
            # "30 days later" counts from the payment before it; "after 2 months" / "30 days after the sale" from the sale.
            relative = bool(later and later.group(3) == "later")
            parts.append({"kind": kind, "amount": amount, "when": "days_after", "days": min(365, prev + n if relative else n),
                          "label": label})
        elif event:
            # Tied to an install etc. with no delay given: 30 days is a placeholder the rep can change.
            parts.append({"kind": kind, "amount": amount, "when": "days_after", "days": max(30, prev), "label": label})
        elif re.search(r"next pay ?(day|check)|next check", seg):
            parts.append({"kind": kind, "amount": amount, "when": "next_payday", "days": 0})
        else:
            parts.append({"kind": kind, "amount": amount, "when": "signing", "days": 0})
    if not parts:
        return None
    # "of my commission", or percents that add up to exactly 100%: splits of the commission, not of the sale.
    pcts = [p for p in parts if p["kind"] == "percent"]
    if pcts and len(pcts) == len(parts) and not re.search(r"of (?:the )?(?:sale|contract|deal|job)", t) and (
            re.search(r"of (?:my |the |your )?commission", t) or (len(pcts) > 1 and abs(sum(p["amount"] for p in pcts) - 100) < 0.01)):
        for p in parts:
            p["kind"] = "share"
    schedule = None
    day = next((i for i, w in enumerate(WEEKDAYS) if re.search(rf"\b{w}s?\b", t)), None)
    if re.search(r"every other|bi-?weekly|every two weeks|every 2 weeks", t):
        schedule = {"every": "biweekly", "anchor": _next_weekday(today, 4 if day is None else day).isoformat()}
    elif re.search(r"\bweekly\b|every week|each week", t) or (day is not None and re.search(rf"every {WEEKDAYS[day]}", t)):
        schedule = {"every": "weekly", "anchor": _next_weekday(today, 4 if day is None else day).isoformat()}
    elif re.search(r"1st and (the )?15th|twice a month|semi-?monthly", t):
        schedule = {"every": "semimonthly", "anchor": today.replace(day=1).isoformat()}
    elif re.search(r"\bmonthly\b|every month|once a month", t):
        schedule = {"every": "monthly", "anchor": today.replace(day=1).isoformat()}
    claw = re.search(r"(\d+)[- ]?day (?:clawback|charge ?back|cancel(?:lation)? window)|(?:clawback|charge ?back|cancel(?:lation)?)[^\d]{0,20}(\d+)\s*days?", t)
    rule = {"name": text.strip()[:80], "parts": [{**p, "label": p.get("label") or default_label(p["when"], p["days"])} for p in parts],
            "schedule": schedule, "clawback_days": int(claw.group(1) or claw.group(2)) if claw else 0}
    try:
        return clean_rule(rule)
    except HTTPException:
        return None


def _next_weekday(today: date, weekday: int) -> date:
    return today + timedelta(days=(weekday - today.weekday()) % 7)


# --------------------------------------------------------------------------- #
# Reading unusual wording with Claude (optional: needs ANTHROPIC_API_KEY on the server)
# --------------------------------------------------------------------------- #
RULE_SCHEMA = {
    "type": "object",
    "properties": {
        "understood": {"type": "boolean", "description": "False if the text doesn't describe how a commission is paid."},
        "parts": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": list(KINDS)},
                "amount": {"type": "number", "description": "Percent of the sale amount (0-100) or a dollar amount."},
                "when": {"type": "string", "enum": list(WHENS)},
                "days": {"type": "integer", "description": "Days after the sale, when 'when' is days_after; else 0."},
                "label": {"type": "string", "description": "Short name for this payment, e.g. 'At signing', 'At install'."},
            },
            "required": ["kind", "amount", "when", "days", "label"], "additionalProperties": False}},
        "schedule_every": {"type": "string", "enum": ["none", *EVERY]},
        "schedule_weekday": {"type": "string", "enum": ["none", *WEEKDAYS],
                             "description": "Pay day of the week for weekly or biweekly schedules."},
        "clawback_days": {"type": "integer", "description": "Days a sale can still be cancelled and the commission taken back; 0 if not mentioned."},
    },
    "required": ["understood", "parts", "schedule_every", "schedule_weekday", "clawback_days"],
    "additionalProperties": False,
}

AI_SYSTEM = ("You turn a door-to-door sales rep's description of how their commission is paid into a payout rule. "
             "Percent amounts are a percent of the sale amount (kind='percent'), except when they split the rep's commission: "
             "'of my commission', or percents for the payments that add up to 100% (e.g. 10% / 40% / 50%), are kind='share' "
             "and must all be share and total 100. 'Upfront', 'at signing' and 'on close' mean when='signing'. "
             "A payment tied to a later event (install, inspection, first month) with a stated delay is when='days_after'; "
             "with no stated delay, use 30 days and say so in its label. If the text isn't about commission pay, set understood=false "
             "and return no parts. Never invent amounts that aren't in the text.")


def ai_parse(text: str, today: date) -> dict | None:
    """Ask Claude to read the rule. None if AI isn't set up here or it couldn't read it."""
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return None
    try:
        import anthropic
    except ImportError:
        return None
    client = anthropic.Anthropic(timeout=30.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=4000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",  # if the request is declined, the API retries on a fallback model
            system=AI_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": RULE_SCHEMA}},
            messages=[{"role": "user", "content": text[:1000]}],
        )
    except anthropic.APIConnectionError as exc:
        log.warning("Payout-rule AI unreachable: %s", exc)
        return None
    except anthropic.APIStatusError as exc:
        log.warning("Payout-rule AI error %s: %s", exc.status_code, exc.message)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("understood") or not data.get("parts"):
        return None
    every = data.get("schedule_every")
    schedule = None
    if every in ("weekly", "biweekly"):
        wd = WEEKDAYS.index(data["schedule_weekday"]) if data.get("schedule_weekday") in WEEKDAYS else 4
        schedule = {"every": every, "anchor": _next_weekday(today, wd).isoformat()}
    elif every in ("semimonthly", "monthly"):
        schedule = {"every": every, "anchor": today.replace(day=1).isoformat()}
    try:
        return clean_rule({"name": text.strip()[:80], "parts": data["parts"], "schedule": schedule,
                           "clawback_days": data.get("clawback_days") or 0})
    except HTTPException:
        return None


# --------------------------------------------------------------------------- #
# Home screen and paycheck audit
# --------------------------------------------------------------------------- #
def payments(sales: list[dict], payouts: list[dict]) -> list[dict]:
    """Every expected payment, with its sale. A sale without scheduled payouts (logged before rules, or
    without one) counts as a single payment of its commission."""
    by_sale: dict = {}
    for p in payouts:
        by_sale.setdefault(p.get("sale_id"), []).append(p)
    out = []
    for s in sales:
        base = {"sale_id": s["id"], "customer": s.get("customer") or "", "deal_ref": s.get("deal_ref") or "",
                "sold_on": s.get("sold_on")}
        rows = by_sale.get(s["id"])
        if rows:
            # A payment still pending on a sale marked paid (or cancelled) as a whole follows the sale.
            sale_status = s.get("status") or "pending"
            def follow(p):
                st = p.get("status") or "pending"
                if st != "pending" or sale_status == "pending":
                    return st, p.get("paid_on")
                return ("paid", s.get("paid_on") or p.get("expected_on")) if sale_status == "paid" else ("cancelled", None)
            for p in rows:
                st, paid_on = follow(p)
                out.append({**base, "payout_id": p["id"], "label": p.get("label") or "", "amount": _money(p.get("amount")),
                            "expected_on": p.get("expected_on"), "status": st, "paid_on": paid_on})
        else:
            out.append({**base, "payout_id": None, "label": "Commission", "amount": _money(s.get("commission")),
                        "expected_on": s.get("expected_pay_date") or (s.get("paid_on") if s.get("status") == "paid" else None),
                        "status": s.get("status") or "pending", "paid_on": s.get("paid_on")})
    return out


def timeline(sales: list[dict], payouts: list[dict], today: date, cleared_days: int = 30) -> dict:
    """Earned & cleared (paid lately), Landing next (pending, by date), At risk (inside a clawback window)."""
    pays = payments(sales, payouts)
    cleared = sorted((p for p in pays if p["status"] == "paid" and (_d(p["paid_on"]) or today) >= today - timedelta(days=cleared_days)),
                     key=lambda p: p["paid_on"] or "", reverse=True)
    pending = [p for p in pays if p["status"] == "pending"]
    for p in pending:
        due = _d(p["expected_on"])
        p["late"] = bool(due and due < today)
    pending.sort(key=lambda p: (p["expected_on"] is None, p["expected_on"] or ""))
    groups: list[dict] = []
    for p in pending:
        key = p["expected_on"] or "no date"
        if not groups or groups[-1]["date"] != key:
            groups.append({"date": key, "total": 0.0, "payments": [], "late": p["late"]})
        groups[-1]["payments"].append(p)
        groups[-1]["total"] = round(groups[-1]["total"] + p["amount"], 2)
    risk = []
    for s in sales:
        window = int(s.get("clawback_days") or 0)
        sold = _d(s.get("sold_on"))
        if not window or not sold or s.get("status") in ("cancelled", "clawed_back"):
            continue
        until = sold + timedelta(days=window)
        if until < today:
            continue
        mine = [p for p in pays if p["sale_id"] == s["id"]]
        paid = round(sum(p["amount"] for p in mine if p["status"] == "paid"), 2)
        coming = round(sum(p["amount"] for p in mine if p["status"] == "pending"), 2)
        risk.append({"sale_id": s["id"], "customer": s.get("customer") or "", "deal_ref": s.get("deal_ref") or "",
                     "until": until.isoformat(), "days_left": (until - today).days, "paid_at_risk": paid, "pending_at_risk": coming})
    risk.sort(key=lambda r: r["until"])
    return {
        "cleared": {"total": round(sum(p["amount"] for p in cleared), 2), "days": cleared_days, "payments": cleared[:20]},
        "landing": {"total": round(sum(p["amount"] for p in pending), 2), "next": groups[0] if groups else None,
                    "groups": groups[:12], "late_total": round(sum(p["amount"] for p in pending if p["late"]), 2)},
        "at_risk": {"total": round(sum(r["paid_at_risk"] + r["pending_at_risk"] for r in risk), 2), "sales": risk},
    }


def audit(sales: list[dict], payouts: list[dict], start: date, end: date) -> dict:
    """Every payment that should have landed between start and end (a pay period), for checking a paycheck."""
    rows = [p for p in payments(sales, payouts) if (d := _d(p["expected_on"])) and start <= d <= end
            and p["status"] != "cancelled"]
    rows.sort(key=lambda p: (p["expected_on"], p["customer"]))
    expected = round(sum(p["amount"] for p in rows if p["status"] != "clawed_back"), 2)
    received = round(sum(p["amount"] for p in rows if p["status"] == "paid"), 2)
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": rows, "expected": expected,
            "received": received, "missing": round(expected - received, 2),
            "missing_count": sum(1 for p in rows if p["status"] == "pending")}
