"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { addToPipeline, api, type PipelineEntry } from "@/lib/api";
import { businessHref, rememberBusiness } from "@/lib/business";
import { addressAt, shrinkPhoto, whereAmIExactly } from "@/lib/field";

type Kind = "for_lease" | "vacant" | "coming_soon" | "construction";
type Status = "watching" | "tenant_found" | "won" | "closed";
type Match = { key: string; source: string; title: string; detail: string; date: string | null; link: string; found_on: string };
export type Spot = {
  id: number; address: string | null; city: string | null; lat: number | null; lon: number | null; kind: Kind; note: string | null;
  broker_name: string | null; broker_company: string | null; broker_phone: string | null; broker_email: string | null;
  status: Status; matches: Match[]; created_at: string;
};
type Draft = Omit<Spot, "id" | "status" | "matches" | "created_at">;

const KINDS: { id: Kind; label: string }[] = [
  { id: "for_lease", label: "For lease" }, { id: "vacant", label: "Vacant" }, { id: "coming_soon", label: "Coming soon" }, { id: "construction", label: "Under construction" },
];
const TABS: { id: Status; label: string }[] = [
  { id: "watching", label: "Watching" }, { id: "tenant_found", label: "Tenant found" }, { id: "won", label: "Won" }, { id: "closed", label: "Closed" },
];
const blank = (): Draft => ({ address: "", city: "", lat: null, lon: null, kind: "for_lease", note: "", broker_name: "", broker_company: "", broker_phone: "", broker_email: "" });
const today = () => new Date().toLocaleDateString("en-CA");
const daysAgo = (iso: string) => Math.round((Date.parse(today()) - Date.parse(iso.slice(0, 10))) / 86400000);
const fresh = (m: Match) => daysAgo(m.found_on) <= 7;
const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * What a spot is watched by: the street number and the street's first word, the same rule as the server
 * (api/spots.py address_key). Empty when the address has no street number, so nothing can match it.
 */
