"use client";

import { useState } from "react";
import { day, money, type Payment, type Timeline } from "@/lib/api";

/**
 * The cash-flow timeline: Earned & cleared (paid lately), Landing next (by payday, late ones flagged),
 * At risk (sales still inside their clawback window).
 */
const isInstall = (p: Payment) => /install/i.test(p.label);

export default function CashFlow({ t, onPaid, onInstalled }: {
  t: Timeline; onPaid: (p: Payment) => Promise<void>; onInstalled?: (p: Payment) => Promise<void>;
}) {
  const [open, setOpen] = useState<"cleared" | "landing" | "risk" | null>("landing");
  const [busy, setBusy] = useState("");
  const next = t.landing.next;

  const paid = async (p: Payment) => {
    setBusy(`${p.sale_id}-${p.payout_id}`);
    try { await onPaid(p); } finally { setBusy(""); }
  };

  return (
    <section className="cashflow" aria-label="Cash flow">
      <div className="cf-buckets">
        <button className={`cf-bucket cleared${open === "cleared" ? " on" : ""}`} onClick={() => setOpen(open === "cleared" ? null : "cleared")}>
          <span>Earned &amp; cleared</span>
          <b>{money(t.cleared.total)}</b>
          <small>paid in the last {t.cleared.days} days</small>
        </button>
        <button className={`cf-bucket landing${open === "landing" ? " on" : ""}`} onClick={() => setOpen(open === "landing" ? null : "landing")}>
          <span>Landing next</span>
          <b>{next ? money(next.total) : money(0)}</b>
          <small>{next ? (next.late ? `late: was due ${day(next.date)}` : next.date === "no date" ? "no pay date set" : `on ${day(next.date)}`) : "nothing pending"}
            {t.landing.total > (next?.total ?? 0) && <> · {money(t.landing.total)} pending in all</>}</small>
        </button>
        <button className={`cf-bucket risk${open === "risk" ? " on" : ""}`} onClick={() => setOpen(open === "risk" ? null : "risk")}>
          <span>At risk</span>
          <b>{money(t.at_risk.total)}</b>
          <small>{t.at_risk.sales.length ? `${t.at_risk.sales.length} sale${t.at_risk.sales.length === 1 ? "" : "s"} still in a clawback window` : "nothing in a clawback window"}</small>
        </button>
      </div>

      {open === "landing" && (
        <div className="panel cf-detail">
          {t.landing.groups.length ? t.landing.groups.map((g) => (
            <div key={g.date} className="cf-group">
              <h3>
                {g.date === "no date" ? "No pay date" : day(g.date)} <span className="muted">· {money(g.total)}</span>
                {g.late && <span className="status-tag overdue">Late</span>}
              </h3>
              <ul className="list">
                {g.payments.map((p) => (
                  <li key={`${p.sale_id}-${p.payout_id ?? "s"}`}>
                    <span>{p.customer || "Sale"} <span className="muted">· {p.label}{p.deal_ref && ` · #${p.deal_ref}`}</span></span>
                    <span className="actions">
                      <b>{money(p.amount)}</b>
                      {onInstalled && p.payout_id && isInstall(p) && !g.late && (
                        <button className="small ghost" disabled={busy === `${p.sale_id}-${p.payout_id}`} title="The job was installed today: date this payment from today"
                          onClick={async () => { setBusy(`${p.sale_id}-${p.payout_id}`); try { await onInstalled(p); } finally { setBusy(""); } }}>
                          Installed today
                        </button>
                      )}
                      <button className="small ghost" disabled={busy === `${p.sale_id}-${p.payout_id}`} onClick={() => paid(p)}>Got it</button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )) : <p className="muted" style={{ margin: 0 }}>Nothing pending. Log a sale and its payments show up here by payday.</p>}
          {t.landing.late_total > 0 && <p className="notice error" style={{ marginBottom: 0 }}>{money(t.landing.late_total)} is past its expected pay date. The <a href="/audit/">paycheck audit</a> makes a list to show your manager.</p>}
        </div>
      )}

      {open === "cleared" && (
        <div className="panel cf-detail">
          {t.cleared.payments.length ? (
            <ul className="list">
              {t.cleared.payments.map((p) => (
                <li key={`${p.sale_id}-${p.payout_id ?? "s"}`}>
                  <span>{p.customer || "Sale"} <span className="muted">· {p.label}</span></span>
                  <span><b>{money(p.amount)}</b> <span className="muted">· {p.paid_on ? day(p.paid_on) : ""}</span></span>
                </li>
              ))}
            </ul>
          ) : <p className="muted" style={{ margin: 0 }}>No payments marked paid in the last {t.cleared.days} days.</p>}
        </div>
      )}

      {open === "risk" && (
        <div className="panel cf-detail">
          {t.at_risk.sales.length ? (
            <ul className="list">
              {t.at_risk.sales.map((r) => (
                <li key={r.sale_id}>
                  <span>{r.customer || "Sale"}{r.deal_ref && <span className="muted"> · #{r.deal_ref}</span>}
                    <div className="muted" style={{ fontSize: "0.82rem" }}>Safe after {day(r.until)} · {r.days_left} day{r.days_left === 1 ? "" : "s"} left</div>
                  </span>
                  <span className="cf-risk">
                    {r.paid_at_risk > 0 && <span><b>{money(r.paid_at_risk)}</b> <span className="muted">paid, could be clawed back</span></span>}
                    {r.pending_at_risk > 0 && <span><b>{money(r.pending_at_risk)}</b> <span className="muted">not paid yet</span></span>}
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="muted" style={{ margin: 0 }}>No sales inside a clawback window. Set a window on a payout rule or a sale to track it.</p>}
        </div>
      )}
    </section>
  );
}
