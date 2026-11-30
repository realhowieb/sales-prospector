"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, money0, type Quote } from "@/lib/api";
import { FREE_QUOTES, usePlan } from "@/lib/plan";

const label = (q: Quote) => (q.status === "signed" ? (q.deposit_amount ? "Signed · deposit in" : q.deposit_due ? "Signed · deposit due" : "Signed")
  : q.status === "void" ? "Voided" : "Waiting to sign");
const short = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export default function Quotes() {
  const { pro } = usePlan();
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState<"all" | "open" | "signed">("all");
  useEffect(() => { api<{ quotes: Quote[] }>("/v1/quotes").then((r) => setQuotes(r.quotes)).catch((e) => setError((e as Error).message)); }, []);

  const month = new Date().toLocaleDateString("en-CA").slice(0, 7);
  const signed = (quotes ?? []).filter((q) => q.status === "signed");
  const thisMonth = signed.filter((q) => (q.signed_at ?? "").slice(0, 7) === month);
  const open = (quotes ?? []).filter((q) => q.status === "open");
  const depositsDue = signed.filter((q) => q.deposit_due > 0 && !q.deposit_amount);
  const list = (quotes ?? []).filter((q) => show === "all" || q.status === show);
  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>Quotes</h1>
        <Link className="button" href="/quote/">+ New quote</Link>
      </div>
      <p className="lede">Write the quote at the table, hand them your phone to sign, and record the deposit. Signed quotes are marked Won in FirstKnock and logged in Payday.</p>
      {error && <div className="notice error">{error}</div>}
      {quotes === null ? !error && <p className="muted">Loading…</p> : !quotes.length ? (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Your first quote takes two minutes</h2>
          <p>Add your company name and terms once in <Link href="/settings/">Your details</Link>, then write a quote. Open a Won lead in FirstKnock to start one with the customer filled in.</p>
          <Link className="button" href="/quote/">Write a quote</Link>
        </div>
      ) : (
        <>
          <div className="stat-row">
            <div className="panel"><span className="muted">Signed this month</span><b>{money0(thisMonth.reduce((s, q) => s + q.total, 0))}</b><span className="muted">{thisMonth.length} quote{thisMonth.length === 1 ? "" : "s"}</span></div>
            <div className="panel"><span className="muted">Waiting to sign</span><b>{money0(open.reduce((s, q) => s + q.total, 0))}</b><span className="muted">{open.length} quote{open.length === 1 ? "" : "s"}</span></div>
            <div className="panel"><span className="muted">Deposits to collect</span><b>{money0(depositsDue.reduce((s, q) => s + q.deposit_due, 0))}</b><span className="muted">{depositsDue.length} signed</span></div>
          </div>
          <div className="row" role="group" aria-label="Show" style={{ marginBottom: 8 }}>
            {(["all", "open", "signed"] as const).map((k) => (
              <button key={k} className={`small ${show === k ? "" : "ghost"}`} aria-pressed={show === k} onClick={() => setShow(k)}>
                {k === "all" ? "All" : k === "open" ? "Waiting" : "Signed"}
              </button>
            ))}
          </div>
          <ul className="quote-list">
            {list.map((q) => (
              <li key={q.id} className={q.status}>
                <Link href={`/quote/?id=${q.id}`}>
                  <span><b>{q.customer_name}</b> · {q.title}<div className="muted" style={{ fontSize: "0.82rem" }}>{q.address ?? ""}{q.address ? " · " : ""}{q.signed_at ? `signed ${short(q.signed_at)}` : `updated ${short(q.updated_at)}`}</div></span>
                  <span className="row" style={{ gap: 8 }}><b>{money0(q.total)}</b><span className={`status ${q.status}`}>{label(q)}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {!pro && <p className="muted" style={{ fontSize: "0.85rem" }}>Free: {FREE_QUOTES} quotes a month. <Link href="/plan/">Sales Pro</Link> makes it unlimited.</p>}
    </div>
  );
}
