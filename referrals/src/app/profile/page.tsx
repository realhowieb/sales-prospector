"use client";

import { useEffect, useState } from "react";
import { api, type Profile } from "@/lib/api";

export default function YourPage() {
  const [p, setP] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    api<Profile>("/v1/referral-profile").then(setP).catch((e) => setMsg({ kind: "error", text: e.message }));
  }, []);

  if (!p) return <div className="page">{msg ? <div className="notice error">{msg.text}</div> : <p className="muted">Loading…</p>}</div>;
  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <h1>Your page</h1>
      <p className="lede">What a customer&apos;s friend sees when they open a referral link. Your email and phone are never shown.</p>
      <form className="panel form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          setP(await api<Profile>("/v1/referral-profile", { method: "PUT", body: p }));
          setMsg({ kind: "ok", text: "Saved. Your links show this now." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}>
        <label>Your name<input value={p.display_name} onChange={(e) => setP({ ...p, display_name: e.target.value })} maxLength={80} placeholder="Howie" /></label>
        <label>Company<input value={p.company} onChange={(e) => setP({ ...p, company: e.target.value })} maxLength={80} placeholder="Acme Solar" /></label>
        <label className="wide">A line about what you do <span className="muted">(optional)</span>
          <input value={p.blurb} onChange={(e) => setP({ ...p, blurb: e.target.value })} maxLength={300} placeholder="Solar for homes on the Peninsula: free estimate, no pressure." />
        </label>
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
        </div>
      </form>
      <section className="panel" style={{ marginTop: 14 }}>
        <p className="muted" style={{ marginTop: 0 }}>Preview</p>
        <h2 style={{ margin: "0 0 4px" }}>Maria recommends {p.display_name || "you"}{p.company ? ` at ${p.company}` : ""}</h2>
        {p.blurb && <p style={{ margin: 0 }}>{p.blurb}</p>}
      </section>
    </div>
  );
}
