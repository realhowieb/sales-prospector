"use client";

import { useRef, useState } from "react";
import { api, ApiError, type PipelineEntry } from "@/lib/api";
import { addressAt, localDate, shrinkPhoto, whereAmIExactly } from "@/lib/field";

type Card = { business: string; person: string; title: string; phone: string; email: string; website: string; address: string; hours: string; kind: string };
const blank = (): Card => ({ business: "", person: "", title: "", phone: "", email: "", website: "", address: "", hours: "", kind: "" });
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return d.toLocaleDateString("en-CA"); };
const rid = () => Math.random().toString(36).slice(2, 10);

/** The lead's note: who to ask for and how to reach them, then whatever the rep typed. */
export function cardNote(c: Card, note: string): string {
  const who = [c.person, c.title].filter(Boolean).join(", ");
  return [
    who && `Contact: ${who}`,
    c.email && `Email: ${c.email}`,
    c.website && `Web: ${c.website}`,
    c.hours && `Hours: ${c.hours}`,
    note.trim(),
  ].filter(Boolean).join("\n").slice(0, 4000);
}

/** Add a lead met at the door, typed in or read off a business card. Saved to the pipeline like any other lead. */
export default function AddLead({ onAdded, onClose }: { onAdded: (e: PipelineEntry) => void; onClose: () => void }) {
  const [c, setC] = useState<Card>(blank);
  const [note, setNote] = useState("");
  const [stage, setStage] = useState("Contacted");
  const [follow, setFollow] = useState(tomorrow());
  const [scanned, setScanned] = useState(false);
  const [spot, setSpot] = useState<{ lat: number; lon: number } | null>(null);   // where the rep stood, for the route
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const set = (k: keyof Card, v: string) => setC((x) => ({ ...x, [k]: v }));

  async function scan(file: File) {
    setBusy("scan");
    setMsg({ kind: "info", text: "Reading the card…" });
    try {
      const r = await api<Card>("/v1/pipeline-read-card", { method: "POST", body: { image: await shrinkPhoto(file), media_type: "image/jpeg" } });
      setC((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, r[k as keyof Card] || v])) as Card);
      setScanned(true);
      setMsg({ kind: "ok", text: r.address ? "Filled in from the card. Check the phone number, then save. (The photo isn't kept.)"
        : "Filled in from the card, but it had no address we could read. Tap 📍 I'm here if you're at the business. (The photo isn't kept.)" });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy("");
      if (photo.current) photo.current.value = "";
    }
  }

  /** At the door: fill the address from where the rep is standing (and keep the map spot for routes). */
  async function here() {
    setBusy("here");
    setMsg({ kind: "info", text: "Finding the address where you are…" });
    try {
      const at = await whereAmIExactly();
      setSpot(at);
      const where = await addressAt(at.lat, at.lon);
      const full = [where.address, where.city].filter(Boolean).join(", ");
      if (full) set("address", full);
      setMsg(full ? { kind: "ok", text: `Address set to ${full}.${at.accuracy > 40 ? ` Your location is rough (about ${at.accuracy} m), so check it.` : ""} Add the suite number if there is one.` }
        : { kind: "info", text: "Got your location, but no street address for it. Type the address; the map spot is saved for your route." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setMsg(null);
    const id = `${scanned ? "card" : "manual"}-${rid()}`;
    const today = localDate();
    const body = {
      name: (c.business || c.person).trim(), category: c.kind.trim() || "Met at the door", stage,
      note: cardNote(c, note), next_follow_up: follow || null, outcome: stage === "Contacted" ? "Talked to owner" : "",
      address: c.address.trim() || null, phone: c.phone.trim() || null,
      ...(spot ? { lat: spot.lat, lon: spot.lon } : {}),
      ...(stage === "Contacted" ? { last_contacted: today, visit: "Talked to owner", visit_id: `${id}-1`, visit_date: today } : {}),
    };
    try {
      const saved = await api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "PUT", body });
      onAdded({ ...(saved as PipelineEntry), prospect_id: id });
      setC(blank());
      setNote("");
      setScanned(false);
      setSpot(null);
      setFollow(tomorrow());
    } catch (err) {
      const text = (err as Error).message;
      setMsg({ kind: "error", text: err instanceof ApiError && err.status === 402 ? `${text} (See Plan & billing.)` : text });
    } finally {
      setBusy("");
    }
  }

  return (
    <form className="panel form add-lead" onSubmit={save} aria-label="Add a lead">
      <div className="wide row" style={{ justifyContent: "space-between" }}>
        <b>Add a lead you met</b>
        <button type="button" className="ghost small" onClick={onClose}>Close</button>
      </div>
      <div className="wide row">
        <button type="button" disabled={busy === "scan"} onClick={() => photo.current?.click()}>
          {busy === "scan" ? "Reading…" : "📷 Scan a business card"}
        </button>
        <input ref={photo} type="file" accept="image/*" capture="environment" hidden aria-label="Photo of the business card"
          onChange={(e) => e.target.files?.[0] && scan(e.target.files[0])} />
        <span className="muted">or type it in below.</span>
      </div>
      <label>Business<input value={c.business} onChange={(e) => set("business", e.target.value)} maxLength={200} placeholder="deedee's Homestyle Restaurant" /></label>
      <label>Who to ask for<input value={c.person} onChange={(e) => set("person", e.target.value)} maxLength={120} placeholder="Owner or manager" /></label>
      <label>Phone<input type="tel" value={c.phone} onChange={(e) => set("phone", e.target.value)} maxLength={60} /></label>
      <label>Email<input type="email" value={c.email} onChange={(e) => set("email", e.target.value)} maxLength={120} /></label>
      <label className="wide">Address
        <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
          <input value={c.address} onChange={(e) => { set("address", e.target.value); }} maxLength={300} placeholder="Street, suite, city" style={{ flex: 1, minWidth: 0 }} />
          <button type="button" className="ghost small" disabled={busy === "here"} onClick={here} title="Use the address where you're standing">
            {busy === "here" ? "Finding…" : "📍 I'm here"}
          </button>
        </span>
      </label>
      <label>Website<input value={c.website} onChange={(e) => set("website", e.target.value)} maxLength={120} /></label>
      <label>Hours<input value={c.hours} onChange={(e) => set("hours", e.target.value)} maxLength={160} placeholder="When to catch the owner" /></label>
      <label>Type of business<input value={c.kind} onChange={(e) => set("kind", e.target.value)} maxLength={120} placeholder="Restaurant" /></label>
      <label>Stage
        <select value={stage} onChange={(e) => setStage(e.target.value)}>
          <option>New lead</option>
          <option>Contacted</option>
          <option>Qualified</option>
        </select>
      </label>
      <label>Follow up on<input type="date" value={follow} onChange={(e) => setFollow(e.target.value)} /></label>
      <label className="wide">Note<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What they said, what they use now…" /></label>
      {msg && <div className={`notice ${msg.kind} wide`}>{msg.text}</div>}
      <div className="row wide">
        <button type="submit" disabled={busy === "save" || !(c.business.trim() || c.person.trim())}>{busy === "save" ? "Saving…" : "Save to pipeline"}</button>
        {stage === "Contacted" && <span className="muted" style={{ fontSize: "0.82rem" }}>Counts as a door you knocked today.</span>}
      </div>
    </form>
  );
}
