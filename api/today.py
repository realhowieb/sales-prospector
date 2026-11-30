"""FirstKnock's Today feed: every trigger lead sorted into Opening, Moving or Building out, with how far along
it is (permit filed → under construction → inspections → opening) and a rough opening window.

The four lead sources (permits, liquor licenses, news, new on the map) keep their own loaders; `classify`
turns one row into a feed item. The stage and window are estimates from public records: a tenant build-out
usually opens 3-6 months after its permit is filed, a Use & Occupancy certificate means weeks, and so on.
Everything here is pure so it can be tested without the network.
"""
from __future__ import annotations

import hashlib
import re
from datetime import date, timedelta

GROUPS = {"opening": "Opening", "moving": "Moving", "building": "Building out"}
SOURCE_LABEL = {"permits": "Building permit", "licenses": "Liquor license", "news": "In the news", "map": "New on the map"}
STEPS = ["Permit filed", "Under construction", "Inspections", "Opening"]

SQFT = re.compile(r"(\d{1,3}(?:,\d{3})+|\d{3,6})\s*(?:-\s*)?(?:sq\.?\s*f(?:ee)?t\.?|sf\b|s\.f\.|square[- ]f(?:ee|oo)t)", re.I)
FILED = re.compile(r"appl|submit|intake|plan ?check|review|pending|received|accepted|filed", re.I)
ISSUED = re.compile(r"issued|active|approved|permit ready|ready to issue|construction", re.I)
INSPECT = re.compile(r"inspect|final|complete|closed", re.I)
FINISHED = re.compile(r"^\s*(finaled|final|closed|complete[d]?)(\s*/\s*closed)?\s*$", re.I)  # work done: they've moved in

# Months from the permit's filing date to opening, (earliest, latest), by kind of work.
PERMIT_WINDOWS = {"Build-out (TI)": (3, 6), "New building": (9, 18), "Remodel": (1, 4)}


def news_id(link: str) -> str:
    """The same id the website gives a news lead (djb2 of the link, base 36), so the pipeline sees one lead."""
    h = 5381
    for ch in link:
        for unit in _utf16_units(ch):  # JavaScript's charCodeAt works on UTF-16 units
            h = ((h << 5) + h + unit) & 0xFFFFFFFF
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while True:
        h, r = divmod(h, 36)
        out = digits[r] + out
        if not h:
            return f"news-{out}"


def _utf16_units(ch: str) -> list[int]:
    cp = ord(ch)
    if cp < 0x10000:
        return [cp]
    cp -= 0x10000
    return [0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF)]


def sqft(*texts) -> int | None:
    for t in texts:
        m = SQFT.search(str(t or ""))
        if m:
            n = int(m.group(1).replace(",", ""))
            if 100 <= n <= 2_000_000:
                return n
    return None


def _d(v) -> date | None:
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _months(d: date, n: float) -> date:
    return d + timedelta(days=round(30.4 * n))


def _month_label(d: date) -> str:
    return f"{d:%b %Y}"


def window_label(earliest: date, latest: date, today: date) -> str:
    """'Opens ~Feb–Apr 2027' / 'Opening any day now' / 'Should be open now'."""
    if latest < today:
        return "Should be open by now"
    if earliest <= today:
        return "Opening any day now"
    if (earliest.year, earliest.month) == (latest.year, latest.month):
        return f"Opens ~{_month_label(earliest)}"
    if earliest.year == latest.year:
        return f"Opens ~{earliest:%b}–{latest:%b %Y}"
    return f"Opens ~{_month_label(earliest)}–{_month_label(latest)}"


def permit_stage(signal: str, status: str, filed: date, today: date) -> tuple[int, str]:
    """(step 1-4, label). Step: 1 permit filed, 2 under construction, 3 inspections, 4 opening."""
    if signal.startswith("Move-in"):
        return 4, "Move-in permit (U&O)"
    if status and INSPECT.search(status):
        return 3, "Final inspections"
    if status and ISSUED.search(status) and not FILED.search(status):
        return 2, "Under construction"
    if status and FILED.search(status):
        return 1, "Permit filed"
    age = (today - filed).days  # no usable status: go by how long ago it was filed
    return (1, "Permit filed") if age < 30 else (2, "Under construction (likely)") if age < 120 else (3, "Inspections (likely)")


