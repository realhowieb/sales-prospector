"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import QuoteDoc from "@/components/QuoteDoc";
import { ApiError, api, money, quoteLink, signedWhen, today, totals, type Line, type Profile, type Quote } from "@/lib/api";

type Form = { title: string; customer_name: string; customer_email: string; customer_phone: string; address: string; prospect_id: string;
  items: Line[]; discount: number; tax_rate: number; deposit_due: number; terms: string; valid_until: string; commission: number };
const METHODS = ["cash", "check", "card", "bank transfer", "financing", "other"];
const blankLine = (): Line => ({ desc: "", qty: 1, price: 0 });
const plusDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); };

function fromQuote(q: Quote): Form {
  return { title: q.title, customer_name: q.customer_name, customer_email: q.customer_email ?? "", customer_phone: q.customer_phone ?? "",
    address: q.address ?? "", prospect_id: q.prospect_id ?? "", items: q.items.length ? q.items : [blankLine()], discount: q.discount,
    tax_rate: q.tax_rate, deposit_due: q.deposit_due, terms: q.terms, valid_until: q.valid_until ?? "", commission: q.commission };
}

function Share({ q }: { q: Quote }) {
  const [copied, setCopied] = useState(false);
  const link = quoteLink(q.code);
  const first = q.customer_name.split(" ")[0];
  const text = `Hi ${first}, here's your quote for ${q.title} (${money(q.total)}). You can read it and sign on your phone: ${link}`;
  return (
    <div className="share-box no-print">
      <b>Ready to sign</b>
      <div className="row">
        <a className="button" href={link}>✍️ Sign now on this phone</a>
        <span className="muted" style={{ fontSize: "0.85rem" }}>Hand them your phone, or send the link:</span>
      </div>
      <div className="share-link">
        <input readOnly value={link} aria-label="Signing link" onFocus={(e) => e.target.select()} />
        <button className="small" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {} }}>
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      <div className="row">
        <a className="button small" href={`sms:${q.customer_phone ?? ""}?&body=${encodeURIComponent(text)}`}>💬 Text it</a>
        <a className="button small ghost" href={`mailto:${q.customer_email ?? ""}?subject=${encodeURIComponent(`Your quote: ${q.title}`)}&body=${encodeURIComponent(text)}`}>✉️ Email it</a>
      </div>
    </div>
  );
}

function Deposit({ q, onSaved }: { q: Quote; onSaved: (q: Quote) => void }) {
  const [amount, setAmount] = useState(q.deposit_amount ?? q.deposit_due);
  const [method, setMethod] = useState(q.deposit_method ?? "check");
  const [on, setOn] = useState(q.deposit_on ?? today());
  const [note, setNote] = useState(q.deposit_note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(!q.deposit_amount);
  if (!editing && q.deposit_amount) return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>Deposit</h2>
      <p style={{ margin: 0 }}>✓ {money(q.deposit_amount)} by {q.deposit_method} on {q.deposit_on}{q.deposit_note ? ` · ${q.deposit_note}` : ""}</p>
      {q.deposit_amount < q.deposit_due && <p className="muted">Still owed on the deposit: {money(q.deposit_due - q.deposit_amount)}</p>}
      <button className="small ghost" onClick={() => setEditing(true)}>Change</button>
    </div>
  );
  return (
    <form className="panel" style={{ display: "grid", gap: 10 }} onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      try {
        onSaved(await api<Quote>(`/v1/quotes/${q.id}/deposit`, { method: "POST", body: { amount, method, on, note }, query: { today: today() } }));
        setEditing(false);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <h2 style={{ margin: 0 }}>Record the deposit</h2>
      <p className="muted" style={{ margin: 0 }}>Closer doesn&apos;t take payments. Note what you collected so you both have a record{q.deposit_due ? ` (due: ${money(q.deposit_due)})` : ""}.</p>
      <div className="row" style={{ alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4 }}>Amount<input type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(Number(e.target.value))} style={{ width: 130 }} /></label>
        <label style={{ display: "grid", gap: 4 }}>How
          <select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{m[0].toUpperCase() + m.slice(1)}</option>)}</select>
        </label>
        <label style={{ display: "grid", gap: 4 }}>Date<input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
        <label style={{ display: "grid", gap: 4, flex: 1, minWidth: 160 }}>Note <span className="muted" style={{ fontSize: "0.8rem" }}>(check number…)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
      </div>
      {error && <div className="notice error">{error}</div>}
      <div><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save deposit"}</button></div>
    </form>
  );
}

