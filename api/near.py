"""'Near me': turn the rep's location into a search area.

`nearby_cities` picks the cities around a point (for the Today feed and Trigger Leads, which search by city),
from the built-in city table first and OpenStreetMap places when the rep is somewhere the table doesn't cover.
`bbox_around` is the box Discover searches. Pure except the optional OpenStreetMap lookup the caller passes in.
"""
from __future__ import annotations

import math
from typing import Callable

MI_PER_DEG_LAT = 69.0


def miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Straight-line distance in miles."""
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def bbox_around(lat: float, lon: float, radius_mi: float) -> tuple[float, float, float, float]:
    """(south, west, north, east) of a square `radius_mi` out from the point."""
    dlat = radius_mi / MI_PER_DEG_LAT
    dlon = radius_mi / (MI_PER_DEG_LAT * max(0.2, math.cos(math.radians(lat))))
    return (round(lat - dlat, 5), round(lon - dlon, 5), round(lat + dlat, 5), round(lon + dlon, 5))


def _to_box(lat: float, lon: float, box: tuple[float, float, float, float]) -> float:
    """Miles from the point to the nearest edge of a city's box (0 when inside it)."""
    s, w, n, e = box
    return miles(lat, lon, min(max(lat, s), n), min(max(lon, w), e))


def nearby_cities(lat: float, lon: float, radius_mi: float, table: dict[str, tuple],
                  places: Callable[[float, float, float], list[dict]] | None = None, limit: int = 12) -> list[dict]:
    """Cities within `radius_mi`, nearest first: [{city, miles}]. The built-in table first; OpenStreetMap
    places (city/town) fill in when the table has fewer than three nearby."""
    found = {c: _to_box(lat, lon, box) for c, box in table.items()}
    out = {c: d for c, d in found.items() if d <= radius_mi}
    # City boxes overlap; between two that both contain the point, the one whose middle is closer wins.
    center = {c: miles(lat, lon, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2) for c, b in table.items() if c in out}
    if len(out) < 3 and places:
        for p in places(lat, lon, radius_mi):
            name = (p.get("name") or "").strip()
            if name and name not in out:
                out[name] = miles(lat, lon, p["lat"], p["lon"])
    ranked = sorted(out.items(), key=lambda kv: (kv[1], center.get(kv[0], kv[1])))[:limit]
    return [{"city": c, "miles": round(d, 1)} for c, d in ranked]


def places_query(lat: float, lon: float, radius_mi: float) -> str:
    meters = int(radius_mi * 1609.34)
    return f'[out:json][timeout:25];node[place~"^(city|town)$"](around:{meters},{lat},{lon});out tags;'


def parse_places(elements: list[dict]) -> list[dict]:
    return [{"name": (el.get("tags") or {}).get("name", ""), "lat": el["lat"], "lon": el["lon"]}
            for el in elements if el.get("lat") is not None and (el.get("tags") or {}).get("name")]
