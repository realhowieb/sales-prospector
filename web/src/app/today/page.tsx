"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/components/AuthGate";
import FirstRun from "@/components/FirstRun";
import type { MapPoint } from "@/components/LeadMap";
import { addToPipeline, api, type PipelineEntry } from "@/lib/api";
import { lookupAddress, miles, milesLabel, saveRouteStops, whereAmI } from "@/lib/field";
import { usePlan } from "@/lib/plan";
import { TERRITORIES, TERRITORY_NAMES } from "@/lib/territories";
import { useTrade } from "@/lib/trades";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

type Group = "opening" | "moving" | "building";
type Source = "permits" | "licenses" | "news" | "map";
export type FeedItem = {
  id: string; key: string; group: Group; source: Source; source_label: string; name: string; address: string; city: string;
  date: string | null; date_label: string; step: number | null; stage: string; opens: string; sqft: number | null;
  ask_for: string; contractor: string; value: number | null; phone: string; detail: string; category: string; link: string;
  pitch: string; opener: string; note: string; score: number; lat?: number | null; lon?: number | null; status?: string;
};
type FeedResponse = { items: FeedItem[]; count: number; limited: boolean; covered: string[] | null; stale_since?: string | null };

const SOURCES: { id: Source; label: string }[] = [
  { id: "permits", label: "Permits" }, { id: "licenses", label: "Liquor licenses" }, { id: "news", label: "News" }, { id: "map", label: "New on the map" },
];
const GROUPS: { id: Group; label: string; blurb: string; heat: string }[] = [
  { id: "opening", label: "Opening", blurb: "Opening in the next few weeks, or just opened", heat: "Hot" },
  { id: "moving", label: "Moving", blurb: "Relocating, new HQ or a new lease", heat: "Warm" },
  { id: "building", label: "Building out", blurb: "Build-out under way: in on the ground floor before vendors are picked", heat: "Cool" },
];
const STEPS = ["Permit filed", "Construction", "Inspections", "Opening"];
const TERRITORY_KEY = "fk.territory";
const CUSTOM_KEY = "fk.customCities";
const SEEN_KEY = "fk.today.seen";
const SEEN_CAP = 3000;
const NEAR_KEY = "fk.today.near";
const NEAR = "near";
const NEAR_FRESH_MS = 60 * 60 * 1000;   // re-check where the rep is after an hour
const CLOSEST_KEY = "fk.today.closest";
const CLOSEST_CHOICES = [5, 10, 15, 20, 25];
const FILTER_KEY = "fk.today.filters";
const PAGE = 30;
type Filters = { q: string; sources: Source[]; cities: string[]; category: string; days: number; fit: number };
const NO_FILTERS: Filters = { q: "", sources: [], cities: [], category: "", days: 0, fit: 0 };
const WHEN = [{ v: 0, label: "Any time" }, { v: 7, label: "Last 7 days" }, { v: 30, label: "Last 30 days" }, { v: 90, label: "Last 90 days" }];
const FIT = [{ v: 0, label: "Any fit" }, { v: 50, label: "Good fit for me" }, { v: 70, label: "Best fit only" }];