export default function QuoteEditor() {
  const [id, setId] = useState<number | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [depositTouched, setDepositTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [upgrade, setUpgrade] = useState(false);
  const [saved, setSaved] = useState(false);   // just saved: show "Saved."
  const [dirty, setDirty] = useState(false);   // unsaved changes: hide the signing link until they're saved

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const qid = Number(p.get("id")) || null;
    setId(qid);
    (async () => {
      try {
        const { profile } = await api<{ profile: Profile }>("/v1/closer-profile");
        setProfile(profile);
        if (qid) {
          const q = await api<Quote>(`/v1/quotes/${qid}`);
          setQuote(q);
          setF(fromQuote(q));
          setDepositTouched(true);
        } else {
          setF({ title: p.get("title") ?? "", customer_name: p.get("name") ?? "", customer_email: p.get("email") ?? "", customer_phone: p.get("phone") ?? "",
            address: p.get("address") ?? "", prospect_id: p.get("prospect") ?? "", items: [blankLine()], discount: 0, tax_rate: profile.tax_rate,
            deposit_due: 0, terms: profile.terms, valid_until: plusDays(30), commission: 0 });
        }
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, []);

  if (!f || !profile) return <div className="page">{error ? <div className="notice error">{error}</div> : <p className="muted">Loading…</p>}</div>;
  const t = totals(f.items, f.discount, f.tax_rate);
  const autoDeposit = Math.round(t.total * profile.deposit_percent) / 100;
  const deposit = depositTouched ? f.deposit_due : autoDeposit;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF({ ...f, [k]: v }); setSaved(false); setDirty(true); };
  const setLine = (n: number, patch: Partial<Line>) => set("items", f.items.map((l, i) => (i === n ? { ...l, ...patch } : l)));

  if (quote?.status === "signed") return (
    <div className="page doc">
      <div className="row no-print" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <Link href="/">← Quotes</Link>
        <button className="small ghost" onClick={() => window.print()}>Print or save as PDF</button>
      </div>
      <div className="notice ok no-print">Signed by {quote.signed_name} on {signedWhen(quote.signed_at!)}. It&apos;s marked Won in FirstKnock{quote.payday_sale_id ? " and logged in Payday" : ""}.</div>
      <Deposit q={quote} onSaved={setQuote} />
      <QuoteDoc q={quote} company={profile.company} rep={profile.rep_name} phone={profile.phone} />
      <div className="row no-print">
        {quote.payday_sale_id ? <a className="button small ghost" href="https://payday.hsfinest.com/">See it in Payday</a>
          : <a className="button small ghost" href="https://payday.hsfinest.com/">Log it in Payday</a>}
        <a className="button small ghost" href="https://firstknock.hsfinest.com/pipeline/">Open FirstKnock</a>
        <a className="button small ghost" href={`/quote/?name=${encodeURIComponent(quote.customer_name)}&address=${encodeURIComponent(quote.address ?? "")}&phone=${encodeURIComponent(quote.customer_phone ?? "")}&email=${encodeURIComponent(quote.customer_email ?? "")}&prospect=${encodeURIComponent(quote.prospect_id ?? "")}`}>
          New quote for {quote.customer_name.split(" ")[0]}</a>
      </div>
    </div>
  );

  const form = f;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setUpgrade(false);
    try {
      const body = { ...form, deposit_due: deposit, valid_until: form.valid_until || null, items: form.items.filter((l) => l.desc.trim()) };
      const q = id ? await api<Quote>(`/v1/quotes/${id}`, { method: "PUT", body })
        : await api<Quote>("/v1/quotes", { method: "POST", body, query: { today: today() } });
      setQuote(q);
      setF(fromQuote(q));
      setDepositTouched(true);
      setSaved(true);
      setDirty(false);
      if (!id) { setId(q.id); history.replaceState(null, "", `/quote/?id=${q.id}`); }
    } catch (err) {
      setError((err as Error).message);
      setUpgrade(err instanceof ApiError && err.status === 402);
    } finally {
      setBusy(false);
    }
  }

  async function act(path: string, method = "POST") {
    if (method === "DELETE" && !confirm("Delete this quote?")) return;
    try {
      const r = await api<Quote | { ok: boolean }>(path, { method });
      if (method === "DELETE") location.assign("/");
      else setQuote(r as Quote);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>{id ? (quote?.status === "void" ? "Voided quote" : `Quote for ${quote?.customer_name ?? ""}`) : "New quote"}</h1>
        <Link href="/">← Quotes</Link>
      </div>
      {quote?.status === "void" && <div className="notice info">This quote is voided, so its link doesn&apos;t work. <button className="small" onClick={() => act(`/v1/quotes/${quote.id}/reopen`)}>Reopen it</button></div>}
      {quote?.status === "open" && !dirty && <Share q={quote} />}
      {quote?.status === "open" && dirty && <p className="muted">Changes save to the same link, so the customer always sees the latest. Once it&apos;s signed it can&apos;t change.</p>}

      <form className="panel form" onSubmit={save}>
        <label>Customer&apos;s name<input value={f.customer_name} onChange={(e) => set("customer_name", e.target.value)} required maxLength={120} /></label>
        <label>Address<input value={f.address} onChange={(e) => set("address", e.target.value)} maxLength={200} /></label>
        <label>Phone <span className="muted">(to text the link)</span><input type="tel" value={f.customer_phone} onChange={(e) => set("customer_phone", e.target.value)} maxLength={40} /></label>
        <label>Email <span className="muted">(for their signed copy)</span><input type="email" value={f.customer_email} onChange={(e) => set("customer_email", e.target.value)} maxLength={160} /></label>
        <label className="wide">What it&apos;s for<input value={f.title} onChange={(e) => set("title", e.target.value)} maxLength={120} placeholder="Solar install, 6.4 kW" /></label>

        <div className="wide lines" role="group" aria-label="Lines">
          <div className="line-row line-head"><span>Item</span><span>Qty</span><span>Price</span><span className="amt">Amount</span><span /></div>
          {f.items.map((l, n) => (
            <div key={n} className="line-row">
              <input value={l.desc} aria-label={`Line ${n + 1} item`} placeholder="What you'll do or supply" maxLength={200} onChange={(e) => setLine(n, { desc: e.target.value })} />
              <input type="number" min={0} step="any" value={l.qty} aria-label={`Line ${n + 1} quantity`} onChange={(e) => setLine(n, { qty: Number(e.target.value) })} />
              <input type="number" min={0} step="0.01" value={l.price} aria-label={`Line ${n + 1} price`} onChange={(e) => setLine(n, { price: Number(e.target.value) })} />
              <span className="amt">{money((Number(l.qty) || 0) * (Number(l.price) || 0))}</span>
              <button type="button" className="small ghost" aria-label={`Remove line ${n + 1}`} disabled={f.items.length === 1} onClick={() => set("items", f.items.filter((_, i) => i !== n))}>✕</button>
            </div>
          ))}
          <div><button type="button" className="small ghost" onClick={() => set("items", [...f.items, blankLine()])}>+ Add a line</button></div>
        </div>

        <label>Discount ($)<input type="number" min={0} step="0.01" value={f.discount} onChange={(e) => set("discount", Number(e.target.value))} /></label>
        <label>Tax (%)<input type="number" min={0} max={25} step="0.001" value={f.tax_rate} onChange={(e) => set("tax_rate", Number(e.target.value))} /></label>
        <label>Deposit due at signing ($)<input type="number" min={0} step="0.01" value={deposit} onChange={(e) => { setDepositTouched(true); set("deposit_due", Number(e.target.value)); }} /></label>
        <label>Good until<input type="date" value={f.valid_until} onChange={(e) => set("valid_until", e.target.value)} /></label>
        <div className="wide">
          <table className="sum-table">
            <tbody>
              <tr><td>Subtotal</td><td>{money(t.subtotal)}</td></tr>
              {t.discount > 0 && <tr><td>Discount</td><td>−{money(t.discount)}</td></tr>}
              {t.tax > 0 && <tr><td>Tax</td><td>{money(t.tax)}</td></tr>}
              <tr className="total"><td>Total</td><td data-testid="total">{money(t.total)}</td></tr>
            </tbody>
          </table>
        </div>
        <label className="wide">Terms<textarea rows={4} value={f.terms} onChange={(e) => set("terms", e.target.value)} maxLength={4000} /></label>
        <label>Your commission ($) <span className="muted">(only you see this; it goes to Payday)</span>
          <input type="number" min={0} step="0.01" value={f.commission} onChange={(e) => set("commission", Number(e.target.value))} />
        </label>
        {f.prospect_id && <p className="muted" style={{ alignSelf: "end" }}>Linked to your FirstKnock lead: it&apos;s marked Won when they sign.</p>}
        {error && <div className="notice error wide">{error} {upgrade && <Link href="/plan/">See Sales Pro</Link>}</div>}
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : id ? "Save changes" : "Save and get it signed"}</button>
          {saved && <span className="notice ok">Saved.</span>}
          {quote && quote.status === "open" && <button type="button" className="small ghost" onClick={() => act(`/v1/quotes/${quote.id}/void`)}>Void</button>}
          {quote && <button type="button" className="small ghost" onClick={() => act(`/v1/quotes/${quote.id}`, "DELETE")}>Delete</button>}
        </div>
      </form>
    </div>
  );
}
