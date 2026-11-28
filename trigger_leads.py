"""Trigger leads: businesses that are opening, changing owners, or just opened.

Source: the California ABC (liquor board) daily license file — public, no key. A pending
application means a restaurant, bar, store or hotel is building out or changing hands, which is
when owners buy alarms, cameras, access control and other services.

Contact enrichment (optional): match leads to OpenStreetMap listings, then read each business's
own website for an email / phone. Pure functions here; the Streamlit UI lives in app.py.
"""
from __future__ import annotations

import csv
import io
import re
import urllib.parse
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from difflib import SequenceMatcher

ABC_EXPORT_URL = "https://www.abc.ca.gov/wp-content/uploads/DailyExport-CSV.zip"
ABC_RECORD_URL = "https://www.abc.ca.gov/licensing/license-lookup/single-license/?RPTTYPE=12&LICENSE={}"

# ABC license type -> (what it is, fit points 0-40, what to pitch)
LICENSE_TYPES = {
    "47": ("Full restaurant w/ bar", 40, "CCTV, burglar alarm, after-hours monitoring"),
    "41": ("Restaurant (beer & wine)", 35, "CCTV, burglar alarm"),
    "48": ("Bar / nightclub", 40, "CCTV inside + entrance, alarm, panic"),
    "21": ("Liquor store / market", 40, "CCTV, alarm, panic"),
    "20": ("Market / convenience (beer & wine)", 35, "CCTV, alarm"),
    "23": ("Brewery / brewpub", 35, "CCTV, alarm, access"),
    "70": ("Hotel", 40, "Card access, CCTV"),
    "02": ("Winery", 30, "Alarm, CCTV"),
    "42": ("Wine bar / tasting", 35, "CCTV, alarm"),
    "40": ("Beer bar", 35, "CCTV, alarm"),
    "57": ("Special on-sale (club/venue)", 30, "CCTV, access"),
    "51": ("Private club", 30, "Card access, CCTV"),
    "52": ("Veterans club", 25, "Alarm, CCTV"),
    "58": ("Caterer", 20, "Alarm"),
    "86": ("Tasting room", 30, "Alarm, CCTV"),
    "17": ("Beer & wine wholesaler", 30, "Alarm, CCTV, access"),
    "09": ("Beer & wine importer", 25, "Alarm"),
}
SKIP_TYPES = {"77", "66", "68", "03", "12", "14", "22", "28", "79", "80", "84", "85"}  # event permits, brokers…

CHAINS = re.compile(
    r"safeway|hilton|marriott|residence inn|applebee|p ?f chang|grocery outlet|cardenas|whole foods|"
    r"trader joe|\bcvs\b|walgreens|7-eleven|seven eleven|\btarget\b|costco|chevron|\bshell\b|\barco\b|valero|"
    r"rite aid|bevmo|total wine|sprouts|lucky|nob hill|starbucks|chipotle|olive garden|cheesecake|hyatt|"
    r"sheraton|westin|homewood|hampton|courtyard|holiday inn|cinemark|\bamc\b|in-n-out|shake shack|mcdonald|panda express|subway|"
    r"jamba|peet.?s|philz|blue bottle|boba guys|sweetgreen|cava\b|panera|five guys|ups store|fedex|verizon|t-mobile|"
    r"at&t|bank of america|wells fargo|chase\b|citibank|el pollo loco|taco bell|burger king|wendy.?s|"
    r"domino.?s|pizza hut|\bkfc\b|popeyes|dunkin|jersey mike|chick-fil-a",
    re.I,
)
ENTITY = re.compile(
    r"\b(llc|inc|incorporated|corp|corporation|co|company|lp|llp|l-pship|ltd|group|holdings|partners|"
    r"trust|enterprises?|ventures?|restaurants?|hospitality|foods?|market|hotel|management|the)\b|&",
    re.I,
)

