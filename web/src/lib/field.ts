/** Field tools: knock-route ordering, Google Maps links, address lookup, door visits and calendar export. */

import type { PipelineEntry } from "./api";

export type Stop = { id: string; name: string; address?: string; lat?: number | null; lon?: number | null; note?: string };
export type Located = Stop & { lat: number; lon: number };

export const located = (s: Stop): s is Located =>
  typeof s.lat === "number" && typeof s.lon === "number" && Number.isFinite(s.lat) && Number.isFinite(s.lon);

/** Straight-line distance in miles. */
export function miles(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

function length(path: { lat: number; lon: number }[]): number {
  let d = 0;
  for (let i = 1; i < path.length; i++) d += miles(path[i - 1], path[i]);
  return d;
}

/**
 * Order stops for one trip: nearest-neighbour from the start, then 2-opt to undo crossings.
 * With no start, begins at the stop farthest from the group's centre (an end, not the middle).
 */
export function orderRoute<T extends Located>(stops: T[], start?: { lat: number; lon: number } | null): T[] {
  if (stops.length < 3 && !start) return [...stops];
  const left = [...stops];
  let here: { lat: number; lon: number };
  if (start) here = start;
  else {
    const c = { lat: left.reduce((s, p) => s + p.lat, 0) / left.length, lon: left.reduce((s, p) => s + p.lon, 0) / left.length };
    here = left.reduce((far, p) => (miles(p, c) > miles(far, c) ? p : far), left[0]);
  }
  const out: T[] = [];
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (miles(here, left[i]) < miles(here, left[best])) best = i;
    here = left[best];
    out.push(left.splice(best, 1)[0]);
  }
  // 2-opt: reverse any segment that makes the (open) trip shorter, until nothing improves.
  const d = (a?: { lat: number; lon: number } | null, b?: { lat: number; lon: number } | null) => (a && b ? miles(a, b) : 0);
  for (let improved = true, rounds = 0; improved && rounds < 30; rounds++) {
    improved = false;
    for (let i = 0; i < out.length - 1; i++) {
      const prev = i > 0 ? out[i - 1] : start;
      for (let j = i + 1; j < out.length; j++) {
        const next = out[j + 1];
        const delta = d(prev, out[j]) + d(out[i], next) - d(prev, out[i]) - d(out[j], next);
        if (delta < -1e-9) {
          out.splice(i, j - i + 1, ...out.slice(i, j + 1).reverse());
          improved = true;
        }
      }
    }
  }
  return out;
}

/**
 * Split off stops far from the rest (a bad address match, a lead in another city): anything more than
 * `limit` miles from the median point. Returns [kept, far].
 */
export function splitOutliers<T extends Located>(stops: T[], limit = 60): [T[], T[]] {
  if (stops.length < 3) return [stops, []];
  const mid = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const c = { lat: mid(stops.map((s) => s.lat)), lon: mid(stops.map((s) => s.lon)) };
  return [stops.filter((s) => miles(s, c) <= limit), stops.filter((s) => miles(s, c) > limit)];
}

export const routeMiles = (stops: Located[], start?: { lat: number; lon: number } | null) =>
  length(start ? [start, ...stops] : stops);

const MAX_PER_LINK = 10; // Google Maps links take an origin, a destination and up to 8 stops between on phones

/**
 * Google Maps driving directions, split into legs of up to 10 stops (each leg starts where the last ended).
 * With a start, the first leg begins there; otherwise at the first stop.
 */
export function googleMapsLinks(stops: Located[], start?: { lat: number; lon: number } | null): string[] {
  const pt = (p: { lat: number; lon: number }) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const links: string[] = [];
  let from: { lat: number; lon: number } | null = start ?? null;
  let i = 0;
  while (i < stops.length) {
    const room = from ? MAX_PER_LINK - 1 : MAX_PER_LINK;
    const leg = stops.slice(i, i + room);
    i += leg.length;
    const origin = from ?? leg[0];
    const rest = from ? leg : leg.slice(1);
    if (!rest.length) break;
    const q = new URLSearchParams({ api: "1", travelmode: "driving", origin: pt(origin), destination: pt(rest[rest.length - 1]) });
    const between = rest.slice(0, -1);
    if (between.length) q.set("waypoints", between.map(pt).join("|"));
    links.push(`https://www.google.com/maps/dir/?${q}`);
    from = rest[rest.length - 1];
  }
  return links;
}

// ----------------------------------------------------------------------------
// Address lookup (OpenStreetMap Nominatim, from the rep's browser, 1 request a second, cached)
// ----------------------------------------------------------------------------
const GEO_KEY = "fk.geocode.v2";

function geoCache(): Record<string, [number, number] | null> {
  try {
    return JSON.parse(localStorage.getItem(GEO_KEY) || "{}");
  } catch {
    return {};
  }
}

let lastLookup = 0;

/** The address as the map lookup wants it: suite, unit and apartment numbers ("Ste 120", "# 201", "Apt B") dropped,
 *  since OpenStreetMap only knows the building and finds nothing when they're left in. */
