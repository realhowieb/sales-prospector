"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapPoint } from "@/components/LeadMap";
import { api, type Booking, type PipelineEntry, type SavedRoute } from "@/lib/api";
import { hoursFromNote, openState, parseHours } from "@/lib/hours";
import {
  addressFromNote, googleMapsLinks, located, lookupAddress, miles, orderRoute, routeMiles, splitOutliers, takeRouteStops, whereAmI,
  type Located, type Stop,
} from "@/lib/field";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

type Candidate = Stop & { entry?: PipelineEntry; due?: boolean; stage?: string; fresh?: boolean; booking_time?: string };
type PlanStop = { id: string; reason: string; tier: "must" | "high" | "normal" };
type Plan = { stops: PlanStop[]; summary: string; by: "ai" | "score" };
const PLAN_COUNTS = [5, 10, 15, 20, 25];
const COUNT_KEY = "fk.today.closest";   // the same stop count as Today's "Route the closest"
const CATS_KEY = "fk.route.categories"; // categories the rep added last time, picked again on the next visit
const savedCats = (): string[] => { try { const v = JSON.parse(localStorage.getItem(CATS_KEY) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
const keepCats = (cats: string[]) => { try { localStorage.setItem(CATS_KEY, JSON.stringify(cats)); } catch {} };
const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();

const today = () => new Date().toLocaleDateString("en-CA");

export default function RoutePage() {
  const [fromPicked, setFromPicked] = useState(false);
  const [cands, setCands] = useState<Candidate[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [useHere, setUseHere] = useState(false);
  const [here, setHere] = useState<{ lat: number; lon: number } | null>(null);
  const [route, setRoute] = useState<Located[] | null>(null);
  const [missing, setMissing] = useState<Candidate[]>([]);
  const [far, setFar] = useState<Located[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [routeName, setRouteName] = useState("");
  const [saved, setSaved] = useState<SavedRoute | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planCount, setPlanCount] = useState(15);
  const [cats, setCats] = useState<string[]>([]); // categories added on top of the due follow-ups

  useEffect(() => {
    const picked = new URLSearchParams(location.search).get("from") === "picked" ? takeRouteStops() : [];
    if (picked.length) {
      setFromPicked(true);
      setCands(picked);
      setChosen(new Set(picked.map((s) => s.id)));
      return;
    }
    api<{ entries: PipelineEntry[] }>("/v1/pipeline")
      .then(async (r) => {
        const t = today();
        const open = r.entries.filter((e) => e.stage !== "Won" && e.stage !== "Passed");
        // Today's bookings: fixed times the plan has to keep.
        const booked = await api<{ bookings: Booking[] }>("/v1/bookings").then((b) => b.bookings).catch(() => [] as Booking[]);
        const todays = booked.filter((b) => b.status === "booked" && new Date(b.starts_at).toLocaleDateString("en-CA") === t);
        const list: Candidate[] = open.map((e) => ({
          id: e.prospect_id, name: e.name || e.prospect_id, entry: e, stage: e.stage,
          address: e.address || addressFromNote(e.note || ""), lat: e.lat ?? null, lon: e.lon ?? null,
          due: Boolean(e.next_follow_up && e.next_follow_up <= t),
        }));
        for (const b of todays) {
          const id = b.prospect_id || `book-${b.id}`;
          const have = list.find((c) => c.id === id);
          if (have) Object.assign(have, { booking_time: hhmm(b.starts_at), due: true, name: `${have.name} · ${clock(b.starts_at)}` });
          else list.push({ id, name: `${b.name} · ${clock(b.starts_at)}`, address: b.address || "", lat: null, lon: null, due: true, booking_time: hhmm(b.starts_at) });
        }
        list.sort((a, b) => Number(b.due) - Number(a.due) || a.name.localeCompare(b.name));
        setCands(list);
        // Today's picks: every due follow-up, plus the categories added last time (if any leads still have them).
        const have = new Set(list.map((c) => c.entry?.category).filter(Boolean));
        const again = savedCats().filter((c) => have.has(c));
        setCats(again);
        setChosen(new Set(list.filter((c) => c.due || (c.entry?.category && again.includes(c.entry.category))).map((c) => c.id)));
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    try {
      const n = Number(localStorage.getItem(COUNT_KEY));
      if (PLAN_COUNTS.includes(n)) setPlanCount(n);
    } catch {}
  }, []);

  /** Plan my day: the most important stops, in that order, with a reason for each. */
  async function planDay() {
    setError("");
    setBusy("Getting your location…");
    let start: { lat: number; lon: number } | null = null;
    try {
      start = await whereAmI();
      setHere(start);
      setUseHere(true);
    } catch {}   // no location: plan anyway, from the first stop
    setBusy("Planning your day…");
    try {
      const p = await api<Plan>("/v1/route-plan", {
        method: "POST",
        body: {
          stops: planCount, start, today: today(), now: new Date().toTimeString().slice(0, 5),
          candidates: (cands ?? []).slice(0, 400).map((c) => ({
            id: c.id, name: c.entry?.name || c.name, category: c.entry?.category || "", address: c.address || null, stage: c.stage || "",
            next_follow_up: c.entry?.next_follow_up || null, outcome: c.entry?.outcome || null, call_attempts: c.entry?.call_attempts ?? null,
            last_contacted: c.entry?.last_contacted || null, note: c.entry?.note?.slice(0, 600) || null,
            lat: c.lat ?? null, lon: c.lon ?? null, booking_time: c.booking_time || null,
            ...(() => { const o = openState(parseHours(hoursFromNote(c.entry?.note))); return o ? { hours_today: o.today, open_now: o.label } : {}; })(),
          })),
        },
      });
      setPlan(p);
      setChosen(new Set(p.stops.map((x) => x.id)));
      await build(p.stops.map((x) => x.id), start, p);
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  }

  function locateMe(on: boolean) {
    setUseHere(on);
    if (!on) return setHere(null);
    if (!navigator.geolocation) {
      setError("This browser can't share your location.");
      setUseHere(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => setHere({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => {
        setError("Couldn't get your location. Allow location for this site, or start from the first stop.");
        setUseHere(false);
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
    );
  }

  /** `order`: keep the stops in this order (a plan, most important first) instead of the shortest drive. */
  async function build(order?: string[], start?: { lat: number; lon: number } | null, planned?: Plan) {
    setError("");
    setRoute(null);
    setSaved(null);
    setSaveError("");
    if (!planned) setPlan(null);
    const pickIds = order ? new Set(order) : chosen;
    const picks = (cands ?? []).filter((c) => pickIds.has(c.id));
    const ready: Located[] = [];
    const lost: Candidate[] = [];
    let n = 0;
    for (const c of picks) {
      if (located(c)) {
        ready.push(c);
        continue;
      }
      if (!c.address) {
        lost.push(c);
        continue;
      }
      setBusy(`Finding addresses on the map… ${++n} of ${picks.filter((p) => !located(p) && p.address).length}`);
      try {
        const hit = await lookupAddress(c.address);
        if (!hit) {
          lost.push(c);
          continue;
        }
        const found = { ...c, ...hit };
        ready.push(found);
        setCands((prev) => (prev ?? []).map((p) => (p.id === c.id ? found : p)));
        found.fresh = true;
      } catch (e) {
        setError((e as Error).message);
        lost.push(c);
      }
    }
    setBusy("");
    setMissing(lost);
    // A stop far from the others is usually a wrong address match; leave it out and say so.
    const [kept, away] = splitOutliers(ready);
    setFar(away);
    // Remember looked-up spots on the lead so the next route skips the lookup (only ones that made the cut).
    for (const s of kept as (Candidate & Located & { fresh?: boolean })[]) if (s.fresh && s.entry && s.address) remember(s.entry, s.address, s);
    if (kept.length < 1) {
      setError("None of the picked leads have an address we could find. Add an address to those leads in My Pipeline and try again.");
      return;
    }
    if (order) {
      const rank = new Map(order.map((id, i) => [id, i]));
      setRoute([...kept].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999)));
    } else setRoute(orderRoute(kept, start !== undefined ? start : useHere ? here : null));
    if (!routeName) setRouteName(defaultRouteName(kept));
  }

  async function saveRoute() {
    if (!route) return;
    setSaving(true);
    setSaveError("");
    try {
      setSaved(await api<SavedRoute>("/v1/routes", {
        method: "POST",
        body: {
          name: routeName.trim() || defaultRouteName(route),
          stops: route.map((s) => ({ id: s.id, name: s.name, address: s.address || "", lat: s.lat, lon: s.lon })),
          start: useHere && here ? here : null,
        },
      }));
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const why = useMemo(() => new Map((plan?.stops ?? []).map((x) => [x.id, x])), [plan]);
  const links = useMemo(() => (route ? googleMapsLinks(route) : []), [route]);
  const points = useMemo<MapPoint[]>(
    () => (route ?? []).map((s) => ({ id: s.id, lat: s.lat, lon: s.lon, label: s.name, detail: s.address || "", heat: "" })),
    [route],
  );

  if (!cands) {
    return (
      <div className="page">
        <h1>Knock route</h1>
        {error ? <div className="notice error">{error}</div> : <p className="muted">Loading your leads…</p>}
      </div>
    );
  }

  const toggle = (id: string) => setChosen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const dueIds = cands.filter((c) => c.due).map((c) => c.id);
  const catCount = new Map<string, number>();
  for (const c of cands) if (c.entry?.category) catCount.set(c.entry.category, (catCount.get(c.entry.category) ?? 0) + 1);
  const catList = [...catCount.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const inCat = (cat: string) => cands.filter((c) => c.entry?.category === cat).map((c) => c.id);
  const addCat = (cat: string) => {
    if (!cat || cats.includes(cat)) return;
    const next = [...cats, cat];
    setCats(next);
    keepCats(next);
    setChosen((prev) => new Set([...prev, ...inCat(cat)]));
  };
  const dropCat = (cat: string) => {
    const next = cats.filter((c) => c !== cat);
    setCats(next);
    keepCats(next);
    const gone = new Set(inCat(cat));
    // A due follow-up stays picked even if it's in that category.
    setChosen((prev) => new Set([...prev].filter((id) => !gone.has(id) || dueIds.includes(id))));
  };
  const todayPicks = () => {
    const keep = new Set(cats);
    setChosen(new Set(cands.filter((c) => c.due || (c.entry?.category && keep.has(c.entry.category))).map((c) => c.id)));
  };

  return (
    <div className="page">
      <div className="row" style={{ alignItems: "baseline" }}>
        <h1 style={{ flex: 1 }}>Knock route</h1>
        <Link href="/routes/">Saved routes →</Link>
      </div>
      <p className="lede">Pick the stops, and FirstKnock puts them in driving order. Open the whole route in Google Maps with one tap, or save it to knock later.</p>
      {error && <div className="notice error">{error}</div>}
      {!cands.length && (
        <div className="notice info">
          No open leads to route yet. Save some from <Link href="/today/">Today</Link>, <Link href="/leads/">Trigger Leads</Link> or <Link href="/discover/">Discover</Link>,
          or tick leads there and click 🧭 Route.
        </div>
      )}

      {cands.length > 0 && (
        <div className="panel plan-day">
          <div className="row">
            <div style={{ flex: "1 1 260px" }}>
              <b>✨ Plan my day</b>
              <div className="muted" style={{ fontSize: "0.85rem" }}>
                Picks your most important stops and puts them in order: bookings at their time, overdue and due follow-ups, &quot;come back&quot; doors, then your strongest leads, without zigzagging.
              </div>
            </div>
            <select aria-label="Stops to plan" value={planCount} disabled={Boolean(busy)}
              onChange={(e) => { const n = Number(e.target.value); setPlanCount(n); try { localStorage.setItem(COUNT_KEY, String(n)); } catch {} }}>
              {PLAN_COUNTS.map((n) => <option key={n} value={n}>{n} stops</option>)}
            </select>
            <button disabled={Boolean(busy)} onClick={planDay}>{busy ? "Planning…" : "✨ Plan my day"}</button>
          </div>
        </div>
      )}

      {cands.length > 0 && (
        <div className="panel">
          <div className="row" style={{ marginBottom: 8 }}>
            <b>{fromPicked ? "Leads you picked" : "Your open leads"}</b>
            <span className="muted">{chosen.size} of {cands.length} picked</span>
            <span style={{ flex: 1 }} />
            {!fromPicked && (dueIds.length > 0 || cats.length > 0) && (
              <button className="small ghost" onClick={todayPicks}
                title="Follow-ups due today or overdue, plus the categories below">📅 Today</button>
            )}
            {!fromPicked && dueIds.length > 0 && (
              <button className="small ghost" onClick={() => setChosen(new Set(dueIds))}>Call list only</button>
            )}
            <button className="small ghost" onClick={() => setChosen(new Set(cands.map((c) => c.id)))}>All</button>
            <button className="small ghost" onClick={() => setChosen(new Set())}>None</button>
          </div>
          {!fromPicked && catList.length > 0 && (
            <div className="row route-cats" style={{ marginBottom: 8, gap: 6 }}>
              <select aria-label="Add a category to today's route" value="" onChange={(e) => addCat(e.target.value)}>
                <option value="">+ Add a category…</option>
                {catList.filter(([c]) => !cats.includes(c)).map(([c, n]) => <option key={c} value={c}>{c} ({n})</option>)}
              </select>
              {cats.map((c) => (
                <span key={c} className="tag">
                  {c} ({catCount.get(c) ?? 0}){" "}
                  <button className="small ghost" aria-label={`Take ${c} off`} onClick={() => dropCat(c)} style={{ padding: "0 4px" }}>×</button>
                </span>
              ))}
              {cats.length > 0 && <span className="muted" style={{ fontSize: "0.85rem" }}>Picked again next time, with the due follow-ups.</span>}
            </div>
          )}
          <ul className="stop-pick">
            {cands.map((c) => (
              <li key={c.id}>
                <label className="check-label">
                  <input type="checkbox" checked={chosen.has(c.id)} onChange={() => toggle(c.id)} />
                  <b>{c.name}</b>
                </label>
                <span className="muted">
                  {c.address || (located(c) ? "On the map" : "No address yet")}
                  {c.due ? " · due" : ""}{c.stage ? ` · ${c.stage}` : ""}{c.entry?.category ? ` · ${c.entry.category}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <div className="row" style={{ marginTop: 12 }}>
            <label className="check-label">
              <input type="checkbox" checked={useHere} onChange={(e) => locateMe(e.target.checked)} /> Start from where I am
            </label>
            <span style={{ flex: 1 }} />
            <button disabled={chosen.size < 1 || Boolean(busy) || (useHere && !here)} onClick={() => build()}>
              {busy ? "Working…" : `Build route (${chosen.size})`}
            </button>
          </div>
          {busy && <p className="muted" style={{ marginBottom: 0 }}>{busy}</p>}
        </div>
      )}

      {route && (
        <>
          <div className="stats">
            <div className="stat"><b>{route.length}</b><span>Stops</span></div>
            <div className="stat"><b>{routeMiles(route, useHere ? here : null).toFixed(1)}</b><span>Miles, straight line</span></div>
          </div>
          <div className="panel save-route">
            {saved ? (
              <p style={{ margin: 0 }}>
                ✅ Saved as <b>{saved.name}</b>. <Link href={`/routes/view/?id=${saved.id}`}>Open it</Link> to check off stops as you knock,
                on this device or your phone.
              </p>
            ) : (
              <form className="row" onSubmit={(e) => { e.preventDefault(); saveRoute(); }}>
                <label style={{ flex: "1 1 240px" }}>Save this route as
                  <input value={routeName} onChange={(e) => setRouteName(e.target.value)} maxLength={80} placeholder="e.g. Tuesday – Redwood City" />
                </label>
                <button disabled={saving}>{saving ? "Saving…" : "💾 Save route"}</button>
              </form>
            )}
            {saveError && <div className="notice error">{saveError}{/Upgrade|upgrade/.test(saveError) && <> <Link href="/account/">See plans</Link></>}</div>}
          </div>
          <div className="row route-links">
            {links.map((href, i) => (
              <a key={href} className="button" href={href} target="_blank" rel="noopener noreferrer">
                🧭 Open in Google Maps{links.length > 1 ? ` · part ${i + 1} of ${links.length}` : ""}
              </a>
            ))}
          </div>
          {links.length > 1 && <p className="muted">Google Maps takes about 9 stops per link, so long routes come in parts. Each part starts from where you are: open the next one when you finish the last.</p>}
          {plan && (
            <div className="notice info plan-summary">
              <b>{plan.by === "ai" ? "✨ Planned for you" : "Planned by priority"}:</b> {plan.summary}{" "}
              <button className="small ghost" onClick={() => { setPlan(null); setRoute((r) => (r ? orderRoute(r, useHere ? here : null) : r)); }}>
                Shortest drive instead
              </button>
            </div>
          )}
          <LeadMap points={points} route start={useHere ? here : null} />
          <ol className="route-list">
            {route.map((s, i) => {
              const prev = i ? route[i - 1] : useHere ? here : null;
              return (
                <li key={s.id}>
                  <b>{s.name}</b>
                  {(() => { const o = openState(parseHours(hoursFromNote((s as Candidate).entry?.note))); return o ? <span className={`open-state ${o.kind}`} title={`Today: ${o.today}`}>🕒 {o.label}</span> : null; })()}
                  {why.get(s.id) && <span className={`plan-why ${why.get(s.id)!.tier}`}>{why.get(s.id)!.tier === "must" ? "⏰ " : why.get(s.id)!.tier === "high" ? "⭐ " : ""}{why.get(s.id)!.reason}</span>}
                  <span className="muted">{[s.address, prev && `${miles(prev, s).toFixed(1)} mi`].filter(Boolean).join(" · ")}</span>
                </li>
              );
            })}
          </ol>
          {far.length > 0 && (
            <div className="notice info">
              Left out {far.length} that landed far from the others (probably a wrong address match): {far.map((m) => m.name).join(", ")}.
              Fix the address in My Pipeline and build again.
            </div>
          )}
          {missing.length > 0 && (
            <div className="notice info">
              Couldn&apos;t place {missing.length} on the map: {missing.map((m) => m.name).join(", ")}. Add a street address to them in My Pipeline (the Address box on each lead).
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Save a looked-up location on the lead so the next route doesn't look it up again. Best effort. */
function remember(e: PipelineEntry, address: string, at: { lat: number; lon: number }) {
  api(`/v1/pipeline/${encodeURIComponent(e.prospect_id)}`, {
    method: "PUT",
    body: {
      name: e.name, category: e.category, stage: e.stage, note: e.note ?? "", next_follow_up: e.next_follow_up || null,
      outcome: e.outcome ?? "", address: address.slice(0, 300), lat: at.lat, lon: at.lon,
    },
  }).catch(() => {});
}

/** "Sat, Nov 29 · Redwood City": the day and the town most stops are in. */
function defaultRouteName(stops: Stop[]): string {
  const day = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const towns = new Map<string, number>();
  for (const s of stops) {
    const town = (s.address || "").split(",").slice(1).join(",").trim().replace(/\s+CA\b.*$/i, "");
    if (town) towns.set(town, (towns.get(town) ?? 0) + 1);
  }
  const top = [...towns.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return top ? `${day} · ${top}` : `${day} route`;
}