PRESET_TERRITORIES = {
    "Peninsula (Belmont → Mountain View)": ["Belmont", "San Carlos", "Redwood City", "Menlo Park", "Atherton",
                                            "East Palo Alto", "Palo Alto", "Stanford", "Mountain View",
                                            "Los Altos", "Los Altos Hills", "Portola Valley", "Woodside"],
    "San Francisco": ["San Francisco"],
    "San Jose / South Bay": ["San Jose", "Santa Clara", "Sunnyvale", "Cupertino", "Campbell", "Milpitas",
                             "Los Gatos", "Saratoga"],
    "East Bay": ["Oakland", "Berkeley", "Emeryville", "Alameda", "San Leandro", "Hayward", "Fremont",
                 "Walnut Creek", "Concord", "Pleasanton", "Dublin", "Livermore", "San Ramon"],
    "Los Angeles": ["Los Angeles", "Santa Monica", "Beverly Hills", "West Hollywood", "Culver City",
                    "Pasadena", "Burbank", "Glendale", "Long Beach"],
    "San Diego": ["San Diego", "La Jolla", "Chula Vista", "Oceanside", "Carlsbad", "Escondido", "El Cajon"],
    "Sacramento": ["Sacramento", "Elk Grove", "Roseville", "Folsom", "Rancho Cordova", "Citrus Heights"],
}

# (south, west, north, east) for every preset city, from OpenStreetMap city boundaries. Kept in code so preset
# territories never depend on Nominatim, which often refuses cloud servers.
CITY_BBOXES: dict[str, tuple[float, float, float, float]] = {
    "Alameda": (37.7082, -122.3397, 37.8, -122.224),
    "Atherton": (37.4241, -122.2337, 37.4766, -122.168),
    "Belmont": (37.4971, -122.3289, 37.534, -122.2611),
    "Berkeley": (37.8357, -122.3687, 37.9067, -122.2342),
    "Beverly Hills": (34.0527, -118.4271, 34.1125, -118.3715),
    "Burbank": (34.1427, -118.3702, 34.2217, -118.28),
    "Campbell": (37.2544, -121.992, 37.307, -121.918),
    "Carlsbad": (33.0601, -117.4096, 33.1826, -117.2159),
    "Chula Vista": (32.578, -117.124, 32.6856, -116.9277),
    "Citrus Heights": (38.6635, -121.332, 38.7228, -121.2427),
    "Concord": (37.9239, -122.0646, 38.0227, -121.9328),
    "Culver City": (33.9769, -118.4484, 34.0351, -118.3696),
    "Cupertino": (37.2785, -122.0911, 37.3403, -121.9958),
    "Dublin": (37.6978, -121.9878, 37.7451, -121.8324),
    "East Palo Alto": (37.4518, -122.1563, 37.4839, -122.1149),
    "El Cajon": (32.7675, -117.0112, 32.831, -116.8958),
    "Elk Grove": (38.3617, -121.4884, 38.4527, -121.269),
    "Emeryville": (37.8271, -122.3302, 37.85, -122.2756),
    "Escondido": (33.0577, -117.1461, 33.2116, -116.9939),
    "Folsom": (38.6104, -121.2101, 38.7174, -121.0791),
    "Fremont": (37.4539, -122.1504, 37.6066, -121.8701),
    "Glendale": (34.1188, -118.3079, 34.2672, -118.1817),
    "Hayward": (37.5475, -122.2175, 37.6899, -121.9204),
    "La Jolla": (32.8056, -117.2823, 32.8861, -117.2265),
    "Livermore": (37.6286, -121.8481, 37.7322, -121.6966),
    "Long Beach": (33.6906, -118.249, 33.8856, -118.0633),
    "Los Altos": (37.3297, -122.1297, 37.4066, -122.062),
    "Los Altos Hills": (37.3366, -122.1718, 37.3992, -122.0947),
    "Los Angeles": (33.6595, -118.6682, 34.3373, -118.1553),
    "Los Gatos": (37.1992, -121.9971, 37.2653, -121.9055),
    "Menlo Park": (37.4169, -122.2284, 37.533, -122.0818),
    "Milpitas": (37.3964, -121.9315, 37.4667, -121.8377),
    "Mountain View": (37.3542, -122.1176, 37.4711, -122.045),
    "Oakland": (37.6301, -122.3559, 37.8854, -122.1144),
    "Oceanside": (33.1326, -117.4398, 33.3, -117.2379),
    "Palo Alto": (37.2877, -122.2027, 37.4779, -122.0711),
    "Pasadena": (34.1172, -118.1982, 34.2516, -118.0656),
    "Pleasanton": (37.6201, -121.955, 37.703, -121.7989),
    "Portola Valley": (37.3383, -122.2541, 37.4012, -122.1898),
    "Rancho Cordova": (38.5019, -121.3365, 38.6334, -121.1849),
    "Redwood City": (37.43, -122.3, 37.56, -122.17),
    "Roseville": (38.7164, -121.4467, 38.8244, -121.1842),
    "Sacramento": (38.4377, -121.5601, 38.6855, -121.3627),
    "San Carlos": (37.4748, -122.3026, 37.5213, -122.2384),
    "San Diego": (32.5348, -117.3098, 33.1142, -116.9057),
    "San Francisco": (37.6403, -123.1738, 37.9297, -122.2815),
    "San Jose": (37.1232, -122.0462, 37.4691, -121.5858),
    "San Leandro": (37.6674, -122.2101, 37.7428, -122.1226),
    "San Ramon": (37.7212, -122.0045, 37.7951, -121.8769),
    "Santa Clara": (37.323, -122.0049, 37.4185, -121.9297),
    "Santa Monica": (33.9667, -118.5535, 34.0506, -118.4435),
    "Saratoga": (37.2373, -122.0687, 37.2964, -121.9895),
    "Stanford": (37.4063, -122.1915, 37.4469, -122.1495),
    "Sunnyvale": (37.3302, -122.0652, 37.4637, -121.9825),
    "Walnut Creek": (37.8425, -122.1001, 37.9463, -121.9806),
    "West Hollywood": (34.0764, -118.3959, 34.0981, -118.3434),
    "Woodside": (37.3719, -122.3034, 37.461, -122.2233),
}