export function geocodeQuery(address: string): string {
  return address
    .replace(/(?<=[A-Za-z].*)\s*,?\s*(?:#|(?:ste|suite|unit|apt|apartment|rm|room|bldg|building|fl|floor)\b\.?)\s*#?\s*[\w-]+(?=\s*,|\s*$|\s+\d{5}\b)/gi, "")
    .replace(/\s+,/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Lat/lon for a street address, or null if it can't be found. Waits so requests stay 1 per second. */
export async function lookupAddress(raw: string): Promise<{ lat: number; lon: number } | null> {
  const address = geocodeQuery(raw);
  const key = address.toLowerCase();
  if (!key) return null;
  const cache = geoCache();
  if (key in cache) {
    const hit = cache[key];
    return hit ? { lat: hit[0], lon: hit[1] } : null;
  }
  const wait = lastLookup + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastLookup = Date.now();
  // Every FirstKnock territory is in California; without the state "1 Main St, Mountain View" can land elsewhere.
  const full = /\b(CA|California)\b/i.test(address) ? address : `${address}, CA`;
  const q = new URLSearchParams({ q: full, format: "json", limit: "1", countrycodes: "us" });
  const search = () => fetch(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { Accept: "application/json" } });
  let res = await search();
  if (!res.ok) {
    // One slow retry: a busy moment shouldn't drop a stop from the route.
    await new Promise((r) => setTimeout(r, 3000));
    lastLookup = Date.now();
    res = await search();
  }
  if (!res.ok) throw new Error("The address lookup is busy. Try again in a minute.");
  const data = (await res.json()) as { lat: string; lon: string }[];
  const found = data[0] ? { lat: Number(data[0].lat), lon: Number(data[0].lon) } : null;
  try {
    localStorage.setItem(GEO_KEY, JSON.stringify({ ...cache, [key]: found ? [found.lat, found.lon] : null }));
  } catch {}
  return found;
}

/** Best-effort street address from a saved lead's note ("… · 123 Main St, Palo Alto · …"). */
export function addressFromNote(note: string): string {
  for (const part of note.split(/\s+[·|]\s+/)) {   // "a · b" from the app, "a | b" from imported lists
    const p = part.trim();
    if (/^\d+[A-Za-z]?\s+\S+/.test(p) && /[A-Za-z]/.test(p) && !/^\d{4}-\d{2}-\d{2}/.test(p) && p.length < 120) return p;
  }
  return "";
}

// ----------------------------------------------------------------------------
// Calendar (.ics) for follow-ups
// ----------------------------------------------------------------------------
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Fold lines to 75 octets as the iCalendar spec asks (approximated by characters). */
const fold = (line: string) => line.match(/.{1,74}/g)?.join("\r\n ") ?? line;

export type CalendarItem = { id: string; title: string; date: string; description?: string; location?: string };

/** All-day events, one per follow-up. Stable UIDs, so importing again updates instead of duplicating (Apple, Outlook). */
export function buildIcs(items: CalendarItem[]): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HS Finest//FirstKnock//EN", "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH", "X-WR-CALNAME:FirstKnock follow-ups"];
  for (const it of items) {
    const day = it.date.replace(/-/g, "");
    const next = new Date(`${it.date}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    lines.push("BEGIN:VEVENT", `UID:${icsText(it.id)}@firstknock.hsfinest.com`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, "")}`,
      `SUMMARY:${icsText(it.title)}`);
    if (it.description) lines.push(`DESCRIPTION:${icsText(it.description)}`);
    if (it.location) lines.push(`LOCATION:${icsText(it.location)}`);
    lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(it.title)}`, "TRIGGER:PT9H", "END:VALARM", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

export function downloadFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ----------------------------------------------------------------------------
// Handing picked Discover / Trigger leads to the route page
// ----------------------------------------------------------------------------
export const ROUTE_KEY = "fk.routeStops";

export function saveRouteStops(stops: Stop[]) {
  try {
    sessionStorage.setItem(ROUTE_KEY, JSON.stringify(stops));
  } catch {}
}

export function takeRouteStops(): Stop[] {
  try {
    const s = JSON.parse(sessionStorage.getItem(ROUTE_KEY) || "[]");
    return Array.isArray(s) ? s : [];
  } catch {
    return [];
  }
}

/** Normalised business name for duplicate checks: "Joe's Café, Inc." → "joes cafe". */
export const nameKey = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, "")
    .replace(/\b(inc|llc|co|corp|ltd|the)\b/g, "").replace(/\s+/g, " ").trim();

// ----------------------------------------------------------------------------
// Door visits (My Pipeline and saved routes record them the same way)
// ----------------------------------------------------------------------------
export type Visit = { label: string; days: number | null; stage?: (s: string) => string };

/** At-the-door results: what to record and when to come back. */
export const VISITS: Visit[] = [
  { label: "Not home", days: 2 },
  { label: "Talked to owner", days: 3, stage: (s) => (s === "New lead" ? "Contacted" : s) },
  { label: "Come back", days: 7, stage: (s) => (s === "New lead" ? "Contacted" : s) },
  { label: "Not interested", days: null, stage: () => "Passed" },
];

/** YYYY-MM-DD in the rep's own time zone. */
export const localDate = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString("en-CA");
};

/**
 * The My Pipeline save for a door visit at a route stop. Updates the saved lead (keeping its note), or
 * saves the stop as a new lead if it isn't in the pipeline yet.
 */
export function visitBody(stop: Stop, v: Visit, entry?: PipelineEntry, source: "pipeline" | "route" = "route"): Record<string, unknown> {
  const today = localDate();
  const stage = entry?.stage ?? "New lead";
  const earlier = entry ? entry.note ?? "" : stop.address || "";
  const body: Record<string, unknown> = {
    name: entry?.name || stop.name, category: entry?.category ?? "", stage: v.stage ? v.stage(stage) : stage,
    note: `${today} · Visit: ${v.label}${earlier ? `\n${earlier}` : ""}`.slice(0, 4000),
    next_follow_up: v.days === null ? null : localDate(v.days), outcome: v.label, last_contacted: today,
    ...visitFields(v, source),
  };
  if (!entry?.address && stop.address) body.address = stop.address.slice(0, 300);
  if (located(stop) && !(typeof entry?.lat === "number")) Object.assign(body, { lat: stop.lat, lon: stop.lon });
  return body;
}

/** Tells the API this save is a door knock, so it counts in My stats and Crew. The id makes a retry count once. */
export function visitFields(v: Visit, source: "pipeline" | "route") {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return { visit: v.label, visit_id: id, visit_date: localDate(), visit_source: source };
}

// ----------------------------------------------------------------------------
// The rep's location ("Near me")
// ----------------------------------------------------------------------------
/** The phone's location, or a plain-English error. Cached by the browser for five minutes. */
export function whereAmI(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return reject(new Error("This browser can't share your location."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => reject(new Error("Couldn't get your location. Allow location for this site in your browser settings, then try again.")),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
    );
  });
}

/**
 * Where the rep is standing right now, as precisely as the phone can tell within a few seconds: a fresh GPS fix
 * (never a cached one), keeping the most accurate reading until it's within ~20 m. For logging a storefront,
 * where a stale or rough fix lands on the wrong building. `accuracy` is in metres.
 */
export function whereAmIExactly(maxWaitMs = 8000): Promise<{ lat: number; lon: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return reject(new Error("This browser can't share your location."));
    let best: { lat: number; lon: number; accuracy: number } | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(id);
      clearTimeout(timer);
      if (best) resolve(best);
      else reject(new Error("Couldn't get your location. Allow location for this site in your browser settings, then try again."));
    };
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const r = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy ?? 9999) };
        if (!best || r.accuracy < best.accuracy) best = r;
        if (r.accuracy <= 20) finish();
      },
      () => finish(),
      { enableHighAccuracy: true, timeout: maxWaitMs, maximumAge: 0 },
    );
    const timer = setTimeout(finish, maxWaitMs);
  });
}

export const milesLabel = (m: number) => (m < 0.1 ? "here" : m < 10 ? `${m.toFixed(1)} mi` : `${Math.round(m)} mi`);

type Reverse = { lat?: string; lon?: string; address?: Record<string, string> };
const metres = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const k = Math.PI / 180, x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k), y = (lat2 - lat1) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
};

/**
 * The street address at a point (OpenStreetMap), for logging a spot from the sidewalk. Storefronts first: a shop or
 * office with a numbered address within ~60 m beats the nearest address point, which in a shopping center is often a
 * house on the street behind it.
 */
export async function addressAt(lat: number, lon: number): Promise<{ address: string; city: string }> {
  const ask = async (layer: string): Promise<Reverse | null> => {
    const q = new URLSearchParams({ lat: String(lat), lon: String(lon), format: "jsonv2", zoom: "18", addressdetails: "1", layer });
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${q}`, { headers: { Accept: "application/json" } });
      return res.ok ? ((await res.json()) as Reverse) : null;
    } catch {
      return null;
    }
  };
  const parts = (r: Reverse | null) => {
    const a = r?.address ?? {};
    return { street: [a.house_number, a.road].filter(Boolean).join(" "), numbered: Boolean(a.house_number && a.road),
      city: a.city || a.town || a.village || a.suburb || "" };
  };
  const poi = await ask("poi");
  const p = parts(poi);
  if (p.numbered && poi?.lat && poi?.lon && metres(lat, lon, Number(poi.lat), Number(poi.lon)) <= 60) return { address: p.street, city: p.city };
  await new Promise((r) => setTimeout(r, 1100));   // OpenStreetMap asks for at most one lookup a second
  const plain = parts(await ask("address"));
  return { address: plain.street || p.street, city: plain.city || p.city };
}

/** A photo shrunk to at most `max` px on its long side, as JPEG base64 (no data: prefix), for sending. */
export async function shrinkPhoto(file: File, max = 1600): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Couldn't open that photo."));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.82).split(",", 2)[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}
