"""Plan my day: pick the most important stops for a knock route and put them in order, most important first.

Candidates are the rep's open pipeline leads (or the leads they picked), plus today's bookings. `priority` scores each
one from what FirstKnock knows (a booking today, an overdue or due follow-up, "Come back", stage, a tenant found at a
Spot, how fresh it is, distance). With ANTHROPIC_API_KEY set, Claude makes the final choice and order, balancing
importance against driving back and forth, and writes a short reason per stop; without it (or if it fails) the score
alone decides. Bookings keep their time order either way.
"""
from __future__ import annotations

import json
import logging
import math
import os
from datetime import date, datetime

log = logging.getLogger("route_plan")

MAX_CANDIDATES = 60   # what Claude sees: the best-scored ones


def _d(v) -> date | None:
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def miles(a: dict, b: dict) -> float:
    k = math.pi / 180
    x = (b["lon"] - a["lon"]) * k * math.cos((a["lat"] + b["lat"]) / 2 * k)
    y = (b["lat"] - a["lat"]) * k
    return math.hypot(x, y) * 3958.8


def minutes(t: str | None) -> int:
    """'2:00 PM', '14:00' or '9:30 am' -> minutes after midnight (unknown: end of day)."""
    for fmt in ("%I:%M %p", "%H:%M", "%I %p"):
        try:
            d = datetime.strptime(str(t or "").strip().upper(), fmt)
            return d.hour * 60 + d.minute
        except ValueError:
            continue
    return 24 * 60


def _has_point(c: dict) -> bool:
    return c.get("lat") is not None and c.get("lon") is not None


def priority(c: dict, today: date, start: dict | None = None) -> tuple[int, str]:
    """(score, why) for one candidate. Higher is more important."""
    outcome = (c.get("outcome") or "").lower()
    stage = c.get("stage") or ""
    pid = str(c.get("id") or "")
    if stage in ("Won", "Passed") or "not interested" in outcome:
        return -100, "Not interested or closed"
    if c.get("booking_time"):
        return 1000, f"Booked for {c['booking_time']}"
    score, why = 10, "Open lead"
    due = _d(c.get("next_follow_up"))
    if due and due < today:
        late = (today - due).days
        score, why = 300 + min(late, 30) * 5, f"Follow-up {late} day{'s' if late != 1 else ''} overdue"
    elif due == today:
        score, why = 280, "Follow-up due today"
    if "call: come by" in outcome and str(c.get("last_contacted") or "")[:10] == today.isoformat():
        score, why = max(score, 340), "Said come by on the phone today"
    if "come back" in outcome and (not due or due <= today):
        score, why = max(score, 260), why if score > 260 else "Said come back"
    if pid.startswith("spot-") and c.get("tenant"):
        score, why = max(score, 240), f"New tenant at your spot: {c['tenant']}"
    score += {"Qualified": 80, "Contacted": 40, "New lead": 20}.get(stage, 0)
    if pid.startswith(("ref-", "book-", "card-")):
        score += 30
        if why == "Open lead":
            why = {"ref-": "Referred by a customer", "book-": "Booked a visit", "card-": "Met them, have their card"}[pid[:pid.index("-") + 1]]
    if (c.get("lead_score") or 0) >= 80:
        score += 25
        if why == "Open lead":
            why = "Hot lead for your trade"
    if not c.get("last_contacted") and stage == "New lead":
        score += 10
    if (c.get("hours_today") or "").lower() == "closed" or (c.get("open_now") or "").lower().startswith(("closed today", "closed for the day")):
        score -= 400   # a wasted trip today, however good the lead: below every open stop
        why = "Closed now: knock another day"
    if start and _has_point(c):
        score -= min(int(miles(start, c) * 3), 60)   # a little nearer wins a tie; never outweighs a due follow-up
    return score, why


def fallback(cands: list[dict], n: int, today: date, start: dict | None) -> list[dict]:
    """Bookings first by time, then by score; within the same tier, nearer the last stop first."""
    scored = [(priority(c, today, start), c) for c in cands]
    scored = [(s, w, c) for (s, w), c in scored if s > -100]
    bookings = sorted([x for x in scored if x[2].get("booking_time")], key=lambda x: minutes(x[2]["booking_time"]))
    rest = sorted([x for x in scored if not x[2].get("booking_time")], key=lambda x: -x[0])[: max(n - len(bookings), 0)]
    out = [{"id": c["id"], "reason": w, "tier": "must"} for _, w, c in bookings]
    here = start
    tiers = [[x for x in rest if x[0] >= 240], [x for x in rest if 80 <= x[0] < 240], [x for x in rest if x[0] < 80]]
    for tier, label in zip(tiers, ("high", "normal", "normal")):
        left = list(tier)
        while left:
            if here and all(_has_point(x[2]) for x in left):
                left.sort(key=lambda x: miles(here, x[2]))
            s, w, c = left.pop(0)
            out.append({"id": c["id"], "reason": w, "tier": label})
            if _has_point(c):
                here = {"lat": c["lat"], "lon": c["lon"]}
    return out[:n]


PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "stops": {"type": "array", "items": {"type": "object", "properties": {
            "id": {"type": "string"},
            "reason": {"type": "string", "description": "Why this stop, in at most 12 plain words."},
            "tier": {"type": "string", "enum": ["must", "high", "normal"]},
        }, "required": ["id", "reason", "tier"], "additionalProperties": False}},
        "summary": {"type": "string", "description": "One sentence on how the day is planned."},
    },
    "required": ["stops", "summary"],
    "additionalProperties": False,
}
PLAN_SYSTEM = ("You plan a door-to-door sales rep's day of in-person visits to businesses. Choose the stops that matter most "
               "and order them, most important first, without making the rep zigzag: when two stops are about as important, "
               "put the nearer one (to the previous stop) first, and keep stops in the same town together. Rules: bookings are "
               "fixed appointments, include every one and place it so the rep arrives on time; overdue and due-today follow-ups "
               "and 'come back' doors come before cold new leads; qualified beats contacted beats new; never include anyone "
               "marked not interested. Respect opening hours: skip a business that's closed today or closed for the day, and order "
               "the day so each stop is open when the rep gets there (a restaurant is best between lunch and dinner). Use only the ids given. Reasons are short and concrete, for the rep, not for you.")


def ai_plan(cands: list[dict], n: int, today: date, now: str, start: dict | None) -> dict | None:
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return None
    try:
        import anthropic
    except ImportError:
        return None
    rows = []
    for c in cands:
        s, why = priority(c, today, start)
        if s <= -100:
            continue
        rows.append({"id": c["id"], "name": (c.get("name") or "")[:80], "type": (c.get("category") or "")[:60],
                     "address": (c.get("address") or "")[:120], "stage": c.get("stage") or "", "booking_time": c.get("booking_time"),
                     "follow_up": c.get("next_follow_up"), "last_outcome": c.get("outcome") or "", "calls": c.get("call_attempts") or 0,
                     "miles_from_start": round(miles(start, c), 1) if start and _has_point(c) else None,
                     "note": (c.get("note") or "")[:140], "hours_today": c.get("hours_today"), "open_now": c.get("open_now"),
                     "hint": why, "hint_score": s})
    rows.sort(key=lambda r: -r["hint_score"])
    rows = rows[:MAX_CANDIDATES]
    client = anthropic.Anthropic(timeout=60.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=4000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=PLAN_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": PLAN_SCHEMA}},
            messages=[{"role": "user", "content": json.dumps({
                "today": today.isoformat(), "now": now, "stops_wanted": n,
                "starting_point": "the rep's current location" if start else "unknown (no location shared)",
                "candidates": rows,
            })}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Route planner failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        return json.loads(raw)
    except ValueError:
        return None


def plan(cands: list[dict], n: int, today: date, now: datetime | None = None, start: dict | None = None,
         use_ai: bool = True) -> dict:
    """{stops: [{id, reason, tier}], summary, by: "ai" | "score"}. Every booking is kept; ids are checked."""
    n = max(1, min(n, 25))
    known = {c["id"]: c for c in cands}
    bookings = [c["id"] for c in cands if c.get("booking_time")]
    got = ai_plan(cands, n, today, (now or datetime.now()).strftime("%H:%M"), start) if use_ai else None
    if got:
        seen, stops = set(), []
        for s in got.get("stops") or []:
            sid = str(s.get("id"))
            if sid in known and sid not in seen and priority(known[sid], today)[0] > -100:
                seen.add(sid)
                stops.append({"id": sid, "reason": str(s.get("reason") or "")[:100], "tier": s.get("tier") if s.get("tier") in ("must", "high", "normal") else "normal"})
        for b in bookings:   # a booking the model dropped goes back in
            if b not in seen:
                stops.insert(0, {"id": b, "reason": priority(known[b], today)[1], "tier": "must"})
                seen.add(b)
        if len(stops) < min(n, len(known)):   # too few: top up from the score
            for s in fallback([c for c in cands if c["id"] not in seen], n - len(stops), today, start):
                stops.append(s)
        if stops:
            return {"stops": stops[: max(n, len(bookings))], "summary": str(got.get("summary") or "")[:300], "by": "ai"}
    stops = fallback(cands, max(n, len(bookings)), today, start)
    return {"stops": stops, "summary": "Bookings first, then overdue and due follow-ups, then your strongest leads, nearest first within each.",
            "by": "score"}
