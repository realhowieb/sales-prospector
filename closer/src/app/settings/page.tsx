"use client";

import { useEffect, useState } from "react";
import { api, type Profile } from "@/lib/api";

export default function YourDetails() {
  const [p, setP] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  useEffect(() => { api<{ profile: Profile }>("/v1/closer-profile").then((r) => setP(r.profile)).catch((e) => setMsg({ kind: "error", text: (e as Error).message })); }, []);

  if (!p) return <div className="page">{msg ? <div className="notice error">{msg.text}</div> : <p className="muted">Loading…</p>}</div>;
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP({ ...p, [k]: v });
  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <h1>Your details</h1>
      <p className="lede">What goes at the top of every quote, and the starting terms, tax and deposit for new ones.</p>
      <form className="panel form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          const r = await api<{ profile: Profile }>("/v1/closer-profile", { method: "PUT", body: p });
          setP(r.profile);
          setMsg({ kind: "ok", text: "Saved. New quotes start with these." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}>
        <label>Company<input value={p.company} onChange={(e) => set("company", e.target.value)} maxLength={80} placeholder="Acme Solar" /></label>
        <label>Your name<input value={p.rep_name} onChange={(e) => set("rep_name", e.target.value)} maxLength={80} /></label>
        <label>Phone on quotes<input type="tel" value={p.phone} onChange={(e) => set("phone", e.target.value)} maxLength={40} /></label>
        <label>Sales tax (%)<input type="number" min={0} max={25} step="0.001" value={p.tax_rate} onChange={(e) => set("tax_rate", Number(e.target.value))} /></label>
        <label>Deposit (% of the total)<input type="number" min={0} max={100} step="0.5" value={p.deposit_percent} onChange={(e) => set("deposit_percent", Number(e.target.value))} /></label>
        <label className="wide">Terms
          <textarea rows={6} value={p.terms} onChange={(e) => set("terms", e.target.value)} maxLength={4000} />
          <span className="muted" style={{ fontSize: "0.8rem" }}>Use your company&apos;s own terms. Many states give homeowners a few days to cancel a sale made at their door, so check yours.</span>
        </label>
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
        </div>
      </form>
    </div>
  );
}