# --------------------------------------------------------------------------- #
# ABC file
# --------------------------------------------------------------------------- #
def download_abc_csv(session, user_agent: str, timeout: int = 180) -> str:
    """Download the ABC daily export (zip) and return the CSV text."""
    r = session.get(ABC_EXPORT_URL, headers={"User-Agent": user_agent}, timeout=timeout)
    r.raise_for_status()
    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
        name = next(n for n in zf.namelist() if n.lower().endswith(".csv"))
        return zf.read(name).decode("utf-8-sig", "ignore")


def parse_date(value: str) -> date | None:
    value = (value or "").strip()
    for fmt in ("%d-%b-%Y", "%m/%d/%Y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            pass
    return None


def person_from_owner(owner: str) -> str:
    """ABC lists individuals as 'Last  First Middle'. Return 'First Middle Last' or ''."""
    owner = (owner or "").strip()
    parts = [p.strip() for p in owner.split("  ") if p.strip()]
    if not owner or ENTITY.search(owner) or len(parts) != 2:
        return ""
    return f"{parts[1]} {parts[0]}".title()


def abc_record_url(file_number: str) -> str:
    return ABC_RECORD_URL.format((file_number or "").strip().lstrip("0"))


def _clean(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").strip())


def parse_abc(csv_text: str, cities: list[str], today: date | None = None, issued_days: int = 180) -> list[dict]:
    """Leads in the given cities: pending applications + licenses first issued in the last `issued_days`."""
    today = today or date.today()
    want = {c.strip().upper() for c in cities if c.strip()}
    lines = csv_text.splitlines()
    if lines and lines[0].lstrip('"').startswith("Updated"):
        lines = lines[1:]
    reader = csv.DictReader(lines)
    reader.fieldnames = [f.strip() for f in (reader.fieldnames or [])]
    leads: dict[str, dict] = {}
    for r in reader:
        r = {k: (v or "") for k, v in r.items() if k}
        city = r.get("Prem City", "").strip().upper()
        if city not in want:
            continue
        lt = r.get("License Type", "").strip()
        if lt in SKIP_TYPES:
            continue
        status, kind = r.get("Type Status", "").strip(), r.get("Lic or App", "").strip()
        issued = parse_date(r.get("Type Orig Iss Date", ""))
        if kind == "APP":
            trigger = "Pending license — opening soon or new owner"
        elif kind == "LIC" and status == "ACTIVE" and issued and 0 <= (today - issued).days <= issued_days:
            trigger = f"Licensed {issued:%b %d, %Y} — just opened / new owner"
        else:
            continue
        what, pts, pitch = LICENSE_TYPES.get(lt, (f"ABC type {lt}", 20, "Alarm, CCTV"))
        key = r.get("File Number", "").strip()
        if key in leads:  # one premises can hold several license types; keep the best fit
            if pts > leads[key]["_fit"]:
                leads[key].update({"Type": what, "Pitch": pitch, "_fit": pts})
            continue
        owner = _clean(r.get("Primary Name", ""))
        dba = _clean(r.get("DBA Name", "")) or owner
        entity = bool(re.search(r"\b(llc|inc|corp|lp|company)\b", owner, re.I))
        addr = " ".join(_clean(r.get(k, "")) for k in ("Prem Addr 1", "Prem Addr 2") if _clean(r.get(k, "")))
        leads[key] = {
            "Business": dba.title(),
            "Owner": owner.title(),
            "Person to ask for": person_from_owner(r.get("Primary Name", "")),  # needs the raw double spaces
            "City": city.title(),
            "Address": addr.title(),
            "ZIP": r.get("Prem Zip", "").strip()[:5],
            "Type": what,
            "Trigger": trigger,
            "Pitch": pitch,
            "Licensed": issued,
            "ABC file #": key,
            "ABC record": abc_record_url(key),
            "Owner mailing address": ", ".join(
                _clean(r.get(k, "")) for k in ("Mail Addr 1", "Mail City") if _clean(r.get(k, ""))).title(),
            "_fit": pts,
            "_pending": kind == "APP",
            "_in_review": status == "PEND",
            "_entity": entity,
        }
    out = []
    for lead in leads.values():
        score = lead["_fit"] + (35 if lead["_pending"] else 25) + (15 if lead["_entity"] else 5) \
            + (10 if lead["_in_review"] else 0)
        chain = bool(CHAINS.search(f"{lead['Business']} {lead['Owner']}"))
        if chain:
            score -= 50
            lead["Type"] += " (chain — national account)"
        lead["Score"] = max(0, min(100, score))
        lead["Chain"] = chain
        for k in ("_fit", "_pending", "_in_review", "_entity"):
            lead.pop(k)
        out.append(lead)
    return sorted(out, key=lambda x: x["Score"], reverse=True)


# --------------------------------------------------------------------------- #
# Contact enrichment
# --------------------------------------------------------------------------- #
STOP = {"llc", "inc", "corp", "co", "the", "and", "restaurant", "cafe", "bar", "kitchen", "dba", "lp", "ltd", "of"}
STREET_ABBR = {"street": "st", "avenue": "ave", "av": "ave", "boulevard": "blvd", "road": "rd", "drive": "dr",
               "lane": "ln", "court": "ct", "place": "pl", "west": "w", "east": "e", "north": "n", "south": "s",
               "first": "1st", "second": "2nd", "third": "3rd"}
STREET_TYPES = {"st", "ave", "blvd", "rd", "dr", "ln", "ct", "pl", "way"}


def norm_name(s: str) -> str:
    return " ".join(w for w in re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split() if w not in STOP)


def addr_key(s: str) -> tuple[str, str] | None:
    words = re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split()
    if not words or not re.match(r"^\d+", words[0]):
        return None
    num = re.match(r"^\d+", words[0]).group()
    rest = [STREET_ABBR.get(w, w) for w in words[1:] if w not in ("ste", "suite", "unit", "apt")]
    rest = [w for w in rest if w not in STREET_TYPES] or rest
    return num, (rest[0] if rest else "")


def osm_contact_query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    box = f"[bbox:{s},{w},{n},{e}]"
    return (f"[out:json][timeout:90]{box};\n"
            'nwr["name"]["shop"]; out center tags;\n'
            'nwr["name"]["amenity"~"^(restaurant|cafe|bar|pub|fast_food|bank|pharmacy|cinema|ice_cream|nightclub)$"];'
            " out center tags;\n"
            'nwr["name"]["tourism"="hotel"]; out center tags;')


CONTACT_MIRRORS = [
    ("https://overpass-api.de/api/interpreter", 45),
    ("https://overpass.private.coffee/api/interpreter", 40),
    ("https://maps.mail.ru/osm/tools/overpass/api/interpreter", 30),
]


NEW_ON_MAP_MIRRORS = [  # heavier query: longer waits, most reliable mirror first
    ("https://maps.mail.ru/osm/tools/overpass/api/interpreter", 60),
    ("https://overpass-api.de/api/interpreter", 60),
    ("https://overpass.private.coffee/api/interpreter", 60),
]


def fetch_listings(session, query: str, user_agent: str, mirrors=None) -> list[dict]:
    """Run an Overpass query on public mirrors, moving on quickly when one is busy."""
    errors = []
    for url, wait in mirrors or CONTACT_MIRRORS:
        try:
            r = session.post(url, data={"data": query}, headers={"User-Agent": user_agent}, timeout=wait)
            if r.status_code == 200 and r.text.lstrip().startswith("{"):
                return r.json().get("elements", [])
            errors.append(f"{url.split('/')[2]}: HTTP {r.status_code}")
        except Exception as exc:
            errors.append(f"{url.split('/')[2]}: {type(exc).__name__}")
    raise RuntimeError("the free map-data servers are busy (" + "; ".join(errors) + "). Try again in a few minutes.")


def index_osm(elements: list[dict]) -> tuple[dict, dict]:
    by_addr: dict = {}
    by_city: dict = {}
    for el in elements:
        t = el.get("tags", {})
        email = t.get("email") or t.get("contact:email") or ""
        rec = {
            "name": t.get("name", ""),
            "phone": t.get("phone") or t.get("contact:phone") or "",
            "email": "" if "notify" in email else email,
            "website": t.get("website") or t.get("contact:website") or t.get("url") or "",
        }
        hn, st = t.get("addr:housenumber"), t.get("addr:street")
        k = addr_key(f"{hn} {st}") if hn and st else None
        if k:
            by_addr.setdefault(k, []).append(rec)
        by_city.setdefault((t.get("addr:city") or "").lower(), []).append(rec)
    return by_addr, by_city


def match_listing(name: str, address: str, city: str, by_addr: dict, by_city: dict) -> dict | None:
    """Same street address + similar name, or a near-identical name in the same city."""
    n = norm_name(name)
    best, score = None, 0.0
    k = addr_key(address)
    for rec in by_addr.get(k, []) if k else []:
        s = SequenceMatcher(None, n, norm_name(rec["name"])).ratio() + 0.4
        if s > score:
            best, score = rec, s
    if score < 0.95:
        for rec in by_city.get(city.lower(), []):
            s = SequenceMatcher(None, n, norm_name(rec["name"])).ratio()
            if s > score and s >= 0.95:
                best, score = rec, s
    return best if best and score >= 0.95 else None


EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PHONE_RE = re.compile(r"\(?\b(\d{3})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b")
BAD_EMAIL = ("example.", "sentry", "wixpress", "@2x", ".png", ".jpg", ".webp", "domain.com", "email.com",
             "godaddy", "squarespace", "yourname", "fonts", "notify", "noreply", "no-reply", "wordpress", "shopify")
MAILBOX_PROVIDERS = ("gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "aol.com")


def extract_contacts(site: str, pages: list[str]) -> tuple[str, str]:
    """Pick the business's email and phone out of its web pages."""
    text = " ".join(pages)
    found = re.findall(r"mailto:([^\"'?>\s]+)", text) + EMAIL_RE.findall(text)
    dom = urllib.parse.urlparse(site if site.startswith("http") else "https://" + site).netloc.lower()
    dom = dom.removeprefix("www.").split(":")[0]
    emails = []
    for e in found:
        e = e.strip().strip("\\/.,;")
        if not EMAIL_RE.fullmatch(e) or any(b in e.lower() for b in BAD_EMAIL):
            continue
        edom = e.lower().split("@")[1]
        if edom in MAILBOX_PROVIDERS or (dom and edom.endswith(dom)):
            emails.append(e)
    phones = re.findall(r"tel:([+\d\-().\s]{10,})", text)
    if not phones:
        plain = re.sub(r"<[^>]+>", " ", text)
        phones = ["(%s) %s-%s" % p for p in PHONE_RE.findall(plain)]
    return (emails[0] if emails else ""), (phones[0].strip() if phones else "")


def scrape_site(session, site: str, user_agent: str) -> tuple[str, str]:
    if not site:
        return "", ""
    if not site.startswith("http"):
        site = "https://" + site

    def get(url):
        try:
            r = session.get(url, headers={"User-Agent": user_agent}, timeout=10)
            return r.text[:400_000] if r.ok else ""
        except Exception:
            return ""

    home = get(site)
    pages = [home]
    for m in re.finditer(r'href="([^"]*(contact|about|location|visit)[^"]*)"', home, re.I):
        pages.append(get(urllib.parse.urljoin(site, m.group(1))))
        if len(pages) >= 3:
            break
    return extract_contacts(site, pages)


def enrich_contacts(leads: list[dict], osm_elements: list[dict], session=None, user_agent: str = "",
                    scrape_limit: int = 60) -> list[dict]:
    """Add Phone / Email / Website. Website scraping is capped to keep the page responsive."""
    by_addr, by_city = index_osm(osm_elements)
    for lead in leads:
        m = match_listing(lead["Business"], lead["Address"], lead["City"], by_addr, by_city)
        lead["Phone"] = m["phone"] if m else ""
        lead["Email"] = m["email"] if m else ""
        lead["Website"] = m["website"] if m else ""
    if session is None:
        return leads
    todo = [x for x in leads if x["Website"] and (not x["Email"] or not x["Phone"])][:scrape_limit]

    def work(lead):
        email, phone = scrape_site(session, lead["Website"], user_agent)
        lead["Email"] = lead["Email"] or email
        lead["Phone"] = lead["Phone"] or phone

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(work, todo))
    return leads


def union_bbox(boxes: list[tuple[float, float, float, float]]) -> tuple[float, float, float, float] | None:
    boxes = [b for b in boxes if b]
    if not boxes:
        return None
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


# --------------------------------------------------------------------------- #
# News: openings, leases and moves (Google News RSS search — public, no key)
# --------------------------------------------------------------------------- #
NEWS_RSS = "https://news.google.com/rss/search?q={}&hl=en-US&gl=US&ceid=US:en"
NEWS_TERMS = ('"now open" OR "grand opening" OR "coming soon" OR "to open" OR "will open" OR "opens" OR '
              '"new location" OR "first store" OR "signs lease" OR "leases" OR "leased" OR "relocating" OR '
              '"relocates" OR "moves headquarters" OR "new headquarters" OR "new office" OR "expands"')
NEWS_SIGNALS = [  # (signal, score, title pattern) — first match wins
    ("Moving / HQ", 90, re.compile(r"\b(relocat\w*|moves?|moving|headquarters|hq)\b", re.I)),
    ("New lease", 88, re.compile(r"\b(lease[sd]?|leasing|sublease|square[- ]feet|sq\.? ?ft|office space)\b", re.I)),
    ("Opening", 82, re.compile(r"\b(open(s|ing|ed)?|coming soon|debuts?|launch(es)?|new location|first store|"
                               r"expands?|expansion)\b", re.I)),
]
NEWS_NOISE = re.compile(
    r"\b(apartments?|condos?|homes?|housing|affordable|mortgage|open house|obituar\w*|memorial|school board|"
    r"election|lawsuit|layoffs?|closes|closing|shut(s|ting)? down|fire (station|rescue|department)|police|"
    r"homestand|game|season|basketball|football|baseball|soccer|softball|volleyball|tournament|playoffs?|"
    r"palo alto networks|stock|shares|earnings|"
    r"san diego|erie|colorado|arkansas|missouri|hawaii|oklahoma|wyoming|pennsylvania|georgia|texas|arizona)\b",
    re.I)


def news_query(city: str, days: int) -> str:
    return f'"{city}" ({NEWS_TERMS}) when:{days}d'


def parse_news_rss(xml_text: str, city: str, today: date | None = None, days: int = 30) -> list[dict]:
    """Turn one Google News RSS response into scored lead rows; drops noise and old items."""
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime

    today = today or date.today()
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []
    rows = []
    for item in root.iter("item"):
        raw_title = (item.findtext("title") or "").strip()
        source = (item.findtext("source") or "").strip()
        title = raw_title[: -len(source) - 3] if source and raw_title.endswith(f" - {source}") else raw_title
        if not title or NEWS_NOISE.search(title):
            continue
        try:
            published = parsedate_to_datetime(item.findtext("pubDate") or "").date()
        except (TypeError, ValueError):
            continue
        if (today - published).days > days:
            continue
        signal = next(((name, score) for name, score, rx in NEWS_SIGNALS if rx.search(title)), None)
        if not signal:
            continue
        if city.lower() not in title.lower():  # body-only mentions are mostly unrelated stories
            continue
        rows.append({
            "Score": min(100, signal[1] + 10 - min(20, (today - published).days // 3)),
            "Date": published.isoformat(),
            "Signal": signal[0],
            "City": city,
            "Headline": title,
            "Source": source,
            "Link": item.findtext("link") or "",
        })
    return rows


def fetch_news(session, cities: list[str], user_agent: str, days: int = 30) -> list[dict]:
    """Search the news for each city, merge, de-duplicate by headline, best first."""
    def one(city):
        try:
            r = session.get(NEWS_RSS.format(urllib.parse.quote(news_query(city, days))),
                            headers={"User-Agent": user_agent}, timeout=20)
            return parse_news_rss(r.text, city, days=days) if r.status_code == 200 else []
        except Exception:
            return []

    with ThreadPoolExecutor(6) as ex:
        batches = list(ex.map(one, cities))
    best: dict[str, dict] = {}
    for row in (r for batch in batches for r in batch):
        key = norm_name(row["Headline"])
        if key not in best or row["Score"] > best[key]["Score"]:
            best[key] = row
    return sorted(best.values(), key=lambda r: (r["Score"], r["Date"]), reverse=True)


# --------------------------------------------------------------------------- #
# New on the map: businesses added to OpenStreetMap in the last N days
# --------------------------------------------------------------------------- #
NOT_A_BUSINESS = {
    "parking", "parking_space", "parking_entrance", "bench", "bicycle_parking", "motorcycle_parking", "toilets",
    "drinking_water", "waste_basket", "waste_disposal", "recycling", "shelter", "fountain", "post_box",
    "vending_machine", "charging_station", "atm", "telephone", "grave_yard", "loading_dock", "bicycle_rental",
    "car_sharing", "public_bookcase", "bbq", "clock", "bicycle_repair_station", "water_point", "letter_box",
    "taxi", "bus_station", "ferry_terminal", "compressed_air", "kick-scooter_rental", "give_box", "lounger",
    "dog_toilet", "hunting_stand", "smoking_area", "photo_booth", "parcel_locker", "device_charging_station",
}
SECURITY_COMPETITOR = re.compile(r"\b(security|alarm|surveillance|protection|guard)\b", re.I)


def osm_new_query(bbox: tuple[float, float, float, float], since: date) -> str:
    s, w, n, e = bbox
    nw = f'(newer:"{since.isoformat()}T00:00:00Z")'
    keys = ['["shop"]', '["office"]', '["amenity"]', '["healthcare"]', '["craft"]', '["leisure"="fitness_centre"]']
    parts = "".join(f'nwr["name"]{k}{nw};' for k in keys)
    return f"[out:json][timeout:90][bbox:{s},{w},{n},{e}];({parts});out center meta;"


def _kind(tags: dict) -> str:
    for key in ("shop", "office", "healthcare", "amenity", "craft", "leisure"):
        if tags.get(key):
            label = tags[key].replace("_", " ")
            return f"{label} ({key})" if key in ("office", "craft") else label
    return ""


def parse_new_on_map(elements: list[dict], hide_chains: bool = True) -> list[dict]:
    """Keep listings that were first added recently (version 1–2), drop non-businesses."""
    rows = []
    seen = set()
    for el in elements:
        t = el.get("tags", {})
        name = t.get("name", "").strip()
        if not name or el.get("version", 99) > 2 or t.get("amenity") in NOT_A_BUSINESS:
            continue
        if t.get("office") in ("government", "diplomatic") or t.get("amenity") in ("school", "place_of_worship"):
            continue
        chain = bool(CHAINS.search(name) or t.get("brand"))
        if hide_chains and chain:
            continue
        address = " ".join(x for x in (t.get("addr:housenumber"), t.get("addr:street")) if x)
        key = (norm_name(name), addr_key(address) if address else None)
        if key in seen:
            continue
        seen.add(key)
        competitor = bool(SECURITY_COMPETITOR.search(name)) or t.get("office") == "security"
        office = bool(t.get("office") or t.get("healthcare"))
        score = 70 + (12 if office else 0) + (8 if address else 0) + (5 if t.get("phone") or t.get("website") else 0)
        lat = el.get("lat") or el.get("center", {}).get("lat")
        lon = el.get("lon") or el.get("center", {}).get("lon")
        rows.append({
            "Score": 20 if competitor else min(100, score),
            "Added": (el.get("timestamp") or "")[:10],
            "Business": name,
            "Kind": _kind(t),
            "Address": address,
            "City": t.get("addr:city", ""),
            "Phone": t.get("phone") or t.get("contact:phone") or "",
            "Email": t.get("email") or t.get("contact:email") or "",
            "Website": t.get("website") or t.get("contact:website") or "",
            "Note": "Likely security competitor" if competitor else ("Chain" if chain else ""),
            "Map": f"https://www.openstreetmap.org/{el.get('type', 'node')}/{el.get('id')}" if el.get("id") else "",
            "OSM id": f"{el.get('type', 'node')}/{el.get('id')}",
            "lat": lat,
            "lon": lon,
        })
    rows.sort(key=lambda r: (r["Score"], r["Added"]), reverse=True)
    return rows
