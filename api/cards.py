"""Leads met at the door: read a business card from a photo (optional: needs ANTHROPIC_API_KEY; the photo isn't kept).

The rep snaps the card a manager handed them and FirstKnock fills in a lead: business, contact, phone, email,
website, address and hours. The lead itself is saved through the usual pipeline route (PUT /v1/pipeline/card-...),
so free-plan limits and everything else work the same as any other lead.
"""
from __future__ import annotations

import base64
import json
import logging
import re

from api.spots import ai_available

log = logging.getLogger("cards")

CARD_SCHEMA = {
    "type": "object",
    "properties": {
        "is_card": {"type": "boolean", "description": "False if the photo isn't a business card, flyer or storefront contact sign."},
        "business": {"type": "string", "description": "The business name as printed, or empty."},
        "person": {"type": "string", "description": "A person's name on the card, or empty."},
        "title": {"type": "string", "description": "That person's job title, or empty."},
        "phone": {"type": "string", "description": "The main phone number as printed, or empty."},
        "email": {"type": "string", "description": "An email address, or empty."},
        "website": {"type": "string", "description": "A website, without http://, or empty."},
        "address": {"type": "string", "description": "The street address with suite, city, state and ZIP as printed, or empty."},
        "hours": {"type": "string", "description": "Opening hours, short (e.g. 'Wed–Mon 11:30–2:45, 5:30–8:45; closed Tue'), or empty."},
        "kind": {"type": "string", "description": "What kind of business it is in two or three words (e.g. 'Indian restaurant', 'Dental office'), or empty."},
    },
    "required": ["is_card", "business", "person", "title", "phone", "email", "website", "address", "hours", "kind"],
    "additionalProperties": False,
}
CARD_SYSTEM = ("You read photos of business cards that a door-to-door sales rep was handed. Copy names, numbers, emails, "
               "websites and addresses exactly as printed; never guess anything that isn't visible, and leave a field empty "
               "when it isn't on the card. Keep the business name in Latin letters when the card has both.")


def clean(data: dict) -> dict:
    out = {k: str(data.get(k) or "").strip() for k in ("business", "person", "title", "phone", "email", "website", "address", "hours", "kind")}
    out["website"] = out["website"].removeprefix("https://").removeprefix("http://").rstrip("/")
    limits = {"address": 300, "hours": 160, "business": 200}
    return {k: v[:limits.get(k, 120)] for k, v in out.items()}


def read_card(image: bytes, media_type: str) -> dict | None:
    """The card's details, or None if AI isn't set up or it couldn't read a card."""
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
            system=CARD_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": CARD_SCHEMA}},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(image).decode()}},
                {"type": "text", "text": "Read this business card."},
            ]}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("Card reader failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("is_card"):
        return None
    out = clean(data)
    return out if out["business"] or out["person"] or out["phone"] else None


# --------------------------------------------------------------------------- #
# A whole list of leads from a photo or screenshot (a lead vendor's table, a printout)
# --------------------------------------------------------------------------- #
LIST_SCHEMA = {
    "type": "object",
    "properties": {
        "is_list": {"type": "boolean", "description": "False if the photo isn't a table or list of businesses."},
        "rows": {"type": "array", "items": {"type": "object", "properties": {
            "name": {"type": "string", "description": "The company or business name."},
            "address": {"type": "string", "description": "Street address with unit/suite, without the city."},
            "city": {"type": "string"},
            "zip": {"type": "string"},
            "phone": {"type": "string", "description": "Empty if missing or 'Not Available'."},
            "category": {"type": "string", "description": "The kind of business (industry / SIC description), or empty."},
            "contact": {"type": "string", "description": "A person's full name (e.g. the executive or owner), or empty."},
            "email": {"type": "string"},
            "website": {"type": "string"},
        }, "required": ["name", "address", "city", "zip", "phone", "category", "contact", "email", "website"], "additionalProperties": False}},
    },
    "required": ["is_list", "rows"],
    "additionalProperties": False,
}
LIST_SYSTEM = ("You read photos and screenshots of lead lists (tables of businesses) for a door-to-door sales rep. Return one "
               "row per business, top to bottom, copying names, addresses, cities, ZIP codes and phone numbers exactly as "
               "printed. Never invent or guess: if a cell is unreadable or says 'Not Available', leave it empty, and skip a "
               "row whose company name you can't read. Join first and last name columns into one contact name.")


def read_list(image: bytes, media_type: str) -> list[dict] | None:
    """The businesses in a photo of a list, or None if AI isn't set up or it isn't a list."""
    if not ai_available():
        return None
    try:
        import anthropic
    except ImportError:
        return None
    client = anthropic.Anthropic(timeout=90.0, max_retries=1)
    try:
        response = client.beta.messages.create(
            model="claude-opus-5-5",
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=LIST_SYSTEM,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": LIST_SCHEMA}},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(image).decode()}},
                {"type": "text", "text": "Read every business in this list."},
            ]}],
        )
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as exc:
        log.warning("List reader failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    raw = next((b.text for b in response.content if b.type == "text"), "")
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not data.get("is_list"):
        return None
    out = []
    for r in data.get("rows") or []:
        row = {k: str(r.get(k) or "").strip()[:200] for k in ("name", "address", "city", "zip", "phone", "category", "contact", "email", "website")}
        if re.fullmatch(r"(?i)n/?a|not available|none|-+", row["phone"]):
            row["phone"] = ""
        if row["name"]:
            out.append(row)
    return out[:150]
