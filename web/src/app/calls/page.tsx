"use client";

import { useEffect, useMemo, useState } from "react";
import PipelineTabs from "@/components/PipelineTabs";
import QuickNote from "@/components/QuickNote";
import { api, ApiError, type PipelineEntry, type SavedRoute, type SavedRouteSummary } from "@/lib/api";
import { addressFromNote, localDate, saveRouteStops } from "@/lib/field";
import { hoursFromNote, openState, parseHours } from "@/lib/hours";
import { usePlan } from "@/lib/plan";
import { useTrade } from "@/lib/trades";

type From = "due" | "route" | "open";
type Row = { id: string; name: string; address: string; phone: string; lat: number | null; lon: number | null; entry?: PipelineEntry; why: string };
type Found = Record<string, { phone: string; hours?: string; source: "map" | "web"; where?: string }>;

const SCRIPT_KEY = "fk.calls.script";
const OUTCOMES = [
  { id: "come", label: "✅ Come by", log: "Call: come by", visit: true },
  { id: "none", label: "📞 No answer", log: "Call: no answer", visit: true },
  { id: "later", label: "🔁 Call back", log: "Call: call back later", visit: true },
  { id: "no", label: "✕ Not interested", log: "Not interested", visit: false },
] as const;
type Outcome = (typeof OUTCOMES)[number]["id"] | "texted" | "emailed";
const MSG_KEY = "fk.calls.message";
const ME_KEY = "fk.calls.me";
const defaultMessage = (sells: string) =>
  `Hi {business}, this is {me}{company}. I'll be near {street} {when} and would love to stop by for 5 minutes about ${sells}. Does that work? Thanks!`;
