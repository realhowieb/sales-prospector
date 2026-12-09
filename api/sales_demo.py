"""The hsfinest.com instant demo and sales chat (no sign-in).

A visitor types what they sell and where; they see real businesses there with a door opener each and a short
walking route, then a nudge to the free trial. The chat answers questions about the HS Finest sales apps and
points people to the right plan. Both are rate limited per visitor and per day (see main.py).
"""
from __future__ import annotations

import logging

import trades
from api import near as near_mod
from api.spots import ai_available

log = logging.getLogger("sales_demo")

# Which Discover categories suit each kind of business a trade sells to (best fits first).
BUCKET_CATEGORY = {"food": "Restaurant & Café", "retail": "Retail Boutique", "office": "Professional Svcs",
                   "medical": "Medical & Dental", "fitness": "Fitness & Gym", "lab": "Professional Svcs"}
SHOW = 10
ROUTE_STOPS = 5


def categories_for(trade: str) -> list[str]:
    fit = trades.get(trade)["fit"]
    out: list[str] = []
    for bucket in sorted(fit, key=lambda b: -fit[b]):
        cat = BUCKET_CATEGORY.get(bucket)
        if cat and cat not in out:
            out.append(cat)
    return out[:3]


def located(r: dict) -> bool:
    return r.get("lat") is not None and r.get("lon") is not None


def walking_route(rows: list[dict], n: int = ROUTE_STOPS) -> tuple[list[dict], float]:
    """The first n located leads, nearest-next from the best one: what a morning's knocking looks like."""
    left = [r for r in rows if located(r)]
    if not left:
        return [], 0.0
    route, total = [left.pop(0)], 0.0
    while left and len(route) < n:
        here = route[-1]
        d, nxt = min(((near_mod.miles(float(here["lat"]), float(here["lon"]), float(r["lat"]), float(r["lon"])), r) for r in left),
                     key=lambda x: x[0])
        left.remove(nxt)
        route.append(nxt)
        total += d
    return route, round(total, 1)


def shape(rows: list[dict], trade: str) -> dict:
    t = trades.get(trade)
    leads = []
    for r in rows[:SHOW]:
        bucket = trades.bucket_of_text(f"{r.get('category', '')} {r.get('name', '')}")
        leads.append({"id": r.get("id"), "name": r.get("name") or "", "category": r.get("category") or "",
                      "address": r.get("address") or "", "lat": r.get("lat"), "lon": r.get("lon"),
                      "pitch": t["pitch"].get(bucket, t["pitch"].get("other", "")),
                      "opener": trades.opener(trade, bucket, established=True)})
    route, miles = walking_route(leads)
    return {"leads": leads, "route": [r["id"] for r in route], "route_miles": miles}


# --------------------------------------------------------------------------- #
# The sales chat
# --------------------------------------------------------------------------- #
CHAT_SYSTEM = """You are the HS Finest assistant on hsfinest.com. You help door-to-door and field sales reps, and their \
managers, decide whether the HS Finest sales apps fit them, and you guide them to start. Be warm, direct and brief: \
2 to 4 short sentences, plain words, no lists unless asked, no hype. Never invent features, prices, integrations or \
customers that aren't below. If you don't know, say so and suggest trying it free.

The apps (one HS Finest sign-in for all):
- FirstKnock (firstknock.hsfinest.com): leads for reps who sell to businesses. Finds businesses that are opening, \
moving or building out (permits, liquor licenses, local news, new on the map) and any business by area and type. \
A door opener for each lead, Plan my day (AI orders the most important stops first), saved knock routes that work \
offline, Call ahead (finds phone numbers, text or email ahead), My Pipeline (stages, follow-ups, notes with voice \
dictation, business-card scanning, import lead lists from a spreadsheet or a photo), referrals and booking links.
- Closer: write a quote and have the customer sign it on your phone; signing marks the lead Won.
- Payday: commission tracking, payout rules, a paycheck audit.
- Miles: mileage, expenses and tolls.
- Crew: for sales managers: team leaderboards (doors knocked, wins), contests, who's working which territory.
Trades it's set up for: security and low-voltage, solar and energy, HVAC, commercial cleaning, IT/telecom/internet, \
POS and payments, business insurance, office furniture. It works for most B2B field sales; it's not built for \
selling to homeowners.

Pricing:
- Free: FirstKnock with 10 leads per search and up to 25 leads in the pipeline; Payday free tier.
- HS Finest Sales Pro: $29 a month or $290 a year, everything unlocked for one rep (FirstKnock Pro, Payday Pro and \
the AI tools). First-time subscribers get a 7-day free trial.
- HS Finest Sales Team (managers): $25 per rep per month ($250/year), the manager's seat is free, every rep on the \
team gets Sales Pro included, and teams of up to 3 reps are free.

When it fits, end with one clear next step: a rep should start the 7-day free trial; a manager with a team should \
start Crew (free up to 3 reps). Don't push if they say no. Don't discuss topics unrelated to these apps or field \
sales; steer back politely."""

MAX_TURNS = 12


def chat(messages: list[dict], context: str = "") -> str | None:
    if not ai_available():
        return None
    try:
        import anthropic
    except ImportError:
        return None
    turns = [{"role": m["role"], "content": m["content"][:1500]} for m in messages[-MAX_TURNS:]]
    while turns and turns[0]["role"] != "user":
        turns.pop(0)
    if not turns or turns[-1]["role"] != "user":
        return None
    system = CHAT_SYSTEM + (f"\n\nWhat the visitor just tried in the demo: {context[:300]}" if context else "")
    client = anthropic.Anthropic(timeout=30.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=700,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=system,
            output_config={"effort": "low"},
            messages=turns,
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Sales chat failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    text = "".join(b.text for b in response.content if b.type == "text").strip()
    return text or None
