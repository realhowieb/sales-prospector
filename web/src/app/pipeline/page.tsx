"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import AddLead from "@/components/AddLead";
import Duplicates, { duplicateGroups } from "@/components/Duplicates";
import ImportLeads, { pipelineMatcher } from "@/components/ImportLeads";
import PipelineTabs from "@/components/PipelineTabs";
import QuickNote from "@/components/QuickNote";
import { api, ApiError, downloadCsv, parseCsv, toCsv, type Options, type PipelineEntry } from "@/lib/api";
import { PAYDAY_URL } from "@/lib/planData";
import { addressAt, addressFromNote, buildIcs, downloadFile, localDate, visitFields, VISITS } from "@/lib/field";

const CALL_LIST = "Call list";
const EXPORT_COLS = ["name", "category", "stage", "next_follow_up", "last_contacted", "call_attempts", "outcome",
  "address", "phone", "email", "note", "prospect_id"];


/** Where a saved lead came from, by its id. */
function sourceOf(id: string): string {
  if (id.startsWith("card-")) return "🪪 Card";
  if (id.startsWith("manual-")) return "✋ Added by you";
  if (id.startsWith("ref-")) return "🤝 Referral";
  if (id.startsWith("book-")) return "📅 Booked";
  if (id.startsWith("quote-")) return "✍️ Quote";
  if (id.startsWith("permit-")) return "🏗️ Build-outs";
  if (id.startsWith("abc-")) return "🍷 Liquor licenses";
  if (id.startsWith("news-")) return "📰 News";
  if (id.startsWith("osm-")) return "🗺️ New on the map";
  if (/^(node|way|relation)\//.test(id)) return "🔎 Discover";
  if (id.startsWith("import-")) return "📄 Imported";
  return "Other";
}


/** Ways to order the pipeline. The first is the default: soonest follow-up first. */
const SORTS = ["Next follow-up", "Name (A–Z)", "Category", "City", "Least recently contacted", "Most calls"] as const;
type Sort = (typeof SORTS)[number];
const SORT_KEY = "fk.pipeline.sort";

/** The lead's city: the last part of its address (or the address in its note) that isn't a state or ZIP. */
function cityOf(e: PipelineEntry): string {
  const addr = e.address || addressFromNote(e.note || "");
  const parts = addr.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return "";
  for (let i = parts.length - 1; i > 0; i--) {
    const p = parts[i].replace(/\s*\b\d{5}(-\d{4})?$/, "").trim();
    if (p && !/^[A-Z]{2}$/.test(p) && !/^(USA|United States)$/i.test(p)) return p;
  }
  return "";
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);

export default function Pipeline() {
  const [entries, setEntries] = useState<PipelineEntry[] | null>(null);
  const [stages, setStages] = useState<string[]>(["New lead", "Contacted", "Qualified", "Won", "Passed"]);
  const [filter, setFilter] = useState("All");
  const [source, setSource] = useState("All");
  const [category, setCategory] = useState("All");
  const [sort, setSort] = useState<Sort>("Next follow-up");
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLDivElement>(null);
  // The button sits below the call list: bring the panel into view when it opens, not just open it off-screen.
  useEffect(() => { if (importing) importRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [importing]);   // where leads came from: Referral, Booked, Discover…
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [saving, setSaving] = useState<string>("");
  const [noteFor, setNoteFor] = useState<{ id: string; why: string } | null>(null);
  const [emailOk, setEmailOk] = useState(false);   // the database can store an email on a lead (migrations/042)
  const [dupesOpen, setDupesOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());   // leads ticked for removing together
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const fileRef = useRef<HTMLInputElement>(null);
  const movedRef = useRef<Set<string>>(new Set()); // leads whose address was edited: forget the old map spot
  const today = localDate();

  useEffect(() => {
    const src = new URLSearchParams(location.search).get("source");   // e.g. /pipeline/?source=referral from the Referrals tab
    if (src === "referral") setSource("🤝 Referral");
    else if (src === "booked") setSource("📅 Booked");
    const saved = localStorage.getItem(SORT_KEY) as Sort | null;   // remember the rep's sort between visits
    if (saved && (SORTS as readonly string[]).includes(saved)) setSort(saved);
    api<Options>("/v1/options").then((o) => setStages(o.stages)).catch(() => {});
    api<{ entries: PipelineEntry[]; email_ok?: boolean }>("/v1/pipeline")
      .then((r) => { setEntries(r.entries); setEmailOk(Boolean(r.email_ok)); })
      .catch((e) => setError((e as Error).message));
  }, []);

  const dupeCount = useMemo(() => duplicateGroups(entries ?? []).length, [entries]);

  /** Remove every ticked lead, after one confirmation. */
  async function removePicked() {
    const ids = [...picked].filter((id) => (entries ?? []).some((e) => e.prospect_id === id));
    if (!ids.length || !confirm(`Remove ${ids.length} lead${ids.length === 1 ? "" : "s"} from your pipeline? This can't be undone.`)) return;
    setError("");
    const gone: string[] = [];
    for (const [i, id] of ids.entries()) {
      setInfo(`Removing ${i + 1} of ${ids.length}…`);
      try {
        await api(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "DELETE" });
        gone.push(id);
      } catch (e) {
        setError(`Removed ${gone.length} of ${ids.length}, then: ${(e as Error).message}`);
        break;
      }
    }
    setEntries((prev) => (prev ?? []).filter((e) => !gone.includes(e.prospect_id)));
    setPicked((prev) => new Set([...prev].filter((id) => !gone.includes(id))));
    setInfo(`Removed ${gone.length} lead${gone.length === 1 ? "" : "s"}.`);
  }

  const isDue = (e: PipelineEntry) => Boolean(e.next_follow_up && e.next_follow_up <= today);
  const due = (entries ?? []).filter(isDue);
  const open = (e: PipelineEntry) => e.stage !== "Won" && e.stage !== "Passed";
  const noAddress = (entries ?? []).filter((e) => !e.address && open(e) && !e.prospect_id.startsWith("news-"));
  const overdue = due.filter((e) => e.next_follow_up! < today);
  const categories = [...new Set([...(entries ?? []).map((e) => e.category).filter(Boolean), ...(category !== "All" ? [category] : [])])]
    .sort((a, b) => a.localeCompare(b));
  const sources = [...new Set([...(entries ?? []).map((e) => sourceOf(e.prospect_id)), ...(source !== "All" ? [source] : [])])].sort();

  const shown = useMemo(() => {
    const order = new Map(stages.map((s, i) => [s, i]));
    return (entries ?? [])
      .filter((e) => filter === "All" || (filter === CALL_LIST ? isDue(e) : e.stage === filter))
      .filter((e) => source === "All" || sourceOf(e.prospect_id) === source)
      .filter((e) => category === "All" || e.category === category)
      .map((e) => ({ e, city: sort === "City" ? cityOf(e) : "" }))
      .sort(({ e: a, city: ca }, { e: b, city: cb }) => {
        const byName = (a.name || a.prospect_id).localeCompare(b.name || b.prospect_id);
        // Blanks (no category, no city) go last.
        const blankLast = (x: string, y: string) => (!x ? 1 : 0) - (!y ? 1 : 0) || x.localeCompare(y);
        const byFollowUp = (a.next_follow_up || "9999").localeCompare(b.next_follow_up || "9999")
          || (order.get(a.stage) ?? 99) - (order.get(b.stage) ?? 99);
        switch (sort) {
          case "Name (A–Z)": return byName;
          case "Category": return blankLast(a.category || "", b.category || "") || byName;
          case "City": return blankLast(ca, cb) || byName;
          case "Least recently contacted": return (a.last_contacted || "").localeCompare(b.last_contacted || "") || byName;   // never contacted: first
          case "Most calls": return (b.call_attempts ?? 0) - (a.call_attempts ?? 0) || byName;
          default: return byFollowUp;
        }
      })
      .map(({ e }) => e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, filter, source, category, sort, stages, today]);

  /**
   * Fill in street addresses that are missing, so every lead can be routed and planned: first the free ways (an
   * address already in the note, or the lead's map position turned back into a street), then the lookup (the map,
   * then a web search; Sales Pro) for the rest, 30 at a time.
   */
  async function findAddresses() {
    const missing = noAddress;
    let filled = 0, notFound = 0, more = 0;
    const done = new Set<string>();
    setError("");
    for (const [i, e] of missing.entries()) {
      const inNote = addressFromNote(e.note || "");
      if (inNote) { if (await save(e, { address: inNote.slice(0, 300) })) { filled++; done.add(e.prospect_id); } continue; }
      if (e.lat != null && e.lon != null) {
        setInfo(`Finding addresses… ${i + 1} of ${missing.length}`);
        const at = await addressAt(e.lat, e.lon);
        const full = [at.address, at.city].filter(Boolean).join(", ");
        if (at.address && (await save(e, { address: full }))) { filled++; done.add(e.prospect_id); continue; }
      }
    }
    const rest = missing.filter((e) => !done.has(e.prospect_id)).slice(0, 30);
    if (rest.length) {
      setInfo(`Looking up ${rest.length} address${rest.length === 1 ? "" : "es"} on the map and the web… (up to a minute)`);
      try {
        const r = await api<{ found: Record<string, { address?: string; phone?: string }>; not_found: string[]; untried: string[] }>("/v1/phones/lookup", {
          method: "POST",
          body: { leads: rest.map((e) => ({ id: e.prospect_id, name: e.name, city: null, phone: e.phone || null, has_phone: true, need_address: true,
            hint: [e.category, (e.note || "").slice(0, 160)].filter(Boolean).join(" · ") })) },
        });
        for (const e of rest) {
          const f = r.found[e.prospect_id];
          if (f?.address && (await save(e, { address: f.address, ...(f.phone && !e.phone ? { phone: f.phone } : {}) }))) filled++;
        }
        notFound = r.not_found.length;
        more = r.untried.length;
      } catch (err) {
        const pro = err instanceof ApiError && err.status === 402;
        setInfo("");
        setError(pro ? `Filled in ${filled}. Looking up the rest is part of HS Finest Sales Pro.` : (err as Error).message);
        return;
      }
    }
    setInfo(`Filled in ${filled} address${filled === 1 ? "" : "es"}.${notFound ? ` ${notFound} couldn't be found: add those by hand.` : ""}${more ? ` ${more} more to look up: tap again.` : ""}`);
  }

  async function save(entry: PipelineEntry, extra: Partial<PipelineEntry> = {}, knock?: ReturnType<typeof visitFields>): Promise<boolean> {
    const next = { ...entry, ...extra };
    setSaving(entry.prospect_id);
    setError("");
    try {
      const body: Record<string, unknown> = {
        name: next.name, category: next.category, stage: next.stage, note: (next.note ?? "").slice(0, 4000),
        next_follow_up: next.next_follow_up || null, outcome: next.outcome ?? "",
      };
      if (knock) Object.assign(body, knock); // a door visit: also counted as a knock
      if ("call_attempts" in extra) body.call_attempts = next.call_attempts ?? 0;
      if ("last_contacted" in extra) body.last_contacted = next.last_contacted || null;
      for (const k of ["address", "phone", "lat", "lon"] as const) if (k in extra) body[k] = next[k] ?? null;
      if (emailOk) body.email = (next.email ?? "").trim().slice(0, 200) || null;
      if (movedRef.current.has(entry.prospect_id)) {
        Object.assign(body, { address: (next.address ?? "").slice(0, 300) || null, lat: null, lon: null });
        next.lat = next.lon = null;
      }
      // Win date for the stats: set when a lead becomes Won, cleared if it's moved back.
      if (next.stage === "Won" && !next.won_at) body.won_at = next.won_at = today;
      else if (next.stage !== "Won" && next.won_at) body.won_at = next.won_at = null;
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(entry.prospect_id)}`, { method: "PUT", body });
      movedRef.current.delete(entry.prospect_id);
      setEntries((prev) => (prev ?? []).map((e) => (e.prospect_id === saved.prospect_id ? { ...e, ...next, ...saved } : e)));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSaving("");
    }
  }

  const logVisit = async (e: PipelineEntry, v: (typeof VISITS)[number]) => {
    const ok = await save(e, {
      outcome: v.label,
      last_contacted: today,
      next_follow_up: v.days === null ? null : localDate(v.days),
      stage: v.stage ? v.stage(e.stage) : e.stage,
      note: `${today} · Visit: ${v.label}${e.note ? `\n${e.note}` : ""}`,
    }, visitFields(v, "pipeline"));
    // Someone came to the door and it's still a lead: jot down who to ask for and what's next while it's fresh.
    if (ok && (v.label === "Talked to owner" || v.label === "Come back")) setNoteFor({ id: e.prospect_id, why: v.label });
  };

  /** Save a quick note: its line goes on top of the lead's note; the follow-up date is set (or cleared). */
  async function saveQuickNote(id: string, line: string, followUp: string | null) {
    const cur = (entriesRef.current ?? []).find((x) => x.prospect_id === id);
    if (!cur) return false;
    return save(cur, { note: line ? `${line}${cur.note ? `\n${cur.note}` : ""}`.slice(0, 4000) : cur.note, next_follow_up: followUp });
  }

  function exportCalendar() {
    const open = (entries ?? []).filter((e) => e.next_follow_up && e.stage !== "Won" && e.stage !== "Passed");
    if (!open.length) {
      setInfo("No follow-up dates to add yet. Set a Next follow-up on a lead first.");
      return;
    }
    downloadFile("firstknock-follow-ups.ics", buildIcs(open.map((e) => ({
      id: e.prospect_id,
      title: `Follow up: ${e.name || e.prospect_id}`,
      date: e.next_follow_up! < today ? today : e.next_follow_up!, // overdue ones land on today
      location: e.address || addressFromNote(e.note || ""),
      description: [e.stage, e.phone && `Phone: ${e.phone}`, e.opener && `Opener: ${e.opener}`, e.note].filter(Boolean).join("\n"),
    }))), "text/calendar");
    setInfo(`Downloaded ${open.length} follow-up${open.length === 1 ? "" : "s"}. Open the file to add them to your calendar; download again after changes (Apple and Outlook update the same events).`);
  }

  /** The ✉️ link opens the rep's mail app; this logs it on the lead and asks for the follow-up. */
  const logEmail = async (e: PipelineEntry) => {
    const ok = await save(e, {
      last_contacted: today,
      outcome: "Emailed",
      stage: e.stage === "New lead" ? "Contacted" : e.stage,
      note: `${today} · Emailed ${e.email}${e.note ? `\n${e.note}` : ""}`.slice(0, 4000),
    });
    if (ok) setNoteFor({ id: e.prospect_id, why: "Sent an email" });
  };

  const logCall = async (e: PipelineEntry) => {
    const ok = await save(e, {
      call_attempts: (e.call_attempts ?? 0) + 1,
      last_contacted: today,
      stage: e.stage === "New lead" ? "Contacted" : e.stage,
    });
    if (ok) setNoteFor({ id: e.prospect_id, why: "Logged a call" });
  };

  async function remove(id: string) {
    if (!confirm("Remove this lead from your pipeline?")) return;
    try {
      await api(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "DELETE" });
      setEntries((prev) => (prev ?? []).filter((e) => e.prospect_id !== id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function importCsv(file: File) {
    setError("");
    setInfo("");
    const rows = parseCsv(await file.text());
    const usable = rows.filter((r) => (r.name || r.business || "").trim());
    if (!usable.length) {
      setError("That CSV has no rows with a name column. Export your pipeline first to see the expected columns.");
      return;
    }
    // A row with a lead's own id updates that lead (restoring an export). A row with a new id for a business
    // you already have (same name and address) is skipped, so a list imported twice doesn't make copies.
    const byId = new Map((entries ?? []).map((e) => [e.prospect_id, e]));
    const known = pipelineMatcher(entries ?? []);
    const skipped: string[] = [];
    const seen = new Set<string>();
    const todo: { id: string; body: Record<string, unknown> }[] = [];
    for (const r of usable) {
      const name = (r.name || r.business).trim();
      const note = r.note || "";
      const address = (r.address || r.street || "").trim() || addressFromNote(note);
      const id = (r.prospect_id || r.id || "").trim() || `import-${slug(name)}`;
      const mine = byId.get(id);
      if (!mine && (known(name, address) || seen.has(`${name}|${address}`.toLowerCase()))) {
        skipped.push(name);
        continue;
      }
      seen.add(`${name}|${address}`.toLowerCase());
      const attempts = Number.parseInt(r.call_attempts || "", 10);
      const body: Record<string, unknown> = {
        name, category: r.category || "", stage: stages.includes(r.stage) ? r.stage : "New lead", note,
        next_follow_up: /^\d{4}-\d{2}-\d{2}$/.test(r.next_follow_up || "") ? r.next_follow_up : null,
        outcome: ("outcome" in r ? r.outcome : mine?.outcome) || "",
      };
      if (/^\d{4}-\d{2}-\d{2}$/.test(r.last_contacted || "")) body.last_contacted = r.last_contacted;
      if (Number.isFinite(attempts) && attempts >= 0) body.call_attempts = Math.min(attempts, 999);
      // Fill the Address box (from the address column, else the note) so the lead can be routed. Left out when
      // there's none, so a re-import never clears an address already saved.
      if (address) body.address = address.slice(0, 300);
      if ((r.email || "").trim()) body.email = r.email.trim().slice(0, 200);
      if ((r.phone || "").trim()) body.phone = r.phone.trim().slice(0, 60);
      todo.push({ id, body });
    }
    let done = 0;
    for (const { id, body } of todo) {
      setInfo(`Importing ${done + 1} of ${todo.length}…`);
      try {
        await api(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "PUT", body });
        done++;
      } catch (e) {
        setError(`Stopped after ${done} of ${todo.length}: ${(e as Error).message}`);
        break;
      }
    }
    const r = await api<{ entries: PipelineEntry[] }>("/v1/pipeline").catch(() => null);
    if (r) setEntries(r.entries);
    const names = skipped.slice(0, 5).join(", ") + (skipped.length > 5 ? `, and ${skipped.length - 5} more` : "");
    setInfo(`Imported ${done} lead${done === 1 ? "" : "s"}.` +
      (skipped.length ? ` Skipped ${skipped.length} already in your pipeline: ${names}.` : ""));
  }

  const update = (id: string, patch: Partial<PipelineEntry>) =>
    setEntries((prev) => (prev ?? []).map((e) => (e.prospect_id === id ? { ...e, ...patch } : e)));

  return (
    <div className="page">
      <PipelineTabs />
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>My Pipeline</h1>
        <button onClick={() => setAdding((a) => !a)}>{adding ? "Close" : "＋ Add a lead"}</button>
      </div>
      <p className="lede">Leads you&apos;ve saved, soonest follow-up first (change it with Sort by), plus friends your customers referred and callbacks people booked. Saved to your account, so they&apos;re here on any device.</p>
      {adding && (
        <AddLead onClose={() => setAdding(false)} onAdded={(e) => {
          setEntries((prev) => [e, ...(prev ?? []).filter((x) => x.prospect_id !== e.prospect_id)]);
          setAdding(false);
          setInfo(`Added ${e.name} to your pipeline.`);
        }} />
      )}
      {error && <div className="notice error">{error}</div>}
      {info && <div className="notice info">{info}</div>}
      {!entries && !error && <p className="muted">Loading…</p>}
      {entries && (
        <>
          <div className="stats">
            <div className={`stat ${due.length ? "hot" : ""}`}><b>{due.length - overdue.length}</b><span>Calls due today</span></div>
            <div className={`stat ${overdue.length ? "warn" : ""}`}><b>{overdue.length}</b><span>Overdue</span></div>
            {stages.map((s) => (
              <div className="stat" key={s}><b>{entries.filter((e) => e.stage === s).length}</b><span>{s}</span></div>
            ))}
          </div>

          <Results entries={entries} today={today} />

          {due.length > 0 && filter !== CALL_LIST && (
            <div className="panel call-list">
              <div className="row">
                <b>Today&apos;s call list</b>
                <span className="muted">{due.length} to call{overdue.length ? `, ${overdue.length} overdue` : ""}</span>
                <span style={{ flex: 1 }} />
                <button className="ghost" onClick={() => setFilter(CALL_LIST)}>Show only these</button>
              </div>
              <ul>
                {due.slice(0, 8).map((e) => (
                  <li key={e.prospect_id}>
                    <span className={e.next_follow_up! < today ? "overdue" : ""}>{e.next_follow_up! < today ? `Overdue · ${e.next_follow_up}` : "Today"}</span>
                    <b>{e.name || e.prospect_id}</b>
                    <span className="muted">{e.stage}{e.call_attempts ? ` · ${e.call_attempts} call${e.call_attempts === 1 ? "" : "s"}` : ""}</span>
                    <span style={{ flex: 1 }} />
                    <button className="small" disabled={saving === e.prospect_id} onClick={() => logCall(e)}>Log call</button>
                  </li>
                ))}
              </ul>
              {due.length > 8 && <p className="muted" style={{ margin: 0 }}>…and {due.length - 8} more.</p>}
            </div>
          )}

          <div className="row" style={{ marginBottom: 12 }}>
            <label>
              Show
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option>All</option>
                <option>{CALL_LIST}</option>
                {stages.map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            {categories.length > 1 && (
              <label>
                Category
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option>All</option>
                  {categories.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
            )}
            <label>
              Sort by
              <select value={sort} onChange={(e) => { const v = e.target.value as Sort; setSort(v); localStorage.setItem(SORT_KEY, v); }}>
                {SORTS.map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            {sources.length > 1 && (
              <label>
                From
                <select value={source} onChange={(e) => setSource(e.target.value)}>
                  <option>All</option>
                  {sources.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
            )}
            <span style={{ flex: 1 }} />
            <input ref={fileRef} type="file" accept=".csv,text/csv" hidden
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) importCsv(f); }} />
            <Link className="button ghost" href="/route/">🧭 Plan a route</Link>
            <button className="ghost" disabled={!entries.length} onClick={exportCalendar}
              title="Download your follow-up dates for Google, Apple or Outlook Calendar">📅 Add to calendar</button>
            <button className="ghost" onClick={() => setImporting((x) => !x)}>📥 Import a list</button>
            {dupeCount > 0 && (
              <button className="ghost" onClick={() => setDupesOpen((x) => !x)} title="Cards that look like the same business">
                🔁 {dupeCount} duplicate{dupeCount === 1 ? "" : "s"}
              </button>
            )}
            {noAddress.length > 0 && (
              <button className="ghost" disabled={Boolean(saving) || info.startsWith("Finding") || info.startsWith("Looking")} onClick={findAddresses}
                title="Fill in street addresses so these leads can be routed">📍 Find {noAddress.length} missing address{noAddress.length === 1 ? "" : "es"}</button>
            )}
            <button className="ghost" disabled={!entries.length}
              onClick={() => downloadCsv("pipeline.csv", toCsv(entries as unknown as Record<string, unknown>[], EXPORT_COLS))}>
              Download CSV
            </button>
          </div>
          {importing && (
            <div ref={importRef}>
            <ImportLeads existing={entries} onClose={() => setImporting(false)}
              onOwnExport={(f) => { setImporting(false); importCsv(f); }}
              onDone={async (n) => {
                setImporting(false);
                const r = await api<{ entries: PipelineEntry[] }>("/v1/pipeline").catch(() => null);
                if (r) setEntries(r.entries);
                setSource("📄 Imported");
                setInfo(`Imported ${n} lead${n === 1 ? "" : "s"}. Showing your imported leads: plan a route or Plan my day to start knocking.`);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }} />
            </div>
          )}
          {dupesOpen && (
            <Duplicates entries={entries} sourceOf={sourceOf} onClose={() => setDupesOpen(false)}
              onMerged={(kept, removed) => {
                setEntries((prev) => (prev ?? []).filter((x) => !removed.includes(x.prospect_id))
                  .map((x) => (x.prospect_id === kept.prospect_id ? { ...x, ...kept } : x)));
                setPicked((prev) => new Set([...prev].filter((id) => !removed.includes(id))));
              }} />
          )}
          {picked.size > 0 && (
            <div className="select-bar" role="region" aria-label="Picked leads">
              <b>{picked.size} picked</b>
              <button className="small" onClick={removePicked}>Remove {picked.size}</button>
              <button className="small ghost" onClick={() => setPicked(new Set([...picked, ...shown.map((e) => e.prospect_id)]))}>Pick all {shown.length} shown</button>
              <button className="small ghost" onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          )}
          {!entries.length && <div className="notice info">No saved leads yet. Tick leads on Trigger Leads or Discover and click “Add to pipeline”, or import a CSV.</div>}
          {entries.length > 0 && !shown.length && <div className="notice info">Nothing here. {filter === CALL_LIST ? "No follow-ups are due." : ""} {(filter !== "All" || source !== "All" || category !== "All") && <button className="small ghost" onClick={() => { setFilter("All"); setSource("All"); setCategory("All"); }}>Show all</button>}</div>}
          <div className="pipeline-grid">
            {shown.map((e) => {
              const late = Boolean(e.next_follow_up && e.next_follow_up < today);
              return (
                <div className={`card ${isDue(e) ? "due" : ""}`} key={e.prospect_id}>
                  <header>
                    <input type="checkbox" className="pick" aria-label={`Pick ${e.name || e.prospect_id}`} checked={picked.has(e.prospect_id)}
                      onChange={() => setPicked((prev) => { const n = new Set(prev); if (n.has(e.prospect_id)) n.delete(e.prospect_id); else n.add(e.prospect_id); return n; })} />
                    <b><Link href={`/business/?id=${encodeURIComponent(e.prospect_id)}`}>{e.name || e.prospect_id}</Link></b>
                    <span className="tag">{e.category}</span>
                    {["🤝 Referral", "📅 Booked", "✍️ Quote", "🪪 Card"].includes(sourceOf(e.prospect_id)) && <span className="tag src">{sourceOf(e.prospect_id)}</span>}
                    <span style={{ flex: 1 }} />
                    {isDue(e) && <span className={`tag ${late ? "overdue" : "today"}`}>{late ? "Overdue" : "Call today"}</span>}
                  </header>
                  {(e.phone || e.address || e.email) && (
                    <div className="row contact">
                      {e.phone && <a href={`tel:${e.phone.replace(/[^\d+]/g, "")}`}>📞 {e.phone}</a>}
                      {e.email && (
                        <a href={`mailto:${e.email}`} onClick={() => logEmail(e)} title="Opens your mail app and logs the email on this lead">✉️ {e.email}</a>
                      )}
                      {e.address && (
                        <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.name} ${e.address}`)}`}
                          target="_blank" rel="noopener noreferrer">📍 {e.address}</a>
                      )}
                    </div>
                  )}
                  {e.opener && (
                    <details className="opener">
                      <summary>What to say at the door</summary>
                      “{e.opener}”
                    </details>
                  )}
                  <div className="row">
                    <label>
                      Stage
                      <select value={e.stage} onChange={(ev) => update(e.prospect_id, { stage: ev.target.value })}>
                        {stages.map((s) => <option key={s}>{s}</option>)}
                      </select>
                    </label>
                    <label>
                      Next follow-up
                      <input type="date" value={e.next_follow_up ?? ""} onChange={(ev) => update(e.prospect_id, { next_follow_up: ev.target.value || null })} />
                    </label>
                    {emailOk && (
                      <label>
                        Email
                        <input type="email" value={e.email ?? ""} placeholder="owner@business.com" maxLength={200}
                          onChange={(ev) => update(e.prospect_id, { email: ev.target.value })} />
                      </label>
                    )}
                    <label className="grow">
                      Address
                      <input value={e.address ?? ""} placeholder={addressFromNote(e.note || "") || "123 Main St, Palo Alto"}
                        onChange={(ev) => { movedRef.current.add(e.prospect_id); update(e.prospect_id, { address: ev.target.value }); }} />
                    </label>
                  </div>
                  <div className="row quick">
                    <button className="small ghost" onClick={() => save(e, { next_follow_up: localDate(1) })}>Tomorrow</button>
                    <button className="small ghost" onClick={() => save(e, { next_follow_up: localDate(7) })}>Next week</button>
                    <button className="small ghost" onClick={() => save(e, { next_follow_up: localDate(30) })}>In a month</button>
                    <span style={{ flex: 1 }} />
                    <span className="muted calls">
                      {e.call_attempts ? `${e.call_attempts} call${e.call_attempts === 1 ? "" : "s"}` : "Not called yet"}
                      {e.last_contacted ? ` · last ${e.last_contacted}` : ""}
                    </span>
                  </div>
                  <div className="visit" role="group" aria-label="Log a door visit">
                    <span className="muted">At the door:</span>
                    {VISITS.map((v) => (
                      <button key={v.label} className="small ghost" disabled={saving === e.prospect_id} onClick={() => logVisit(e, v)}>
                        {v.label}
                      </button>
                    ))}
                    {e.outcome && <span className="muted calls">Last: {e.outcome}</span>}
                  </div>
                  <textarea value={e.note ?? ""} onChange={(ev) => update(e.prospect_id, { note: ev.target.value })} aria-label="Notes" />
                  <div className="row">
                    <button disabled={saving === e.prospect_id} onClick={() => save(e)}>{saving === e.prospect_id ? "Saving…" : "Save"}</button>
                    <button className="ghost" disabled={saving === e.prospect_id} onClick={() => logCall(e)}>Log call</button>
                    <button className="ghost" onClick={() => setNoteFor({ id: e.prospect_id, why: "A note on this lead" })}>📝 Quick note</button>
                    {e.stage === "Won" && (
                      <button className="ghost" disabled={saving === e.prospect_id} title="Save, then log the commission in Payday"
                        onClick={async () => { if (await save(e)) location.assign(`${PAYDAY_URL}/?won=${encodeURIComponent(e.prospect_id)}&customer=${encodeURIComponent(e.name || "")}`); }}>
                        💵 Log in Payday
                      </button>
                    )}
                    {e.stage !== "Won" && e.stage !== "Passed" && (
                      <a className="button ghost" title="Write a quote they can sign on your phone (Closer by HS Finest). Signing marks this lead Won."
                        href={`https://closer.hsfinest.com/quote/?prospect=${encodeURIComponent(e.prospect_id)}&name=${encodeURIComponent(e.name || "")}&address=${encodeURIComponent(e.address || "")}&phone=${encodeURIComponent(e.phone || "")}`}>
                        ✍️ Write a quote
                      </a>
                    )}
                    {e.stage === "Won" && (
                      <a className="button ghost" href={`/referrals/?customer=${encodeURIComponent(e.name || "")}&contact=${encodeURIComponent(e.phone || "")}`}
                        title="Send this customer a referral link (Referrals by HS Finest)">🤝 Ask for referrals</a>
                    )}
                    <span style={{ flex: 1 }} />
                    <button className="ghost" onClick={() => remove(e.prospect_id)}>Remove</button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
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

/** Wins this month, win rate, calls per win and which lead sources turn into deals. */
function Results({ entries, today }: { entries: PipelineEntry[]; today: string }) {
  const won = entries.filter((e) => e.stage === "Won");
  const passed = entries.filter((e) => e.stage === "Passed");
  if (!won.length && !passed.length) return null;
  const month = today.slice(0, 7);
  const wonDate = (e: PipelineEntry) => e.won_at || (e.updated_at ?? "").slice(0, 10);
  const thisMonth = won.filter((e) => wonDate(e).startsWith(month)).length;
  const rate = Math.round((100 * won.length) / (won.length + passed.length));
  const called = won.filter((e) => (e.call_attempts ?? 0) > 0);
  const perWin = called.length ? (called.reduce((s, e) => s + (e.call_attempts ?? 0), 0) / called.length).toFixed(1) : "—";
  const bySource = new Map<string, { saved: number; won: number; closed: number }>();
  for (const e of entries) {
    const k = sourceOf(e.prospect_id);
    const row = bySource.get(k) ?? { saved: 0, won: 0, closed: 0 };
    row.saved++;
    if (e.stage === "Won") row.won++;
    if (e.stage === "Won" || e.stage === "Passed") row.closed++;
    bySource.set(k, row);
  }
  const sources = [...bySource.entries()].sort((a, b) => b[1].won - a[1].won || b[1].saved - a[1].saved);
  return (
    <details className="panel results">
      <summary>
        <b>Your results</b>
        <span className="muted">{thisMonth} won this month · {rate}% win rate</span>
      </summary>
      <div className="stats">
        <div className="stat"><b>{thisMonth}</b><span>Won this month</span></div>
        <div className="stat"><b>{won.length}</b><span>Won all time</span></div>
        <div className="stat"><b>{rate}%</b><span>Win rate (won ÷ closed)</span></div>
        <div className="stat"><b>{perWin}</b><span>Calls per win</span></div>
      </div>
      <table className="mini">
        <thead><tr><th>Lead source</th><th>Saved</th><th>Won</th><th>Win rate</th></tr></thead>
        <tbody>
          {sources.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td><td>{v.saved}</td><td>{v.won}</td>
              <td>{v.closed ? `${Math.round((100 * v.won) / v.closed)}%` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