const emailOf = (note: string | null | undefined) => /^Email:\s*(\S+@\S+)/im.exec(note ?? "")?.[1] ?? "";
/** "408 South California Avenue, Palo Alto" -> "South California Avenue" (the street, for "I'll be near …"). */
const streetOf = (address: string) => address.split(",")[0].replace(/^\s*\d+[a-z]?\s+/i, "").replace(/\s+(ste|suite|unit|#).*$/i, "").trim();

const defaultScript = (company: string, sells: string) =>
  `Hi, is this {business}? This is {me}${company ? ` with ${company}` : ""}. I'm in your area today and wanted to stop by for five minutes about ${sells}. Is the owner or manager in this afternoon?`;

/** Call ahead: phone the day's stops before driving, then knock on the ones worth visiting. */
export default function CallAhead() {
  const { pro } = usePlan();
  const trade = useTrade();
  const [from, setFrom] = useState<From>("due");
  const [entries, setEntries] = useState<PipelineEntry[] | null>(null);
  const [noteFor, setNoteFor] = useState<{ id: string; why: string } | null>(null); // quick note after a call that went somewhere
  const [routes, setRoutes] = useState<SavedRouteSummary[]>([]);
  const [routeId, setRouteId] = useState<number | null>(null);
  const [route, setRoute] = useState<SavedRoute | null>(null);
  const [found, setFound] = useState<Found>({});
  const [missed, setMissed] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Record<string, Outcome>>({});
  const [script, setScript] = useState("");
  const [message, setMessage] = useState("");
  const [me, setMe] = useState({ name: "", company: "" });
  const [when, setWhen] = useState("this afternoon");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const today = localDate();

  useEffect(() => {
    api<{ entries: PipelineEntry[] }>("/v1/pipeline").then((r) => setEntries(r.entries)).catch((e) => setMsg({ kind: "error", text: (e as Error).message }));
    api<{ routes: SavedRouteSummary[] }>("/v1/routes").then((r) => { setRoutes(r.routes); if (r.routes[0]) setRouteId(r.routes[0].id); }).catch(() => {});
    try {
      setScript(localStorage.getItem(SCRIPT_KEY) || "");
      setMessage(localStorage.getItem(MSG_KEY) || "");
      const saved = JSON.parse(localStorage.getItem(ME_KEY) || "null");
      if (saved) setMe(saved);
      else {   // first time: your name and company from Closer, if you've set them there
        api<{ profile: { rep_name: string; company: string } }>("/v1/closer-profile")
          .then((r) => setMe({ name: r.profile.rep_name || "", company: r.profile.company || "" })).catch(() => {});
      }
    } catch {}
  }, []);
  useEffect(() => {
    if (from !== "route" || !routeId) return;
    api<SavedRoute>(`/v1/routes/${routeId}`).then(setRoute).catch((e) => setMsg({ kind: "error", text: (e as Error).message }));
  }, [from, routeId]);

  const byId = useMemo(() => new Map((entries ?? []).map((e) => [e.prospect_id, e])), [entries]);
  const rows: Row[] = useMemo(() => {
    const open = (entries ?? []).filter((e) => e.stage !== "Won" && e.stage !== "Passed" && !/not interested/i.test(e.outcome ?? ""));
    const fromEntry = (e: PipelineEntry, why: string): Row => ({ id: e.prospect_id, name: e.name || e.prospect_id, entry: e, why,
      address: e.address || addressFromNote(e.note || ""), phone: e.phone || "", lat: e.lat ?? null, lon: e.lon ?? null });
    if (from === "route") {
      return (route?.stops ?? []).map((s) => {
        const e = byId.get(s.id);
        return e ? fromEntry(e, e.stage) : { id: s.id, name: s.name, address: s.address, phone: "", lat: s.lat, lon: s.lon, why: "On the route" };
      });
    }
    if (from === "due") {
      return open.filter((e) => e.next_follow_up && e.next_follow_up <= today)
        .sort((a, b) => (a.next_follow_up ?? "").localeCompare(b.next_follow_up ?? ""))
        .map((e) => fromEntry(e, e.next_follow_up! < today ? `Follow-up overdue (${e.next_follow_up})` : "Follow-up due today"));
    }
    return open.map((e) => fromEntry(e, e.stage));
  }, [from, entries, route, byId, today]);

  const phoneOf = (r: Row) => r.phone || found[r.id]?.phone || "";
  const hoursOf = (r: Row) => hoursFromNote(r.entry?.note) || found[r.id]?.hours || "";
  const missing = rows.filter((r) => !phoneOf(r) && !missed.has(r.id));
  const noHours = rows.filter((r) => phoneOf(r) && !hoursOf(r) && !found[r.id]);
  /** The text or email for one business, with its name, your name, the street and when filled in. */
  const fill = (r: Row) => (message || defaultMessage(trade.sells))
    .replaceAll("{business}", r.name).replaceAll("{me}", me.name || "[your name]")
    .replaceAll("{company}", me.company ? ` with ${me.company}` : "").replaceAll("{street}", streetOf(r.address) || "you")
    .replaceAll("{when}", when.trim() || "today").replace(/\s+/g, " ").trim();

  async function lookUp() {
    setMsg(null);
    const todo = [...missing, ...noHours].slice(0, 30);
    setBusy(`Looking up phone numbers and opening hours for ${todo.length}… (the web search can take a minute)`);
    try {
      const r = await api<{ found: Found; not_found: string[]; untried: string[] }>("/v1/phones/lookup", { method: "POST", body: {
        leads: todo.map((x) => ({ id: x.id, name: x.name, address: x.address || null, city: (x.address.split(",")[1] || "").trim() || null,
          lat: x.lat, lon: x.lon, has_phone: Boolean(phoneOf(x)) })),
      } });
      setFound((prev) => ({ ...prev, ...r.found }));
      setMissed((prev) => new Set([...prev, ...r.not_found]));
      // Keep the numbers and hours on the leads, so they're there next time (and in My Pipeline and Plan my day).
      for (const [id, f] of Object.entries(r.found)) {
        const e = byId.get(id);
        if (!e) continue;
        const extra: Partial<PipelineEntry> = {};
        if (f.phone && !e.phone) extra.phone = f.phone;
        if (f.hours && !hoursFromNote(e.note)) extra.note = [e.note?.trim(), `Hours: ${f.hours}`].filter(Boolean).join("\n");
        if (Object.keys(extra).length) await saveEntry(e, extra).catch(() => {});
      }
      const n = Object.values(r.found).filter((f) => f.phone).length;
      setMsg({ kind: n ? "ok" : "info", text: `Found ${n} number${n === 1 ? "" : "s"}.${r.not_found.length ? ` ${r.not_found.length} not listed anywhere we could find: knock those cold.` : ""}${r.untried.length ? ` ${r.untried.length} more to look up: tap again.` : ""}` });
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof ApiError && e.status === 402 ? "Looking up phone numbers is part of HS Finest Sales Pro." : (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function saveEntry(e: PipelineEntry, extra: Partial<PipelineEntry>) {
    const next = { ...e, ...extra };
    const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(e.prospect_id)}`, { method: "PUT", body: {
      name: next.name, category: next.category, stage: next.stage, note: next.note ?? "", next_follow_up: next.next_follow_up || null,
      outcome: next.outcome ?? "", ...("phone" in extra ? { phone: next.phone } : {}),
      ...("call_attempts" in extra ? { call_attempts: next.call_attempts, last_contacted: next.last_contacted } : {}),
    } });
    setEntries((prev) => (prev ?? []).map((x) => (x.prospect_id === e.prospect_id ? { ...x, ...extra, ...(saved ?? {}) } : x)));
  }

  /** The quick note goes on top of the lead's note, with the follow-up date. */
  async function saveQuickNote(id: string, line: string, followUp: string | null) {
    const e = (entries ?? []).find((x) => x.prospect_id === id);
    if (!e) return false;
    try {
      await saveEntry(e, { note: (line ? `${line}${e.note ? `\n${e.note}` : ""}` : e.note ?? "").slice(0, 4000), next_follow_up: followUp });
      return true;
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
      return false;
    }
  }

  async function mark(r: Row, o: (typeof OUTCOMES)[number]) {
    setDone((prev) => ({ ...prev, [r.id]: o.id }));
    if (!r.entry) return;
    try {
      await saveEntry(r.entry, { outcome: o.log, call_attempts: (r.entry.call_attempts ?? 0) + 1, last_contacted: today,
        ...(o.id === "later" ? { next_follow_up: (() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.toLocaleDateString("en-CA"); })() } : {}) });
      if (o.id === "come" || o.id === "later") setNoteFor({ id: r.entry.prospect_id, why: o.log });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  /** Texting or emailing ahead opens your own Messages or Mail; it's noted on the lead as contact made. */
  async function sentAhead(r: Row, how: "texted" | "emailed") {
    setDone((prev) => ({ ...prev, [r.id]: how }));
    if (!r.entry) return;
    await saveEntry(r.entry, { outcome: how === "texted" ? "Texted ahead" : "Emailed ahead", call_attempts: r.entry.call_attempts ?? 0, last_contacted: today })
      .catch((e) => setMsg({ kind: "error", text: (e as Error).message }));
  }

  function routeVisits() {
    const go = rows.filter((r) => done[r.id] !== "no" && (r.lat != null || r.address));
    saveRouteStops(go.map((r) => ({ id: r.id, name: r.name, address: r.address, lat: r.lat, lon: r.lon })));
    location.assign("/route/?from=picked");
  }

  const called = rows.filter((r) => done[r.id]).length;
  return (
    <div className="page calls">
      <PipelineTabs />
      <h1>Call ahead</h1>
      <p className="lede">Call before you drive: find out who&apos;s in, skip the ones who say no, and knock on the rest.</p>

      <div className="row" role="group" aria-label="Who to call" style={{ marginBottom: 10 }}>
        {([["due", "Due today"], ["route", "A saved route"], ["open", "All open leads"]] as const).map(([k, label]) => (
          <button key={k} className={`small ${from === k ? "" : "ghost"}`} aria-pressed={from === k} onClick={() => { setFrom(k); setMsg(null); }}>{label}</button>
        ))}
        {from === "route" && (
          routes.length ? (
            <select aria-label="Route" value={routeId ?? ""} onChange={(e) => setRouteId(Number(e.target.value))}>
              {routes.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.stops} stops)</option>)}
            </select>
          ) : <span className="muted">No saved routes yet.</span>
        )}
      </div>

      <details className="panel call-script">
        <summary><b>Your call script</b> <span className="muted">(tap to edit)</span></summary>
        <textarea rows={3} value={script || defaultScript("", trade.sells)} maxLength={600}
          onChange={(e) => { setScript(e.target.value); try { localStorage.setItem(SCRIPT_KEY, e.target.value); } catch {} }} />
        <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>{"{business}"} becomes the business&apos;s name and {"{me}"} your name.</p>
      </details>

      <details className="panel call-script">
        <summary><b>Text &amp; email ahead</b> <span className="muted">(your message, tap to edit)</span></summary>
        <div className="row" style={{ marginTop: 8 }}>
          <label style={{ flex: "1 1 140px" }}>Your name<input value={me.name} maxLength={60}
            onChange={(e) => { const v = { ...me, name: e.target.value }; setMe(v); try { localStorage.setItem(ME_KEY, JSON.stringify(v)); } catch {} }} /></label>
          <label style={{ flex: "1 1 140px" }}>Company<input value={me.company} maxLength={80}
            onChange={(e) => { const v = { ...me, company: e.target.value }; setMe(v); try { localStorage.setItem(ME_KEY, JSON.stringify(v)); } catch {} }} /></label>
        </div>
        <textarea rows={3} value={message || defaultMessage(trade.sells)} maxLength={600} aria-label="Text and email message"
          onChange={(e) => { setMessage(e.target.value); try { localStorage.setItem(MSG_KEY, e.target.value); } catch {} }} />
        <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>{"{street}"} is the business&apos;s street and {"{when}"} the time above. It opens your own Messages or Mail, so it comes from you.</p>
      </details>

      <label className="when-row">When you&apos;ll be there <span className="muted">(for texts and emails)</span>
        <input value={when} maxLength={40} onChange={(e) => setWhen(e.target.value)} placeholder="around 2pm" />
      </label>

      <div className="row" style={{ margin: "10px 0" }}>
        <b>{rows.length} to call</b>
        <span className="muted">{rows.filter((r) => phoneOf(r)).length} with a phone{called ? ` · ${called} called` : ""}</span>
        <span style={{ flex: 1 }} />
        {(missing.length > 0 || noHours.length > 0) && (
          <button className="small" disabled={Boolean(busy)} onClick={lookUp} title={pro ? "Checks the map, then the web" : "Part of HS Finest Sales Pro"}>
            {missing.length ? `🔎 Find ${Math.min(missing.length, 30)} missing phone${missing.length === 1 ? "" : "s"}` : "🔎 Find opening hours"}
          </button>
        )}
        {called > 0 && <button className="small" onClick={routeVisits}>🧭 Route the ones to visit</button>}
      </div>
      {busy && <p className="muted">{busy}</p>}
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      {entries === null ? <p className="muted">Loading…</p> : !rows.length ? (
        <p className="muted">{from === "due" ? "No follow-ups due today. Try All open leads or a saved route." : "Nothing to call here."}</p>
      ) : (
        <ul className="call-list">
          {rows.map((r) => {
            const phone = phoneOf(r);
            const f = found[r.id];
            const state = done[r.id];
            const open = openState(parseHours(hoursOf(r)));
            const email = emailOf(r.entry?.note);
            return (
              <li key={r.id} className={state ? `called ${state}` : ""}>
                <div className="call-main">
                  <b>{r.name}</b>
                  <span className="muted">{[r.address, r.why].filter(Boolean).join(" · ")}</span>
                  {open && <span className={`open-state ${open.kind}`} title={`Today: ${open.today}`}>🕒 {open.label}</span>}
                  {phone ? (
                    <a className="button call-btn" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
                      📞 {phone}{f && <small> · from the {f.source === "web" ? "web" : "map"}</small>}
                    </a>
                  ) : (
                    <span className="muted no-phone">{missed.has(r.id) ? "No listed number: knock cold" : "No phone yet"}</span>
                  )}
                  {(phone || email) && (
                    <span className="row" style={{ gap: 6 }}>
                      {phone && <a className="button small ghost" href={`sms:${phone.replace(/[^\d+]/g, "")}?&body=${encodeURIComponent(fill(r))}`} onClick={() => sentAhead(r, "texted")}>💬 Text</a>}
                      {email && <a className="button small ghost" onClick={() => sentAhead(r, "emailed")}
                        href={`mailto:${email}?subject=${encodeURIComponent(`Stopping by ${when.trim() || "today"}?`)}&body=${encodeURIComponent(`${fill(r)}\n\n${[me.name, me.company].filter(Boolean).join("\n")}`)}`}>✉️ Email</a>}
                    </span>
                  )}
                  {(state === "texted" || state === "emailed") && <span className="muted" style={{ fontSize: "0.8rem" }}>✓ {state === "texted" ? "Texted" : "Emailed"} ahead</span>}
                </div>
                <div className="row call-outcomes" role="group" aria-label={`How the call to ${r.name} went`}>
                  {OUTCOMES.map((o) => (
                    <button key={o.id} className={`small ${state === o.id ? "" : "ghost"}`} aria-pressed={state === o.id} onClick={() => mark(r, o)}>{o.label}</button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {noteFor && (() => {
        const e = (entries ?? []).find((x) => x.prospect_id === noteFor.id);
        return e ? (
          <QuickNote key={noteFor.id} business={e.name || e.prospect_id} why={noteFor.why} followUp={e.next_follow_up}
            onSave={(line, follow) => saveQuickNote(noteFor.id, line, follow)} onClose={() => setNoteFor(null)} />
        ) : null;
      })()}
    </div>
  );
}
