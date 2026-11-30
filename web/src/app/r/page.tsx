"use client";

import { useEffect, useState } from "react";
import HsfMark from "@/components/HsfMark";
import { api } from "@/lib/api";

type Page = { customer: string; rep: string; company: string; blurb: string };
const blank = { name: "", phone: "", email: "", address: "", note: "", consent: false, website: "" };

/** The public page a customer's friend opens from a referral link. No sign-in. */
export default function Refer() {
  const [code, setCode] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [form, setForm] = useState(blank);
  const [state, setState] = useState<"loading" | "ready" | "sent" | "broken">("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const c = new URLSearchParams(location.search).get("c") ?? "";
    setCode(c);
    api<Page>(`/v1/public/referral/${encodeURIComponent(c)}`)
      .then((p) => { setPage(p); setState("ready"); })
      .catch((e) => { setError((e as Error).message); setState("broken"); });
  }, []);

  const who = page ? `${page.rep || "them"}${page.company ? ` at ${page.company}` : ""}` : "";
  return (
    <div className="page public-ref">
      <div className="hero">
        <HsfMark size={44} />
        {state === "broken" && <><h1>This link isn&apos;t working</h1><p className="muted">{error}</p></>}
        {state === "loading" && <p className="muted">Loading…</p>}
        {page && state !== "broken" && (
          <>
            <h1>{page.customer} recommends {who}</h1>
            {page.blurb && <p>{page.blurb}</p>}
          </>
        )}
      </div>

      {state === "sent" && (
        <div className="panel" style={{ textAlign: "center" }}>
          <h2 style={{ marginTop: 0 }}>Thanks, {form.name.split(" ")[0]}!</h2>
          <p style={{ marginBottom: 0 }}>{page?.rep || "They"} will be in touch soon.</p>
        </div>
      )}

      {state === "ready" && (
        <form className="panel" style={{ display: "grid", gap: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await api(`/v1/public/referral/${encodeURIComponent(code)}`, { method: "POST", body: form });
            setState("sent");
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}>
          <p style={{ margin: 0 }}>Leave your details and {page?.rep || "they"} will reach out. No obligation.</p>
          <label>Your name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} autoComplete="name" /></label>
          <label>Phone<input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={40} autoComplete="tel" /></label>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} maxLength={160} autoComplete="email" /></label>
          <label>Address <span className="muted">(optional)</span><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={200} autoComplete="street-address" /></label>
          <label>Anything they should know? <span className="muted">(optional)</span>
            <textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} rows={3} />
          </label>
          <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
          <label className="consent">
            <input type="checkbox" checked={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.checked })} />
            <span>It&apos;s OK for {who || "them"} to contact me about this.</span>
          </label>
          {error && <div className="notice error">{error}</div>}
          <button type="submit" disabled={busy || !form.name.trim() || !(form.phone.trim() || form.email.trim()) || !form.consent}>
            {busy ? "Sending…" : "Send my details"}
          </button>
          <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>Your details go only to {who || "them"}. Powered by HS Finest.</p>
        </form>
      )}
    </div>
  );
}
