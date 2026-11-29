"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { MapPoint } from "@/components/LeadMap";
import { api, type PipelineEntry, type SavedRoute } from "@/lib/api";
import { googleMapsLinks, miles, orderRoute, routeMiles, visitBody, VISITS, type Visit } from "@/lib/field";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** One saved route: the map, Google Maps links for the stops still to knock, and a check-off list. */
export default function SavedRouteView() {
  const [id, setId] = useState<string | null>(null);
  const [route, setRoute] = useState<SavedRoute | null>(null);
  const [leads, setLeads] = useState<Map<string, PipelineEntry>>(new Map());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);

  useEffect(() => {
    const rid = new URLSearchParams(location.search).get("id");
    setId(rid);
    if (!rid) return setError("No route picked.");
    api<SavedRoute>(`/v1/routes/${encodeURIComponent(rid)}`).then(setRoute).catch((e) => setError((e as Error).message));
    api<{ entries: PipelineEntry[] }>("/v1/pipeline")
      .then((r) => setLeads(new Map(r.entries.map((e) => [e.prospect_id, e]))))
      .catch(() => {});
  }, []);

  const left = useMemo(() => (route ? route.stops.filter((s) => !route.visits[s.id]) : []), [route]);
  const links = useMemo(() => googleMapsLinks(left, route?.start ?? null), [left, route?.start]);
  const points = useMemo<MapPoint[]>(
    () => (route?.stops ?? []).map((s) => ({ id: s.id, lat: s.lat, lon: s.lon, label: s.name, detail: s.address, heat: route?.visits[s.id] ? "Done" : "" })),
    [route],
  );

  if (!route) {
    return (
      <div className="page">
        <p><Link href="/routes/">← Saved routes</Link></p>
        {error ? <div className="notice error">{error}</div> : <p className="muted">Loading route…</p>}
      </div>
    );
  }

  const put = async (body: unknown, label: string) => {
    setBusy(label);
    setError("");
    try {
      setRoute(await api<SavedRoute>(`/v1/routes/${id}`, { method: "PUT", body }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  /** Log the visit on the lead (saving it to the pipeline if needed), then tick the stop. */
  const knock = async (stopId: string, v: Visit) => {
    const stop = route.stops.find((s) => s.id === stopId)!;
    setBusy(stopId);
    setError("");
    try {
      const entry = leads.get(stopId);
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(stopId)}`, { method: "PUT", body: visitBody(stop, v, entry) });
      setLeads((m) => new Map(m).set(stopId, { ...(entry ?? {}), ...saved } as PipelineEntry));
      setRoute(await api<SavedRoute>(`/v1/routes/${id}/visit`, { method: "POST", body: { stop_id: stopId, outcome: v.label } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const undo = async (stopId: string) => {
    setBusy(stopId);
    try {
      setRoute(await api<SavedRoute>(`/v1/routes/${id}/visit`, { method: "POST", body: { stop_id: stopId, outcome: null } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  /** Re-sort the stops still to knock, starting from where the rep is now. */
  const resortFromHere = () => {
    if (!navigator.geolocation) return setError("This browser can't share your location.");
    setBusy("resort");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const here = { lat: p.coords.latitude, lon: p.coords.longitude };
        const done = route.stops.filter((s) => route.visits[s.id]);
        put({ stops: [...done, ...orderRoute(left, here)], start: here }, "resort");
      },
      () => { setBusy(""); setError("Couldn't get your location. Allow location for this site and try again."); },
      { timeout: 15000, maximumAge: 300000 },
    );
  };

  const remove = async (stopId: string) => put({ stops: route.stops.filter((s) => s.id !== stopId) }, stopId);
  const done = route.stops.length - left.length;
  const nextId = left[0]?.id;

  return (
    <div className="page" style={{ maxWidth: 1000 }}>
      <p style={{ margin: "0 0 6px" }}><Link href="/routes/">← Saved routes</Link></p>
      {renaming !== null ? (
        <form className="row" onSubmit={(e) => { e.preventDefault(); put({ name: renaming }, "name").then(() => setRenaming(null)); }}>
          <input value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={80} required style={{ flex: "1 1 240px" }} />
          <button className="small" disabled={!!busy}>Save</button>
          <button type="button" className="small ghost" onClick={() => setRenaming(null)}>Cancel</button>
        </form>
      ) : (
        <div className="row" style={{ alignItems: "baseline" }}>
          <h1 style={{ flex: 1 }}>{route.name}</h1>
          <button className="small ghost" onClick={() => setRenaming(route.name)}>Rename</button>
        </div>
      )}
      {error && <div className="notice error">{error}</div>}

      <div className="stats">
        <div className="stat"><b>{done} / {route.stops.length}</b><span>Stops knocked</span></div>
        <div className="stat"><b>{routeMiles(left, route.start).toFixed(1)}</b><span>Miles left, straight line</span></div>
      </div>
      <div className="progress" aria-hidden="true"><span style={{ width: `${(done / route.stops.length) * 100}%` }} /></div>

      {left.length > 0 ? (
        <>
          <div className="row route-links">
            {links.map((href, i) => (
              <a key={href} className="button" href={href} target="_blank" rel="noopener noreferrer">
                🧭 {done ? "Remaining stops" : "Open"} in Google Maps{links.length > 1 ? ` · part ${i + 1} of ${links.length}` : ""}
              </a>
            ))}
            <button className="ghost" disabled={!!busy} onClick={resortFromHere}>{busy === "resort" ? "Re-sorting…" : "📍 Re-sort from where I am"}</button>
          </div>
          {links.length > 1 && <p className="muted">Google Maps takes about 10 stops per link, so long routes come in parts.</p>}
        </>
      ) : (
        <div className="notice ok">🎉 Every stop on this route is knocked. Your visits are logged in <Link href="/pipeline/">My Pipeline</Link>.</div>
      )}

      <LeadMap points={points} route start={route.start} />

      <ol className="route-stops">
        {route.stops.map((s, i) => {
          const v = route.visits[s.id];
          const prev = i ? route.stops[i - 1] : route.start;
          return (
            <li key={s.id} className={v ? "done" : s.id === nextId ? "next" : ""}>
              <span className="num">{v ? "✓" : i + 1}</span>
              <span>
                <b>{s.name}</b>
                <span className="muted"> · {[s.address, prev && `${miles(prev, s).toFixed(1)} mi`].filter(Boolean).join(" · ")}</span>
                {v ? (
                  <div className="visit">
                    <span className="tag">{v.outcome} · {at(v.at)}</span>
                    <button className="small ghost undo" disabled={busy === s.id} onClick={() => undo(s.id)}>Undo</button>
                  </div>
                ) : (
                  <div className="visit" role="group" aria-label={`Log a visit at ${s.name}`}>
                    {VISITS.map((visit) => (
                      <button key={visit.label} className="small ghost" disabled={busy === s.id} onClick={() => knock(s.id, visit)}>{visit.label}</button>
                    ))}
                    <button className="small ghost" disabled={busy === s.id} onClick={() => remove(s.id)} title="Take this stop off the route">Skip</button>
                  </div>
                )}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="row" style={{ marginTop: 16 }}>
        {done > 0 && <button className="small ghost" disabled={!!busy} onClick={() => { if (confirm("Clear every check-off on this route? Visits already logged stay on your leads.")) put({ reset_visits: true }, "reset"); }}>Start over</button>}
        <span style={{ flex: 1 }} />
        <button className="small ghost" onClick={async () => {
          if (!confirm(`Delete "${route.name}"? Visits you logged stay on your leads.`)) return;
          try { await api(`/v1/routes/${id}`, { method: "DELETE" }); location.assign("/routes/"); } catch (e) { setError((e as Error).message); }
        }}>Delete route</button>
      </div>
    </div>
  );
}
