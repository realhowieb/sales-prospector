"""Call ahead: find phone numbers (and posted opening hours) for leads, so the rep can call or text before knocking.

Two steps. First the map: OpenStreetMap businesses with a listed phone near the leads, matched by street address
and name (`match_osm`). Then, for what's still missing and when ANTHROPIC_API_KEY is set, Claude searches the web
for each business's own listed number (`web_lookup`). Every number is checked to look like a US phone number
before it's returned; nothing is guessed.
"""
from __future__ import annotations

import json
import logging
import os
import re
from difflib import SequenceMatcher

import trigger_leads
from api import near

log = logging.getLogger("phones")

WEB_BATCH = 10   # leads per web lookup
PHONE_RE = re.compile(r"^\+?1?[\s.\-]*\(?(\d{3})\)?[\s.\-]*(\d{3})[\s.\-]*(\d{4})$")


def tidy_phone(raw: str | None) -> str:
    """'+1-650-328-8840' / '(650) 328 8840' -> '(650) 328-8840'; anything that isn't a 10-digit US number -> ''."""
    m = PHONE_RE.match((raw or "").split(";")[0].strip())
    if not m or m.group(1)[0] in "01":
        return ""
    return f"({m.group(1)}) {m.group(2)}-{m.group(3)}"


def phone_query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    return (f"[out:json][timeout:60][bbox:{s},{w},{n},{e}];\n"
            'nwr["name"]["phone"]; out center tags;\n'
            'nwr["name"]["contact:phone"]; out center tags;\n'
            'nwr["name"]["opening_hours"]; out center tags;')


def bbox_for(leads: list[dict], pad: float = 0.004) -> tuple[float, float, float, float] | None:
    pts = [(l["lat"], l["lon"]) for l in leads if l.get("lat") is not None and l.get("lon") is not None]
    if not pts:
        return None
    s, n = min(p[0] for p in pts) - pad, max(p[0] for p in pts) + pad
    w, e = min(p[1] for p in pts) - pad, max(p[1] for p in pts) + pad
    return (s, w, n, e) if (n - s) * (e - w) <= 0.05 else None   # a spread-out list: skip the map step rather than ask for a huge area


def match_osm(leads: list[dict], elements: list[dict]) -> dict[str, dict]:
    """{lead id: {phone, hours, source: "map"}} for leads whose business is on the map with a phone or opening hours."""
    listings = []
    for el in elements:
        t = el.get("tags", {})
        phone = tidy_phone(t.get("phone") or t.get("contact:phone"))
        hours = (t.get("opening_hours") or "").strip()[:160]
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if (phone or hours) and t.get("name"):
            listings.append({"name": trigger_leads.norm_name(t["name"]), "phone": phone, "hours": hours, "lat": lat, "lon": lon,
                             "addr": trigger_leads.addr_key(" ".join(x for x in (t.get("addr:housenumber"), t.get("addr:street")) if x))})
    out: dict[str, dict] = {}
    for lead in leads:
        name = trigger_leads.norm_name(lead.get("name") or "")
        key = trigger_leads.addr_key((lead.get("address") or "").split(",")[0])
        best, score = None, 0.0
        for li in listings:
            sim = SequenceMatcher(None, name, li["name"]).ratio()
            same_addr = key and li["addr"] == key
            close = (lead.get("lat") is not None and li["lat"] is not None
                     and near.miles(lead["lat"], lead["lon"], li["lat"], li["lon"]) <= 0.12)
            s = sim + (0.4 if same_addr else 0) + (0.15 if close else 0)
            if (same_addr and sim >= 0.5) or (close and sim >= 0.8):
                if s > score:
                    best, score = li, s
        if best:
            out[lead["id"]] = {"phone": best["phone"], "hours": best["hours"], "source": "map"}
    return out


WEB_SYSTEM = ("You find the published phone number of small businesses for a sales rep who wants to call before visiting. "
              "For each business, search the web and use its own phone number as listed on its website, its Google or Yelp "
              "listing, or a chamber or city directory, and only when the listing matches the same business at the same "
              "address or city. Never guess or construct a number, and never return a number for a different location or a "
              "similarly named business: leave it empty instead. When you're done, reply with only this JSON and nothing "
              'else: {"results": [{"id": "<id as given>", "phone": "<number or empty>", "hours": "<opening hours as posted, short, '
              'e.g. Mo-Fr 09:00-17:00; Sa 10:00-14:00, or empty>", "source": "<where you found it>"}]}')


def _json_from(text: str) -> dict | None:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        return json.loads(text[start:end + 1])
    except ValueError:
        return None


def web_lookup(leads: list[dict]) -> dict[str, dict]:
    """{lead id: {phone, source: "web", where}} for up to WEB_BATCH leads, using Claude with web search."""
    if not leads or not os.environ.get("ANTHROPIC_API_KEY"):
        return {}
    try:
        import anthropic
    except ImportError:
        return {}
    batch = leads[:WEB_BATCH]
    ask = [{"id": l["id"], "business": l.get("name") or "", "address": l.get("address") or "", "city": l.get("city") or ""} for l in batch]
    messages = [{"role": "user", "content": "Find the phone number for each of these businesses:\n" + json.dumps(ask)}]
    client = anthropic.Anthropic(timeout=120.0, max_retries=1)
    response = None
    try:
        for _ in range(4):   # a long search can pause; send it back to continue (a few times at most)
            response = client.messages.create(
                model="claude-opus-5-5", max_tokens=6000, system=WEB_SYSTEM, messages=messages,
                tools=[{"type": "web_search_20260209", "name": "web_search", "max_uses": len(batch) * 2 + 2}],
            )
            if response.stop_reason != "pause_turn":
                break
            messages.append({"role": "assistant", "content": response.content})
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Phone web lookup failed: %s", exc)
        return {}
    if response is None or response.stop_reason == "refusal":
        return {}
    text = "".join(b.text for b in response.content if b.type == "text")
    data = _json_from(text) or {}
    wanted = {l["id"] for l in batch}
    out = {}
    for r in data.get("results") or []:
        phone = tidy_phone(str(r.get("phone") or ""))
        hours = str(r.get("hours") or "").strip()[:160]
        rid = str(r.get("id") or "")
        if (phone or hours) and rid in wanted:
            out[rid] = {"phone": phone, "hours": hours, "source": "web", "where": str(r.get("source") or "")[:120]}
    return out