function watchKey(address: string | null | undefined): string {
  if (!address) return "";
  const first = address.split(",")[0].replace(/\b(suite|ste|unit|apt|#)\s*\S+/gi, " ").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/);
  if (first.length < 2 || !/^\d+[a-z]?$/i.test(first[0])) return "";
  const street = first.slice(1).filter((w) => !/^[nsew]$/i.test(w));
  return street.length ? `${first[0]} ${street[0]}…` : "";
}

export default function Spots() {
  const [spots, setSpots] = useState<Spot[] | null>(null);
  const [signReader, setSignReader] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<Status>("watching");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [inPipeline, setInPipeline] = useState<Set<string>>(new Set());
  const photo = useRef<HTMLInputElement>(null);

  async function load(check = false) {
    try {
      const r = await api<{ spots: Spot[]; sign_reader: boolean }>("/v1/spots");
      setSpots(r.spots);
      setSignReader(r.sign_reader);
      if (check && r.spots.some((s) => s.status === "watching" || s.status === "tenant_found")) {
        const c = await api<{ new: { spot_id: number }[] }>("/v1/spots/check", { method: "POST", query: { today: today() } }).catch(() => null);
        if (c?.new.length) {
          setMsg({ kind: "ok", text: `🔔 New activity at ${c.new.length} of your spots.` });
          setSpots((await api<{ spots: Spot[] }>("/v1/spots")).spots);
          setTab("tenant_found");
        }
      }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
      setSpots([]);
    }
  }

  useEffect(() => {
    load(true);
    api<{ entries: PipelineEntry[] }>("/v1/pipeline").then((r) => setInPipeline(new Set(r.entries.map((e) => e.prospect_id)))).catch(() => {});
  }, []);

  /** Standing in front of it: grab the location and the street address. */
  async function spotHere() {
    setMsg({ kind: "info", text: "Getting your location…" });
    setDraft(blank());
    try {
      const at = await whereAmIExactly();
      const where = await addressAt(at.lat, at.lon);
      setDraft((d) => ({ ...(d ?? blank()), lat: at.lat, lon: at.lon, address: where.address, city: where.city }));
      setMsg(!where.address ? { kind: "info", text: "Got your location. Type the street address, it couldn't be looked up." }
        : at.accuracy > 40 ? { kind: "info", text: `Your location is rough right now (within about ${at.accuracy} m), so check the address. Reading the sign can fill in the unit number.` }
        : { kind: "info", text: "Check the street number: in a shopping center it can be a door or two off. Reading the sign fills in the unit if it shows one." });
    } catch (e) {
      setMsg({ kind: "error", text: `${(e as Error).message} You can type the address instead.` });
    }
  }

  /** The sign or door shows the real address or unit: a full street address replaces the GPS guess; a bare unit is added to it. */
  function withUnit(current: string, fromSign?: string): string {
    const shown = (fromSign ?? "").trim();
    if (!shown) return current;
    if (/\d+\s+\S+.*\b(st|street|ave|avenue|blvd|boulevard|dr|drive|rd|road|way|ln|lane|ct|court|pl|place|pkwy|expy|hwy)\b/i.test(shown)) return shown;
    if (/^(unit|suite|ste|#)/i.test(shown) || /^\d{2,6}[a-z]?$/i.test(shown)) {
      const unit = /^\d/.test(shown) ? `Unit ${shown}` : shown;
      const num = shown.replace(/^\D+/, "");
      const already = new RegExp(`(^|[^\\d])${num}([^\\d]|$)`).test(current);   // "10065 E Estates Dr" already has unit 10065
      return current && !already ? `${current}, ${unit}` : current || unit;
    }
    return current;
  }

  async function readSign(file: File) {
    setBusy("sign");
    setMsg({ kind: "info", text: "Reading the sign…" });
    try {
      const image = await shrinkPhoto(file);
      const r = await api<Partial<Draft> & { note?: string; kind?: Kind | null; address?: string }>("/v1/spots/read-sign", { method: "POST", body: { image, media_type: "image/jpeg" } });
      setDraft((d) => {
        const cur = d ?? blank();
        return {
          ...cur,
          broker_name: r.broker_name || cur.broker_name, broker_company: r.broker_company || cur.broker_company,
          broker_phone: r.broker_phone || cur.broker_phone, broker_email: r.broker_email || cur.broker_email,
          address: withUnit(cur.address ?? "", r.address),
          kind: r.kind || cur.kind, note: [cur.note, r.note].filter(Boolean).join(" · ").slice(0, 300),
        };
      });
      setMsg({ kind: "ok", text: "Filled in from the sign. Check the phone number, then save. (The photo isn't kept.)" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
      if (photo.current) photo.current.value = "";
    }
  }

  async function save() {
    if (!draft) return;
    setBusy("save");
    try {
      await api("/v1/spots", { method: "POST", body: draft });
      setDraft(null);
      setTab("watching");
      setMsg({ kind: "ok", text: "Spot saved. FirstKnock checks permits, licenses and news at this address every morning." });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function setStatus(s: Spot, status: Status) {
    try {
      await api(`/v1/spots/${s.id}`, { method: "PUT", body: { status } });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  /** Fix a spot's address (or note): what it watches follows the address, so re-check right after. */
  async function saveEdit(s: Spot) {
    if (!edit) return;
    setBusy(`edit${s.id}`);
    try {
      await api(`/v1/spots/${s.id}`, { method: "PUT", body: { address: edit.address.trim() || null, city: edit.city.trim() || null, note: edit.note.trim() || null } });
      setEdit(null);
      await load(true);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function remove(s: Spot) {
    if (!confirm(`Delete the spot at ${s.address || "this location"}?`)) return;
    try {
      await api(`/v1/spots/${s.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  /** A spot as a lead: the same name, address and note whether it goes to the pipeline or opens as a profile. */
  function spotLead(s: Spot) {
    const tenant = s.matches.find((m) => m.title)?.title;
    const broker = [s.broker_name, s.broker_company, s.broker_phone].filter(Boolean).join(", ");
    return {
      name: tenant ? `${tenant} (${s.address})` : `${KINDS.find((k) => k.id === s.kind)?.label}: ${s.address || "spot"}`,
      category: "Spot", address: [s.address, s.city].filter(Boolean).join(", "), phone: s.broker_phone || "",
      lat: s.lat, lon: s.lon,
      note: [s.note, broker && `Leasing: ${broker}`, ...s.matches.map((m) => `${m.source}: ${m.title}`)].filter(Boolean).join(" · "),
    };
  }

  /** Open the spot's profile (the spot, plus permits, licenses, news and map listings at its address). */
  function openProfile(s: Spot) {
    const lead = spotLead(s);
    rememberBusiness({ id: `spot-${s.id}`, name: lead.name, category: lead.category, phone: lead.phone || undefined,
      address: s.address || undefined, city: s.city || undefined, lat: s.lat, lon: s.lon, insight: lead.note });
  }

  async function toPipeline(s: Spot) {
    const id = `spot-${s.id}`;
    try {
      await addToPipeline(id, spotLead(s));
      setInPipeline((prev) => new Set([...prev, id]));
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  const [edit, setEdit] = useState<{ id: number; address: string; city: string; note: string } | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...(d ?? blank()), [k]: v }));
  const shown = (spots ?? []).filter((s) => s.status === tab);
  const count = (st: Status) => (spots ?? []).filter((s) => s.status === st).length;

  return (
    <div className="page spots">
      <h1>Spots</h1>
      <p className="lede">Vacant and for-lease buildings you pass. Log one in two taps and FirstKnock watches the address: when a permit, liquor license or news story shows up there, you hear about it first.</p>

      {!draft ? (
        <div className="row spot-start">
          <button className="big" onClick={spotHere}>📍 Spot a vacancy here</button>
          <button className="ghost" onClick={() => { setDraft(blank()); setMsg(null); }}>Type an address</button>
        </div>
      ) : (
        <div className="panel spot-form">
          <div className="chips" role="group" aria-label="What you see">
            {KINDS.map((k) => <button key={k.id} type="button" className={`chip ${draft.kind === k.id ? "on" : ""}`} onClick={() => set("kind", k.id)}>{k.label}</button>)}
          </div>
          <div className="spot-grid">
            <label className="wide">Address<input value={draft.address ?? ""} onChange={(e) => set("address", e.target.value)} placeholder="101 University Ave" maxLength={300} /></label>
            <label>City<input value={draft.city ?? ""} onChange={(e) => set("city", e.target.value)} placeholder="Palo Alto" maxLength={120} /></label>
          </div>
          <div className="spot-sign">
            <b>Leasing sign</b>
            {signReader ? (
              <>
                <button type="button" className="ghost small" disabled={busy === "sign"} onClick={() => photo.current?.click()}>
                  {busy === "sign" ? "Reading…" : "📷 Read the sign"}
                </button>
                <input ref={photo} type="file" accept="image/*" capture="environment" hidden aria-label="Photo of the sign"
                  onChange={(e) => e.target.files?.[0] && readSign(e.target.files[0])} />
                <span className="muted">Snap it and the broker&apos;s details fill in. The photo isn&apos;t kept.</span>
              </>
            ) : <span className="muted">Type the broker&apos;s details from the sign.</span>}
          </div>
          <div className="spot-grid">
            <label>Broker / agent<input value={draft.broker_name ?? ""} onChange={(e) => set("broker_name", e.target.value)} maxLength={120} /></label>
            <label>Company<input value={draft.broker_company ?? ""} onChange={(e) => set("broker_company", e.target.value)} maxLength={120} /></label>
            <label>Phone<input type="tel" inputMode="tel" value={draft.broker_phone ?? ""} onChange={(e) => set("broker_phone", e.target.value)} maxLength={60} /></label>
            <label>Email<input type="email" value={draft.broker_email ?? ""} onChange={(e) => set("broker_email", e.target.value)} maxLength={120} /></label>
            <label className="wide">Note<input value={draft.note ?? ""} onChange={(e) => set("note", e.target.value)} placeholder="e.g. 2 units, old bank branch, 2,400 sf" maxLength={300} /></label>
          </div>
          <div className="row">
            <button disabled={busy === "save" || !(draft.address?.trim() || draft.lat)} onClick={save}>{busy === "save" ? "Saving…" : "Save spot"}</button>
            <button className="ghost" onClick={() => { setDraft(null); setMsg(null); }}>Cancel</button>
            {draft.lat && <span className="muted">📍 Location saved with the spot</span>}
          </div>
        </div>
      )}

      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
            {t.label} {count(t.id) > 0 && <span className="count">{count(t.id)}</span>}
          </button>
        ))}
      </div>

      {spots === null ? <p className="muted">Loading…</p> : !shown.length ? (
        <p className="muted">{tab === "watching" ? "No spots yet. Next time you pass a For Lease sign, tap Spot a vacancy." : "Nothing here."}</p>
      ) : (
        <div className="spot-list">
          {shown.map((s) => {
            const newOnes = s.matches.filter(fresh);
            const place = [s.address, s.city].filter(Boolean).join(", ");
            return (
              <article key={s.id} className={`spot-card ${s.status}`}>
                <header>
                  <b>{s.address || "Spot"}</b>{s.city && <span className="muted"> · {s.city}</span>}
                  {newOnes.length > 0 && <span className="tag new">🔔 New</span>}
                  <div className="muted" style={{ fontSize: "0.8rem" }}>
                    <span className="tag">{KINDS.find((k) => k.id === s.kind)?.label}</span> spotted {shortDate(s.created_at)}{s.note ? ` · ${s.note}` : ""}
                  </div>
                </header>
                {(s.broker_name || s.broker_company || s.broker_phone) && (
                  <div className="spot-broker">
                    <span>👤 {[s.broker_name, s.broker_company].filter(Boolean).join(", ") || "Leasing contact"}</span>
                    {s.broker_phone && <a className="button small" href={`tel:${s.broker_phone}`}>📞 Call {s.broker_phone}</a>}
                    {s.broker_email && <a className="small" href={`mailto:${s.broker_email}?subject=${encodeURIComponent(`${s.address ?? "Your listing"}: who's moving in?`)}`}>Email</a>}
                  </div>
                )}
                {s.matches.length > 0 ? (
                  <ul className="spot-matches">
                    {s.matches.map((m) => (
                      <li key={m.key} className={fresh(m) ? "fresh" : ""}>
                        <b>{m.source}:</b> {m.link ? <a href={m.link} target="_blank" rel="noopener noreferrer">{m.title}</a> : m.title}
                        {m.detail && <div className="muted">{m.detail}</div>}
                        <div className="muted" style={{ fontSize: "0.75rem" }}>found {shortDate(m.found_on)}</div>
                      </li>
                    ))}
                  </ul>
                ) : s.status === "watching" ? (
                  watchKey(s.address) ? (
                    <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                      👁 Watching <b>{watchKey(s.address)}</b>{s.city ? ` in ${s.city}` : ""} for building permits, liquor licenses, new map listings and news. Nothing yet.
                    </p>
                  ) : (
                    <p className="notice error" style={{ margin: 0, fontSize: "0.85rem" }}>
                      Not watching: there&apos;s no street number, so no record can match it. <button className="small" onClick={() => setEdit({ id: s.id, address: s.address ?? "", city: s.city ?? "", note: s.note ?? "" })}>Add the number</button>
                    </p>
                  )
                ) : null}
                {edit?.id === s.id && (
                  <div className="spot-edit">
                    <label>Address<input value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} maxLength={300} placeholder="10045 East Estates Drive, Unit 5" /></label>
                    <label>City<input value={edit.city} onChange={(e) => setEdit({ ...edit, city: e.target.value })} maxLength={120} /></label>
                    <label>Note<input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} maxLength={300} /></label>
                    {edit.address.trim() && !watchKey(edit.address) && <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>Start with the street number so it can be watched (e.g. 10045 East Estates Drive).</p>}
                    <div className="row">
                      <button className="small" disabled={busy === `edit${s.id}`} onClick={() => saveEdit(s)}>{busy === `edit${s.id}` ? "Saving…" : "Save"}</button>
                      <button className="small ghost" onClick={() => setEdit(null)}>Cancel</button>
                    </div>
                  </div>
                )}
                <div className="row spot-actions">
                  {inPipeline.has(`spot-${s.id}`) ? <span className="muted">✓ In pipeline</span> : <button className="small" onClick={() => toPipeline(s)}>Add to pipeline</button>}
                  {s.status !== "won" && <button className="small ghost" onClick={() => setStatus(s, "won")}>Won</button>}
                  {s.status !== "closed" ? <button className="small ghost" onClick={() => setStatus(s, "closed")}>Close</button>
                    : <button className="small ghost" onClick={() => setStatus(s, "watching")}>Watch again</button>}
                  <button className="small ghost" onClick={() => setEdit({ id: s.id, address: s.address ?? "", city: s.city ?? "", note: s.note ?? "" })}>Edit</button>
                  <Link className="small" href={businessHref(`spot-${s.id}`)} onClick={() => openProfile(s)}
                    title="Everything FirstKnock knows about this address">Profile</Link>
                  {place && <a className="small" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`} target="_blank" rel="noopener noreferrer">Map</a>}
                  <span className="spacer" />
                  <button className="small ghost" onClick={() => remove(s)} aria-label={`Delete spot ${s.address ?? ""}`}>✕</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