const money = (v: number | null) => (v ? `$${v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1e3)}K`}` : "");
const shortDate = (iso: string | null) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function readSeen(): { keys: Set<string>; at: string | null } {
  try {
    const s = JSON.parse(localStorage.getItem(SEEN_KEY) || "null");
    return s && Array.isArray(s.keys) ? { keys: new Set(s.keys), at: s.at ?? null } : { keys: new Set(), at: null };
  } catch {
    return { keys: new Set(), at: null };
  }
}

function writeSeen(keys: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ keys: keys.slice(-SEEN_CAP), at: new Date().toISOString() }));
  } catch {}
}

function Stage({ step }: { step: number | null }) {
  if (!step) return null;
  return (
    <ol className="stage-steps" aria-label={`Step ${step} of 4: ${STEPS[step - 1]}`}>
      {STEPS.map((s, i) => <li key={s} className={i + 1 < step ? "done" : i + 1 === step ? "now" : ""}><span>{s}</span></li>)}
    </ol>
  );
}

/** "3 hours ago" / "yesterday" for when older map results were fetched. */
function ago(iso: string): string {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export default function Today() {
  const trade = useTrade();
  const { pro } = usePlan();
  const router = useRouter();
  const [territory, setTerritory] = useState(TERRITORY_NAMES[0]);
  const [custom, setCustom] = useState("");
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState<Record<Source, FeedItem[] | null>>({ permits: null, licenses: null, news: null, map: null });
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [limited, setLimited] = useState(false);
  const [covered, setCovered] = useState<string[] | null>(null);
  const [group, setGroup] = useState<Group | "all">("all");
  const [onlyNew, setOnlyNew] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [points, setPoints] = useState<MapPoint[] | null>(null);
  const [near, setNear] = useState<{ cities: string[]; lat: number; lon: number; at?: number } | null>(null);
  const [dist, setDist] = useState<Record<string, number>>({});
  const [byDistance, setByDistance] = useState(false);
  const [spotHits, setSpotHits] = useState(0);
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const seen = useRef<{ keys: Set<string>; at: string | null } | null>(null);
  const run = useRef(0);
  const session = useSession();
  const [firstRun, setFirstRun] = useState(false);
  const [mapStale, setMapStale] = useState<string | null>(null);
  const [howMany, setHowMany] = useState(15);   // stops for "Route the closest", remembered on this phone

  // Same territory as Trigger Leads; what was on screen last time, for the "New" badges.
  useEffect(() => {
    try {
      const t = localStorage.getItem(TERRITORY_KEY);
      const n = JSON.parse(localStorage.getItem(NEAR_KEY) || "null");
      if (n && Array.isArray(n.cities)) setNear(n);
      if (t === NEAR && n) {
        setTerritory(NEAR);
        // Out in the field the rep moves: an hour-old location gets refreshed (the old cities show meanwhile).
        if (!n.at || Date.now() - n.at > NEAR_FRESH_MS) void findNearMe(true);
      }
      else if (t && (t === "custom" || t in TERRITORIES)) setTerritory(t);
      // A brand-new rep: ask what they sell and where they knock, once, before loading the feed.
      else if (!session?.user.user_metadata?.onboarded) setFirstRun(true);
      setCustom(localStorage.getItem(CUSTOM_KEY) ?? "");
      const stops = Number(localStorage.getItem(CLOSEST_KEY));
      if (CLOSEST_CHOICES.includes(stops)) setHowMany(stops);
    } catch {}
    seen.current = readSeen();
    try {
      const saved = JSON.parse(localStorage.getItem(FILTER_KEY) || "null");
      if (saved) setF({ ...NO_FILTERS, ...saved, q: "" });
    } catch {}
    setReady(true);
    api<{ entries: PipelineEntry[] }>("/v1/pipeline").then((r) => setSaved(new Set(r.entries.map((e) => e.prospect_id)))).catch(() => {});
    // Spots with something new this week: someone may be moving into a vacancy the rep logged.
    api<{ spots: { status: string; matches: { found_on: string }[] }[] }>("/v1/spots")
      .then((r) => {
        const week = new Date(Date.now() - 7 * 86400000).toLocaleDateString("en-CA");
        setSpotHits(r.spots.filter((s) => s.status !== "closed" && s.matches.some((m) => m.found_on >= week)).length);
      })
      .catch(() => {});
  }, []);

  const cities = territory === NEAR ? (near?.cities.join(", ") ?? "") : territory === "custom" ? custom : territory;

  useEffect(() => {
    if (ready && territory === NEAR && !cities.trim()) setItems({ permits: null, licenses: null, news: null, map: null });  // finding where you are
    if (!ready || firstRun || !cities.trim()) return;
    const me = ++run.current;
    setItems({ permits: null, licenses: null, news: null, map: null });
    setFailed({});
    setPoints(null);
    setPicked(new Set());
    setDist({});
    setByDistance(false);
    const today = new Date().toLocaleDateString("en-CA");
    const got: FeedItem[] = [];
    let left = SOURCES.length;
    for (const s of SOURCES) {
      api<FeedResponse>("/v1/today", { query: { source: s.id, cities, trade: trade.id, today } })
        .then((r) => {
          if (me !== run.current) return;
          got.push(...r.items);
          setItems((prev) => ({ ...prev, [s.id]: r.items }));
          if (r.limited) setLimited(true);
          if (s.id === "map") setMapStale(r.stale_since ?? null);
          if (s.id === "permits") setCovered(r.covered);
        })
        .catch((e) => {
          if (me !== run.current) return;
          setItems((prev) => ({ ...prev, [s.id]: [] }));
          setFailed((prev) => ({ ...prev, [s.id]: (e as Error).message }));
        })
        .finally(() => {
          // Once everything has loaded, remember it: tomorrow, anything not in this list is "New".
          if (me === run.current && --left === 0) writeSeen([...(seen.current?.keys ?? []), ...got.map((i) => i.key)]);
        });
    }
  }, [ready, firstRun, cities, trade.id, territory]);

  const all = useMemo(() => SOURCES.flatMap((s) => items[s.id] ?? []), [items]);
  const firstLook = !seen.current?.at;
  const isNew = (i: FeedItem) => !firstLook && !seen.current?.keys.has(i.key);
  const loading = SOURCES.filter((s) => items[s.id] === null);
  // Filters narrow everything (the group counts too); the group buttons and "Only new" then pick within them.
  const since = f.days ? new Date(Date.now() - f.days * 86400000).toLocaleDateString("en-CA") : "";
  const q = f.q.trim().toLowerCase();
  const base = all.filter((i) =>
    (!f.sources.length || f.sources.includes(i.source))
    && (!f.cities.length || f.cities.includes(i.city))
    && (!f.category || i.category === f.category)
    && (!since || !i.date || i.date >= since)
    && i.score >= f.fit
    && (!q || `${i.name} ${i.address} ${i.detail} ${i.category} ${i.ask_for} ${i.contractor}`.toLowerCase().includes(q)));
  const counts = (g: Group) => base.filter((i) => i.group === g);
  const shown = base
    .filter((i) => (group === "all" || i.group === group) && (!onlyNew || isNew(i)))
    .sort((a, b) => byDistance
      ? (dist[a.id] ?? 999) - (dist[b.id] ?? 999)
      : Number(isNew(b)) - Number(isNew(a)) || (b.date ?? "").localeCompare(a.date ?? "") || b.score - a.score);
  const newCount = base.filter(isNew).length;
  const visible = shown.slice(0, limit);
  const tally = (key: (i: FeedItem) => string) => {
    const m = new Map<string, number>();
    for (const i of all) { const k = key(i); if (k) m.set(k, (m.get(k) ?? 0) + 1); }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const cityCounts = useMemo(() => tally((i) => i.city), [all]); // eslint-disable-line react-hooks/exhaustive-deps
  const allCategories = useMemo(() => tally((i) => i.category), [all]); // eslint-disable-line react-hooks/exhaustive-deps
  const categoryCounts = allCategories.filter(([c], n) => n < 25 || c === f.category);
  const active = (f.sources.length ? 1 : 0) + (f.cities.length ? 1 : 0) + (f.category ? 1 : 0) + (f.days ? 1 : 0) + (f.fit ? 1 : 0);

  // Filters are remembered across territories: once this territory has loaded, drop cities and types it doesn't
  // have, so a city picked in another territory can't silently hide everything here.
  useEffect(() => {
    if (loading.length || !all.length) return;
    const cities = f.cities.filter((c) => cityCounts.some(([x]) => x === c));
    const category = !f.category || allCategories.some(([x]) => x === f.category) ? f.category : "";
    if (cities.length !== f.cities.length || category !== f.category) setFilter({ cities, category });
  }, [all, loading.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What's narrowing the list right now, each with a way to undo it. */
  const chips: { label: string; clear: () => void }[] = [
    ...f.sources.map((s) => ({ label: SOURCES.find((x) => x.id === s)?.label ?? s, clear: () => setFilter({ sources: f.sources.filter((x) => x !== s) }) })),
    ...f.cities.map((c) => ({ label: c, clear: () => setFilter({ cities: f.cities.filter((x) => x !== c) }) })),
    ...(f.category ? [{ label: f.category, clear: () => setFilter({ category: "" }) }] : []),
    ...(f.days ? [{ label: WHEN.find((w) => w.v === f.days)?.label ?? `${f.days} days`, clear: () => setFilter({ days: 0 }) }] : []),
    ...(f.fit ? [{ label: FIT.find((w) => w.v === f.fit)?.label ?? "Fit", clear: () => setFilter({ fit: 0 }) }] : []),
    ...(onlyNew ? [{ label: "Only new", clear: () => setOnlyNew(false) }] : []),
    ...(group !== "all" ? [{ label: GROUPS.find((g) => g.id === group)?.label ?? group, clear: () => setGroup("all") }] : []),
    ...(f.q.trim() ? [{ label: `“${f.q.trim()}”`, clear: () => setF({ ...f, q: "" }) }] : []),
  ];
  const clearAll = () => { setFilter({ ...NO_FILTERS }); setGroup("all"); setOnlyNew(false); };

  function setFilter(next: Partial<Filters>) {
    const merged = { ...f, ...next };
    setF(merged);
    setLimit(PAGE);
    try { localStorage.setItem(FILTER_KEY, JSON.stringify({ ...merged, q: "" })); } catch {}
  }
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  function pickTerritory(t: string) {
    if (t === NEAR) {
      // Switch right away: the old territory's leads shouldn't keep loading while we find where the rep is.
      setTerritory(NEAR);
      try { localStorage.setItem(TERRITORY_KEY, NEAR); } catch {}
      if (near?.at && Date.now() - near.at < NEAR_FRESH_MS) return;
      return void findNearMe();
    }
    setTerritory(t);
    try { localStorage.setItem(TERRITORY_KEY, t); } catch {}
  }

  /** Use the cities around where the rep is standing as the territory. */
  async function findNearMe(quiet = false) {
    if (!quiet) setMsg({ kind: "info", text: "Finding where you are…" });
    try {
      const at = await whereAmI();
      const r = await api<{ cities: { city: string; miles: number }[] }>("/v1/near", { query: { lat: at.lat, lon: at.lon } });
      const n = { cities: r.cities.map((c) => c.city), ...at, at: Date.now() };
      setNear(n);
      setTerritory(NEAR);
      setMsg(null);
      try {
        localStorage.setItem(NEAR_KEY, JSON.stringify(n));
        localStorage.setItem(TERRITORY_KEY, NEAR);
      } catch {}
    } catch (e) {
      if (!quiet) setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  /** Distance from the rep to each lead (looked up once and remembered on the phone), nearest first. */
  async function sortByDistance() {
    let at: { lat: number; lon: number };
    try {
      at = await whereAmI();
    } catch (e) {
      return setMsg({ kind: "error", text: (e as Error).message });
    }
    const list = shown.filter(knockable);
    setMsg({ kind: "info", text: `Measuring how far ${Math.min(list.length, 40)} leads are (first time only; it remembers addresses)…` });
    const found = await locate(list, 40, (n) => setBusy(`dist:${n}`));
    setBusy("");
    setMsg(null);
    setDist(Object.fromEntries(found.map((i) => [i.id, miles(at, i)])));
    setByDistance(true);
  }

  async function add(i: FeedItem) {
    setBusy(i.id);
    try {
      await addToPipeline(i.id, { name: i.name, category: i.category || i.stage, note: i.note, address: i.source === "news" ? "" : i.address,
        phone: i.phone, lat: i.lat ?? null, lon: i.lon ?? null });
      setSaved((prev) => new Set([...prev, i.id]));
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  const toStop = (i: FeedItem) => ({ id: i.id, name: i.name, address: i.address, lat: i.lat ?? null, lon: i.lon ?? null, note: i.note });
  const knockable = (i: FeedItem) => i.source !== "news" && Boolean(i.address || (i.lat && i.lon));

  /** Find where leads are (the map listing, or a looked-up address), a few at a time, cached on this phone. */
  async function locate(list: FeedItem[], max: number, onEach?: (done: number) => void) {
    const out: (FeedItem & { lat: number; lon: number })[] = [];
    for (const [n, i] of list.slice(0, max).entries()) {
      let at = i.lat && i.lon ? { lat: i.lat, lon: i.lon } : null;
      if (!at && i.address) at = await lookupAddress(i.address).catch(() => null);
      if (at) out.push({ ...i, ...at });
      onEach?.(n + 1);
    }
    return out;
  }

  async function showMap() {
    const list = shown.filter(knockable);
    if (!list.length) return setMsg({ kind: "info", text: "None of these leads has a street address to map." });
    setMsg({ kind: "info", text: `Finding ${Math.min(list.length, 40)} addresses… (first time only; it remembers them)` });
    const found = await locate(list, 40, (n) => setBusy(`map:${n}`));
    setBusy("");
    setMsg(null);
    setPoints(found.map((i) => ({ id: i.id, lat: i.lat, lon: i.lon, label: i.name, detail: `${GROUPS.find((g) => g.id === i.group)?.label} · ${i.stage}`,
      heat: GROUPS.find((g) => g.id === i.group)?.heat ?? "" })));
  }

  function routePicked() {
    saveRouteStops(shown.filter((i) => picked.has(i.id)).map(toStop));
    router.push("/route/?from=picked");
  }

  /** The closest leads (5 to 25) to where the rep is standing, straight into a knock route. */
  async function routeClosest() {
    if (!navigator.geolocation) return setMsg({ kind: "error", text: "This browser can't share your location." });
    setMsg({ kind: "info", text: "Getting your location…" });
    navigator.geolocation.getCurrentPosition(async (p) => {
      const here = { lat: p.coords.latitude, lon: p.coords.longitude };
      const list = shown.filter(knockable);
      // Check about three leads per stop wanted, so the closest ones are really the closest.
      const check = Math.min(list.length, Math.max(30, howMany * 3), 75);
      setMsg({ kind: "info", text: `Finding the closest ${howMany} of ${check} leads… (the first time takes longer; addresses are remembered)` });
      const found = await locate(list, check, (n) => setBusy(`near:${n}`));
      setBusy("");
      if (!found.length) return setMsg({ kind: "error", text: "Couldn't place any of these leads on the map." });
      const closest = found.sort((a, b) => miles(here, a) - miles(here, b)).slice(0, howMany);
      saveRouteStops(closest.map(toStop));
      router.push("/route/?from=picked");
    }, () => setMsg({ kind: "error", text: "Couldn't get your location. Allow location for this site, or pick leads and tap Route these." }),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
  }

  return (
    <div className="page today">
      <h1>Today</h1>
      <p className="lede">
        Businesses in your territory that are opening, moving or building out, newest first. Ranked for {trade.emoji} {trade.label}.
      </p>
      {firstRun && <FirstRun onDone={(t) => { pickTerritory(t); setFirstRun(false); }} />}

      <div className="row today-tools">
        <select value={territory} onChange={(e) => pickTerritory(e.target.value)} aria-label="Territory">
          <option value={NEAR}>📍 Near me{near && territory === NEAR ? ` (${near.cities.slice(0, 3).join(", ")}${near.cities.length > 3 ? "…" : ""})` : ""}</option>
          {TERRITORY_NAMES.map((t) => <option key={t}>{t}</option>)}
          {custom && <option value="custom">My cities: {custom}</option>}
        </select>
        {territory === NEAR && <button className="ghost small" onClick={() => findNearMe()} title="Use where you are now">↻ Update location</button>}
        <span className="spacer" />
        {loading.length > 0 ? (
          <span className="muted">Loading {loading.map((s) => s.label.toLowerCase()).join(", ")}…</span>
        ) : (
          <span className="muted">{firstLook ? "First look: from tomorrow, new leads get a New badge." : `${newCount} new since you last looked`}</span>
        )}
      </div>

      <div className="today-groups">
        <button className={`tg${group === "all" ? " on" : ""}`} onClick={() => setGroup("all")}>
          <span>Everything</span><b>{base.length}</b><small>{newCount ? `${newCount} new` : " "}</small>
        </button>
        {GROUPS.map((g) => {
          const list = counts(g.id);
          const n = list.filter(isNew).length;
          return (
            <button key={g.id} className={`tg ${g.id}${group === g.id ? " on" : ""}`} onClick={() => setGroup(g.id)} title={g.blurb}>
              <span>{g.label}</span><b>{list.length}</b><small>{n ? `${n} new` : " "}</small>
            </button>
          );
        })}
      </div>

      <div className="today-filterbar">
        <input type="search" className="search" placeholder="Search name, street, type, owner…" value={f.q}
          onChange={(e) => { setF({ ...f, q: e.target.value }); setLimit(PAGE); }} aria-label="Search leads" />
        <button className={`ghost small${showFilters ? " on" : ""}`} onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>
          ⚙️ Filters{active ? ` (${active})` : ""}
        </button>
        {chips.length > 0 && <button className="ghost small" onClick={clearAll}>Clear all</button>}
      </div>
      {chips.length > 0 && (
        <div className="active-filters" aria-label="Active filters">
          {chips.map((c) => (
            <button key={c.label} className="chip on" onClick={c.clear} title="Remove this filter">{c.label} ✕</button>
          ))}
        </div>
      )}
      {showFilters && (
        <div className="panel today-filters">
          <div className="tf-row">
            <span className="tf-label">Sources</span>
            <div className="chips">
              {SOURCES.map((s) => (
                <button key={s.id} className={`chip ${f.sources.includes(s.id) ? "on" : ""}`} onClick={() => setFilter({ sources: toggle(f.sources, s.id) })}>
                  {s.label} <small>{(items[s.id] ?? []).length}</small>
                </button>
              ))}
            </div>
          </div>
          {cityCounts.length > 1 && (
            <div className="tf-row">
              <span className="tf-label">Cities</span>
              <div className="chips">
                {cityCounts.map(([c, n]) => (
                  <button key={c} className={`chip ${f.cities.includes(c) ? "on" : ""}`} onClick={() => setFilter({ cities: toggle(f.cities, c) })}>
                    {c} <small>{n}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="tf-row tf-selects">
            <label>Type of business
              <select value={f.category} onChange={(e) => setFilter({ category: e.target.value })}>
                <option value="">All types</option>
                {categoryCounts.map(([c, n]) => <option key={c} value={c}>{c} ({n})</option>)}
              </select>
            </label>
            <label>When
              <select value={f.days} onChange={(e) => setFilter({ days: Number(e.target.value) })}>
                {WHEN.map((w) => <option key={w.v} value={w.v}>{w.label}</option>)}
              </select>
            </label>
            <label>Fit for {trade.label}
              <select value={f.fit} onChange={(e) => setFilter({ fit: Number(e.target.value) })}>
                {FIT.map((w) => <option key={w.v} value={w.v}>{w.label}</option>)}
              </select>
            </label>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>Filters are remembered on this device.</p>
        </div>
      )}

      <div className="row today-actions">
        <span className="muted tf-count">{shown.length === all.length ? `${shown.length} leads` : `${shown.length} of ${all.length} leads`}</span>
        {!firstLook && <label className="check-label"><input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} /> Only new</label>}
        <span className="spacer" />
        {byDistance ? (
          <button className="ghost small" onClick={() => setByDistance(false)}>Newest first</button>
        ) : (
          <button className="ghost small" disabled={!shown.some(knockable) || Boolean(busy)} onClick={sortByDistance}>
            {busy.startsWith("dist:") ? `Measuring ${busy.slice(5)}…` : "📏 Nearest first"}
          </button>
        )}
        <button className="ghost small" disabled={!shown.length || Boolean(busy)} onClick={showMap}>
          {busy.startsWith("map:") ? `Mapping ${busy.slice(4)}…` : "🗺️ Show on map"}
        </button>
        <span className="closest-group">
          <button className="small" disabled={!shown.some(knockable) || Boolean(busy)} onClick={routeClosest}>
            {busy.startsWith("near:") ? `Checking ${busy.slice(5)}…` : `📍 Route the closest ${howMany}`}
          </button>
          <select className="small" aria-label="How many stops" value={howMany} disabled={Boolean(busy)}
            onChange={(e) => { const n = Number(e.target.value); setHowMany(n); try { localStorage.setItem(CLOSEST_KEY, String(n)); } catch {} }}>
            {CLOSEST_CHOICES.map((n) => <option key={n} value={n}>{n} stops</option>)}
          </select>
        </span>
        {picked.size > 0 && <button className="small" onClick={routePicked}>Route these {picked.size}</button>}
      </div>

      {spotHits > 0 && (
        <Link href="/spots/" className="notice ok spot-alert">
          🔔 {spotHits === 1 ? "One of your spots has" : `${spotHits} of your spots have`} new activity this week: someone may be moving in. See it →
        </Link>
      )}
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      {mapStale && (
        <p className="muted" style={{ fontSize: "0.85rem" }}>The free map servers are busy, so &quot;New on the map&quot; is from {ago(mapStale)}.</p>
      )}
      {Object.keys(failed).length > 0 && (
        <div className="notice info">
          Couldn&apos;t load {Object.keys(failed).map((s) => SOURCES.find((x) => x.id === s)?.label.toLowerCase()).join(", ")} right now. The rest are below; try again in a minute.
        </div>
      )}
      {covered && covered.length === 0 && items.permits !== null && (
        <p className="muted" style={{ fontSize: "0.85rem" }}>Building permits aren&apos;t published for these cities yet, so Building out leans on licenses and news here.</p>
      )}
      {points && points.length > 0 && <div className="today-map"><LeadMap points={points} /></div>}

      {all.length === 0 && loading.length === 0 ? (
        <div className="notice info">Nothing opening, moving or building out in these cities right now. Try another territory.</div>
      ) : (
        <div className="today-list">
          {visible.map((i) => (
            <article key={i.id} className={`today-card ${i.group}`}>
              <header>
                {knockable(i) && (
                  <input type="checkbox" aria-label={`Pick ${i.name} for a route`} checked={picked.has(i.id)}
                    onChange={() => setPicked((prev) => { const n = new Set(prev); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n; })} />
                )}
                <div className="tc-title">
                  <b>{i.source === "news" && i.link ? <a href={i.link} target="_blank" rel="noopener noreferrer">{i.name}</a> : i.name}</b>
                  {isNew(i) && <span className="tag new">New</span>}
                  <div className="muted tc-meta">
                    <span className={`tag g-${i.group}`}>{GROUPS.find((g) => g.id === i.group)?.label}</span>
                    {dist[i.id] !== undefined && <b className="tc-dist">{milesLabel(dist[i.id])}</b>}
                    {" "}{i.source_label}{i.date ? ` · ${i.date_label} ${shortDate(i.date)}` : ""}{i.address ? ` · ${i.address}` : ""}
                  </div>
                </div>
              </header>

              <div className="tc-stage">
                <b>{i.stage}</b>{i.opens && <span> · {i.opens}</span>}
              </div>
              {i.source === "permits" && <Stage step={i.step} />}

              {(i.sqft || i.ask_for || i.contractor || i.value || i.phone) && (
                <div className="tc-facts">
                  {i.sqft ? <span>📐 {i.sqft.toLocaleString()} sq ft</span> : null}
                  {i.ask_for && <span>👤 Ask for <b>{i.ask_for}</b></span>}
                  {i.contractor && <span>🔨 {i.contractor}</span>}
                  {i.value ? <span>💲 {money(i.value)} job</span> : null}
                  {i.phone && <span>📞 <a href={`tel:${i.phone}`}>{i.phone}</a></span>}
                </div>
              )}
              {i.detail && i.source !== "news" && <p className="tc-detail muted">{i.detail}</p>}
              {i.opener && (
                <details className="tc-opener">
                  <summary>What to say at the door</summary>
                  <p>“{i.opener}”</p>
                </details>
              )}

              <div className="row tc-actions">
                {saved.has(i.id) ? (
                  <span className="muted">✓ In your pipeline</span>
                ) : (
                  <button className="small" disabled={busy === i.id} onClick={() => add(i)}>{busy === i.id ? "Adding…" : "Add to pipeline"}</button>
                )}
                {i.link && i.source !== "news" && <a className="small" href={i.link} target="_blank" rel="noopener noreferrer">{i.source === "licenses" ? "ABC record" : "Map"}</a>}
              </div>
            </article>
          ))}
        </div>
      )}

      {shown.length > limit && (
        <div className="row" style={{ justifyContent: "center", margin: "14px 0" }}>
          <button className="ghost" onClick={() => setLimit(limit + PAGE * 2)}>Show more ({shown.length - limit} left)</button>
        </div>
      )}
      {all.length > 0 && shown.length === 0 && (
        <div className="notice info">
          {onlyNew && newCount === 0 ? "Nothing new since you last looked." : "No leads match these filters."}
          {chips.length > 0 && <> Showing only: {chips.map((c) => c.label).join(", ")}.</>}{" "}
          <button className="small ghost" onClick={clearAll}>Show all {all.length}</button>
        </div>
      )}

      {limited && !pro && (
        <div className="notice info">
          Free accounts see the top few from each source. <Link href="/account/">HS Finest Sales Pro</Link> shows everything.
        </div>
      )}
    </div>
  );
}
