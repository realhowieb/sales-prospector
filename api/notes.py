"""Quick notes after a door or a call (optional: needs ANTHROPIC_API_KEY; nothing said is kept beyond the note saved).

The rep says what happened in their own words ("talked to Maria the owner, she uses Square, come back Tuesday
morning with pricing") and gets back a clean one-line note, the four things worth remembering for next time,
and the follow-up date. The note itself is saved through the usual pipeline route.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date, timedelta

from api.spots import ai_available

log = logging.getLogger("notes")

FIELDS = ("ask_for", "best_time", "using_now", "next_step")
NOTE_SCHEMA = {
    "type": "object",
    "properties": {
        "ask_for": {"type": "string", "description": "Who to ask for next time: name and role if said (e.g. 'Maria, owner'), or empty."},
        "best_time": {"type": "string", "description": "Best time to come back or reach them (e.g. 'Tue mornings', 'after 2pm'), or empty."},
        "using_now": {"type": "string", "description": "What they use now: the current provider, product or vendor, or empty."},
        "next_step": {"type": "string", "description": "The agreed next step, short (e.g. 'Bring pricing'), or empty."},
        "follow_up": {"type": "string", "description": "The follow-up date as YYYY-MM-DD if a day or timeframe was said, or empty."},
        "note": {"type": "string", "description": "One or two short sentences a rep would write in a CRM, in plain words, or empty."},
    },
    "required": [*FIELDS, "follow_up", "note"],
    "additionalProperties": False,
}
NOTE_SYSTEM = ("You turn what a door-to-door sales rep said after a visit or a call into a tidy CRM note. Keep only what they "
               "said: never invent names, products, prices or dates. Keep it short and plain, no filler or sales jargon. "
               "Work out follow-up dates from today's date (e.g. 'next Tuesday', 'in two weeks', 'end of the month'); "
               "leave the date empty when no day or timeframe was said.")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def clean(data: dict, today: date) -> dict:
    out = {k: " ".join(str(data.get(k) or "").split())[:120] for k in FIELDS}
    out["note"] = " ".join(str(data.get("note") or "").split())[:500]
    when = str(data.get("follow_up") or "").strip()
    try:
        ok = DATE_RE.match(when) and today <= date.fromisoformat(when) <= today + timedelta(days=366)
    except ValueError:
        ok = False
    out["follow_up"] = when if ok else ""
    return out


def tidy(text: str, business: str, today: date, known: dict | None = None) -> dict | None:
    """The tidy note, or None if AI isn't set up or nothing usable came back."""
    if not ai_available():
        return None
    try:
        import anthropic
    except ImportError:
        return None
    filled = "; ".join(f"{k.replace('_', ' ')}: {v}" for k, v in (known or {}).items() if k in FIELDS and v)
    ask = (f"Today is {today.isoformat()} ({today.strftime('%A')}). Business: {business or 'unknown'}.\n"
           + (f"Already noted: {filled}.\n" if filled else "")
           + f"What the rep said:\n{text}")
    client = anthropic.Anthropic(timeout=30.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=1500,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=NOTE_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": NOTE_SCHEMA}},
            messages=[{"role": "user", "content": ask}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Note writer failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        out = clean(json.loads(raw), today)
    except ValueError:
        return None
    return out if any(out.values()) else None
