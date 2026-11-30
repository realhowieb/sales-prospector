"use client";

import { useEffect, useState } from "react";
import HsfMark from "@/components/HsfMark";
import QuoteDoc from "@/components/QuoteDoc";
import SignaturePad from "@/components/SignaturePad";
import { api, money, type PublicQuote } from "@/lib/api";

/** The signing page. No sign-in: opened from a texted link, or on the rep's phone handed across the table. */
export default function SignQuote() {
  const [code, setCode] = useState("");
  const [q, setQ] = useState<PublicQuote | null>(null);
  const [broken, setBroken] = useState("");
  const [name, setName] = useState("");
  const [sig, setSig] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const c = new URLSearchParams(location.search).get("c") ?? "";
    setCode(c);
    api<PublicQuote>(`/v1/public/quote/${encodeURIComponent(c)}`).then((v) => { setQ(v); setName(v.customer_name); }).catch((e) => setBroken((e as Error).message));
  }, []);

  const who = q ? (q.company || q.rep || "your rep") : "";
  const expired = !!q?.valid_until && q.valid_until < new Date().toLocaleDateString("en-CA");
  async function sign(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setQ(await api<PublicQuote>(`/v1/public/quote/${encodeURIComponent(code)}/sign`, { method: "POST", body: { name, signature: sig, agree } }));
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (broken) return (
    <div className="page doc" style={{ textAlign: "center" }}>
      <HsfMark size={44} /><h1>This quote link isn&apos;t working</h1><p className="muted">{broken}</p>
    </div>
  );
  if (!q) return <div className="page doc"><p className="muted">Loading…</p></div>;
  const signed = q.status === "signed";
  return (
    <div className="page doc">
      {signed && (
        <div className="notice ok no-print" style={{ marginBottom: 14 }}>
          <b>Signed. Thank you!</b> {q.deposit_due > 0 && !q.deposit_recorded ? `${who} will collect the ${money(q.deposit_due)} deposit. ` : ""}
          A copy is on its way to your email if {who} has it. You can also <button className="small ghost" onClick={() => window.print()}>Print or save as PDF</button>
        </div>
      )}
      <QuoteDoc q={q} company={q.company} rep={q.rep} phone={q.rep_phone} />
      {!signed && (
        expired ? <div className="notice error">This quote expired on {q.valid_until}. Ask {who} for an updated one.</div> : (
          <form className="panel no-print" style={{ display: "grid", gap: 12 }} onSubmit={sign}>
            <h2 style={{ margin: 0 }}>Sign to accept</h2>
            <label style={{ display: "grid", gap: 4 }}>Your full name
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoComplete="name" />
            </label>
            <SignaturePad onChange={setSig} label="Sign here with your finger or mouse" />
            <label className="check-label">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>I accept this quote for {money(q.total)} and its terms, and agree that this electronic signature is my signature.</span>
            </label>
            {error && <div className="notice error">{error}</div>}
            <button type="submit" disabled={busy || !sig || !agree || name.trim().length < 2}>{busy ? "Signing…" : `Sign for ${money(q.total)}`}</button>
            <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>Your signature goes only to {who}. Closer takes no payment: {who} collects any deposit. Powered by HS Finest.</p>
          </form>
        )
      )}
    </div>
  );
}