def classify(source: str, row: dict, today: date) -> dict | None:
    """One lead row from a source -> a feed item, or None if it doesn't belong in the feed."""
    if row.get("Chain") or row.get("Note") == "Chain":
        return None
    item = {"source": source, "source_label": SOURCE_LABEL[source], "score": int(row.get("Score") or 0),
            "pitch": row.get("Pitch") or "", "opener": row.get("Opener") or "", "step": None, "opens": "",
            "sqft": None, "ask_for": "", "contractor": "", "value": None, "phone": row.get("Phone") or "",
            "lat": row.get("lat"), "lon": row.get("lon")}
    city = row.get("City") or ""
    addr = row.get("Address") or ""
    item["address"] = ", ".join(x for x in (addr, city) if x)
    item["city"] = city

    if source == "permits":
        if FINISHED.match(row.get("Status") or ""):
            return None
        signal = row.get("Signal") or ""
        filed = _d(row.get("Opened")) or today
        step, stage = permit_stage(signal, row.get("Status") or "", filed, today)
        if signal.startswith("Move-in"):
            earliest, latest = filed, filed + timedelta(days=45)
        else:
            lo, hi = PERMIT_WINDOWS.get(signal, (2, 6))
            earliest, latest = _months(filed, lo), _months(filed, hi)
            if step == 3:  # inspections: weeks, whatever the filing date says
                earliest, latest = max(today, earliest - timedelta(days=60)), max(today + timedelta(days=45), latest - timedelta(days=60))
        item.update({
            "id": f"permit-{row.get('Permit #')}", "group": "opening" if step == 4 else "building",
            "name": row.get("Business") or addr or "Commercial space", "date": filed.isoformat(), "date_label": "Filed",
            "step": step, "stage": stage, "opens": window_label(earliest, latest, today),
            "sqft": sqft(row.get("Description")), "contractor": row.get("Contractor") or "", "value": row.get("Value"),
            "detail": (row.get("Description") or "")[:220], "category": signal, "link": row.get("Map") or "",
            "status": row.get("Status") or "",
        })
        item["note"] = " · ".join(x for x in (f"{signal} filed {filed}", item["address"], row.get("Contractor") and
                                             f"Contractor: {row['Contractor']}", f"Permit {row.get('Permit #')}",
                                             item["detail"][:200]) if x)
        return item

    if source == "licenses":
        pending = str(row.get("Trigger") or "").startswith("Pending")
        licensed = _d(row.get("Licensed"))
        item.update({
            "id": f"abc-{row.get('ABC file #')}", "group": "opening", "name": row.get("Business") or "New license",
            "date": licensed.isoformat() if licensed else None, "date_label": "Licensed" if licensed else "",
            "step": 3 if pending else 4,
            "stage": "Liquor license pending" if pending else "Just licensed",
            # ABC usually takes 45-90 days to approve an application; a new license means open (or new owners) now.
            "opens": "Opens in ~1–3 months" if pending else "Just opened or new owners",
            "ask_for": row.get("Person to ask for") or row.get("Owner") or "",
            "detail": " · ".join(x for x in (row.get("Type"), row.get("Trigger")) if x),
            "category": row.get("Type") or "Liquor license", "link": row.get("ABC record") or "",
        })
        item["note"] = " · ".join(x for x in (row.get("Trigger"), item["address"], item["ask_for"] and
                                             f"Owner: {item['ask_for']}") if x)
        return item

    if source == "news":
        signal = row.get("Signal") or ""
        group = "opening" if signal == "Opening" else "moving"
        link = row.get("Link") or ""
        item.update({
            "id": news_id(link), "group": group, "name": (row.get("Headline") or "News")[:120],
            "date": row.get("Date"), "date_label": "Published", "stage": signal or "In the news",
            "sqft": sqft(row.get("Headline")), "detail": row.get("Source") or "", "category": signal,
            "link": link, "address": city,
        })
        item["note"] = f"{signal} · {city} · {row.get('Date')} · {link}"
        return item

    if source == "map":
        added = _d(row.get("Added"))
        item.update({
            "id": f"osm-{row.get('OSM id')}", "group": "opening", "name": row.get("Business") or "New business",
            "date": added.isoformat() if added else None, "date_label": "Added", "step": 4, "stage": "Just opened",
            "opens": "Open now", "detail": row.get("Kind") or "", "category": row.get("Kind") or "New business",
            "link": row.get("Map") or "",
        })
        item["note"] = " · ".join(x for x in (f"New on map {row.get('Added')}", item["address"], row.get("Phone")) if x)
        return item
    return None


def feed(source: str, rows: list[dict], today: date) -> list[dict]:
    """Feed items for one source, newest first (then best score)."""
    items = [i for r in rows if (i := classify(source, r, today))]
    for i in items:
        i["key"] = fingerprint(i)
    return sorted(items, key=lambda i: (i.get("date") or "", i["score"]), reverse=True)


def fingerprint(item: dict) -> str:
    """Short stable key for 'new since you last looked' (id plus stage, so a lead moving to a new stage resurfaces)."""
    return hashlib.sha1(f"{item['id']}|{item.get('step')}".encode()).hexdigest()[:12]
