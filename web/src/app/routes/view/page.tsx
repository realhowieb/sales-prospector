"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { MapPoint } from "@/components/LeadMap";
import QuickNote from "@/components/QuickNote";
import { api, type PipelineEntry, type SavedRoute } from "@/lib/api";
import { googleMapsLinks, miles, orderRoute, routeMiles, visitBody, VISITS, type Visit } from "@/lib/field";
import { flushOutbox, isOffline, leadsCopy, outbox, queueVisit, routeCopy, saveLeadsCopy, saveRouteCopy } from "@/lib/offline";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

const dayFrom = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toLocaleDateString("en-CA"); };
const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** One saved route: the map, Google Maps links for the stops still to knock, and a check-off list. */
export default function SavedRouteView() {
  const [id, setId] = useState<string | null>(null);
  const [route, setRoute] = useState<SavedRoute | null>(null);
  const [leads, setLeads] = useState<Map<string, PipelineEntry>>(new Map());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [savedCopy, setSavedCopy] = useState(false); // showing the copy kept on this phone (no signal)
  const [waiting, setWaiting] = useState(0); // door visits queued while offline
  const [noteFor, setNoteFor] = useState<{ id: string; why: string } | null>(null); // the quick note after someone answered
  const [skipping, setSkipping] = useState<string | null>(null); // the stop whose Skip choices are open

  // Keep a copy of the route on the phone every time it changes, so it opens without signal.
  const show = (r: SavedRoute) => { saveRouteCopy(r); setRoute(r); };

  useEffect(() => {
    const rid = new URLSearchParams(location.search).get("id");
    setId(rid);
    if (!rid) return setError("No route picked.");
    const load = async () => {
      await flushOutbox().catch(() => 0); // anything queued last time goes first, so the route comes back up to date
      setWaiting(outbox().filter((q) => q.routeId === rid).length);
      try {
        show(await api<SavedRoute>(`/v1/routes/${encodeURIComponent(rid)}`));
        setSavedCopy(false);
      } catch (e) {
        const copy = routeCopy(rid);
        if (isOffline(e) && copy) { setRoute(withQueued(copy, rid)); setSavedCopy(true); }
        else setError((e as Error).message);
      }
      api<{ entries: PipelineEntry[] }>("/v1/pipeline")
        .then((r) => { saveLeadsCopy(r.entries); setLeads(new Map(r.entries.map((e) => [e.prospect_id, e]))); })
        .catch(() => setLeads(new Map(leadsCopy().map((e) => [e.prospect_id, e]))));
    };
    load();
    const back = () => load();
    window.addEventListener("online", back);
    window.addEventListener("fk-outbox-sent", back);
    return () => { window.removeEventListener("online", back); window.removeEventListener("fk-outbox-sent", back); };
  }, []);

  const left = useMemo(() => (route ? route.stops.filter((s) => !route.visits[s.id]) : []), [route]);
  const links = useMemo(() => googleMapsLinks(left), [left]);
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
      show(await api<SavedRoute>(`/v1/routes/${id}`, { method: "PUT", body }));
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
    const entry = leads.get(stopId);
    const lead = visitBody(stop, v, entry);
    try {
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(stopId)}`, { method: "PUT", body: lead });
      setLeads((m) => new Map(m).set(stopId, { ...(entry ?? {}), ...saved } as PipelineEntry));
      show(await api<SavedRoute>(`/v1/routes/${id}/visit`, { method: "POST", body: { stop_id: stopId, outcome: v.label } }));
      if (v.label === "Talked to owner" || v.label === "Come back") setNoteFor({ id: stopId, why: v.label });
    } catch (e) {
      if (isOffline(e) && id) {
        // No signal: keep the visit on the phone and tick the stop now; it's sent when signal returns.
        // The knock id inside `lead` means a visit that half-went-through still counts once.
        queueVisit({ routeId: id, stopId, outcome: v.label, lead });
        const ticked = { ...route, visits: { ...route.visits, [stopId]: { outcome: v.label, at: new Date().toISOString() } } };
        saveRouteCopy(ticked);
        setRoute(ticked);
        setWaiting((n) => n + 1);
      } else setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  /** The quick note goes on top of the lead's note, with the follow-up date. */
  const saveQuickNote = async (stopId: string, line: string, followUp: string | null) => {
    const e = leads.get(stopId);
    if (!e) return false;
    const body = { name: e.name, category: e.category ?? "", stage: e.stage, outcome: e.outcome ?? "", next_follow_up: followUp,
      note: (line ? `${line}${e.note ? `\n${e.note}` : ""}` : e.note ?? "").slice(0, 4000) };
    try {
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(stopId)}`, { method: "PUT", body });
      setLeads((m) => new Map(m).set(stopId, { ...e, ...saved }));
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  };

  const undo = async (stopId: string) => {
    setBusy(stopId);
    try {
      show(await api<SavedRoute>(`/v1/routes/${id}/visit`, { method: "POST", body: { stop_id: stopId, outcome: null } }));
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

  /** Skip a stop and move the lead's follow-up, so a skipped door comes back instead of dropping out of sight. */
  const skipUntil = async (stopId: string, days: number) => {
    const e = leads.get(stopId);
    if (!e) return remove(stopId);
    const when = dayFrom(days);
    const line = `${dayFrom(0)} · Skipped on route "${route.name}", follow up ${shortDay(when)}`;
    setBusy(stopId);
    setError("");
    const body = { name: e.name, category: e.category ?? "", stage: e.stage, outcome: e.outcome ?? "", next_follow_up: when,
      note: `${line}${e.note ? `\n${e.note}` : ""}`.slice(0, 4000) };
    try {
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(stopId)}`, { method: "PUT", body });
      setLeads((m) => new Map(m).set(stopId, { ...e, ...saved }));
    } catch (err) {
      setBusy("");
      return setError(isOffline(err) ? "No signal: couldn't move the follow-up. Try Skip again when you're back online." : (err as Error).message);
    }
    setSkipping(null);
    await remove(stopId);
  };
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
      {savedCopy && <div className="notice info">📴 No signal: showing the copy saved on this phone. You can keep checking off stops.</div>}
      {waiting > 0 && <div className="notice info">⏳ {waiting} door visit{waiting === 1 ? "" : "s"} saved on this phone, sending when you&apos;re back online.</div>}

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
          {links.length > 1 && <p className="muted">Google Maps takes about 9 stops per link, so long routes come in parts. Each part starts from where you are: open the next one when you finish the last.</p>}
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
                ) : skipping === s.id ? (
                  <div className="visit" role="group" aria-label={`Skip ${s.name}`}>
                    <span className="muted">Skip and follow up:</span>
                    {leads.get(s.id) && <>
                      <button className="small" disabled={busy === s.id} onClick={() => skipUntil(s.id, 1)}>Tomorrow</button>
                      <button className="small ghost" disabled={busy === s.id} onClick={() => skipUntil(s.id, 7)}>Next week</button>
                    </>}
                    <button className="small ghost" disabled={busy === s.id} onClick={() => { setSkipping(null); remove(s.id); }}
                      title="Take it off this route and leave the lead as it is">{leads.get(s.id) ? "Just skip" : "Skip"}</button>
                    <button className="small ghost" disabled={busy === s.id} onClick={() => setSkipping(null)}>Cancel</button>
                    {leads.get(s.id)?.next_follow_up && <span className="muted" style={{ fontSize: "0.85rem" }}>Follow-up now {shortDay(leads.get(s.id)!.next_follow_up!)}</span>}
                  </div>
                ) : (
                  <div className="visit" role="group" aria-label={`Log a visit at ${s.name}`}>
                    {VISITS.map((visit) => (
                      <button key={visit.label} className="small ghost" disabled={busy === s.id} onClick={() => knock(s.id, visit)}>{visit.label}</button>
                    ))}
                    <button className="small ghost" disabled={busy === s.id} onClick={() => setSkipping(s.id)} title="Take this stop off the route">Skip</button>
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
      {noteFor && leads.get(noteFor.id) && (
        <QuickNote key={noteFor.id} business={leads.get(noteFor.id)!.name || noteFor.id} why={noteFor.why}
          followUp={leads.get(noteFor.id)!.next_follow_up} onSave={(line, follow) => saveQuickNote(noteFor.id, line, follow)}
          onClose={() => setNoteFor(null)} />
      )}
    </div>
  );
}

/** The saved copy, with visits still waiting in the outbox ticked (they happened; they just haven't been sent). */
function withQueued(route: SavedRoute, routeId: string): SavedRoute {
  const visits = { ...route.visits };
  for (const q of outbox()) if (q.routeId === routeId) visits[q.stopId] = { outcome: q.outcome, at: q.queuedAt };
  return { ...route, visits };
}
