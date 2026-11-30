"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapPoint } from "@/components/LeadMap";
import { api, type PipelineEntry, type SavedRoute } from "@/lib/api";
import {
  addressFromNote, googleMapsLinks, located, lookupAddress, miles, orderRoute, routeMiles, splitOutliers, takeRouteStops,
  type Located, type Stop,
} from "@/lib/field";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

type Candidate = Stop & { entry?: PipelineEntry; due?: boolean; stage?: string; fresh?: boolean };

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

  useEffect(() => {
    const picked = new URLSearchParams(location.search).get("from") === "picked" ? takeRouteStops() : [];
    if (picked.length) {
      setFromPicked(true);
      setCands(picked);
      setChosen(new Set(picked.map((s) => s.id)));
      return;
    }
    api<{ entries: PipelineEntry[] }>("/v1/pipeline")
      .then((r) => {
        const t = today();
        const open = r.entries.filter((e) => e.stage !== "Won" && e.stage !== "Passed");
        const list: Candidate[] = open.map((e) => ({
          id: e.prospect_id, name: e.name || e.prospect_id, entry: e, stage: e.stage,
          address: e.address || addressFromNote(e.note || ""), lat: e.lat ?? null, lon: e.lon ?? null,
          due: Boolean(e.next_follow_up && e.next_follow_up <= t),
        }));
        list.sort((a, b) => Number(b.due) - Number(a.due) || a.name.localeCompare(b.name));
        setCands(list);
        setChosen(new Set(list.filter((c) => c.due).map((c) => c.id)));
      })
      .catch((e) => setError((e as Error).message));
  }, []);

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

  async function build() {
    setError("");
    setRoute(null);
    setSaved(null);
    setSaveError("");
    const picks = (cands ?? []).filter((c) => chosen.has(c.id));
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
    setRoute(orderRoute(kept, useHere ? here : null));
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

  const links = useMemo(() => (route ? googleMapsLinks(route, useHere ? here : null) : []), [route, here, useHere]);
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
        <div className="panel">
          <div className="row" style={{ marginBottom: 8 }}>
            <b>{fromPicked ? "Leads you picked" : "Your open leads"}</b>
            <span className="muted">{chosen.size} of {cands.length} picked</span>
            <span style={{ flex: 1 }} />
            {!fromPicked && dueIds.length > 0 && (
              <button className="small ghost" onClick={() => setChosen(new Set(dueIds))}>Call list only</button>
            )}
            <button className="small ghost" onClick={() => setChosen(new Set(cands.map((c) => c.id)))}>All</button>
            <button className="small ghost" onClick={() => setChosen(new Set())}>None</button>
          </div>
          <ul className="stop-pick">
            {cands.map((c) => (
              <li key={c.id}>
                <label className="check-label">
                  <input type="checkbox" checked={chosen.has(c.id)} onChange={() => toggle(c.id)} />
                  <b>{c.name}</b>
                </label>
                <span className="muted">
                  {c.address || (located(c) ? "On the map" : "No address yet")}
                  {c.due ? " · due" : ""}{c.stage ? ` · ${c.stage}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <div className="row" style={{ marginTop: 12 }}>
            <label className="check-label">
              <input type="checkbox" checked={useHere} onChange={(e) => locateMe(e.target.checked)} /> Start from where I am
            </label>
            <span style={{ flex: 1 }} />
            <button disabled={chosen.size < 1 || Boolean(busy) || (useHere && !here)} onClick={build}>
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
          {links.length > 1 && <p className="muted">Google Maps takes about 10 stops per link, so long routes come in parts. Each part starts where the last one ended.</p>}
          <LeadMap points={points} route start={useHere ? here : null} />
          <ol className="route-list">
            {route.map((s, i) => {
              const prev = i ? route[i - 1] : useHere ? here : null;
              return (
                <li key={s.id}>
                  <b>{s.name}</b>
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
