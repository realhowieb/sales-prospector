"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import CashFlow from "@/components/CashFlow";
import SaleForm, { blankSale } from "@/components/SaleForm";
import { api, day, FIRSTKNOCK_URL, money, monthLabel, today, type JobBoard, type Sale, type SaleInput, type Payment, type Summary, type Timeline, type WonDeal } from "@/lib/api";

function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function Dashboard() {
  const thisMonth = today().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [writeOffs, setWriteOffs] = useState<number | null>(null);
  const [jobs, setJobs] = useState<JobBoard | null>(null);
  const [won, setWon] = useState<WonDeal[]>([]);
  const [logging, setLogging] = useState<WonDeal | null>(null);
  const openedWon = useRef(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      setError("");
      const [s, w, t] = await Promise.all([
        api<Summary>("/v1/payday/summary", { query: { month, today: today() } }),
        api<{ deals: WonDeal[] }>("/v1/payday/won").catch(() => ({ deals: [] })),
        api<Timeline>("/v1/payday/timeline", { query: { today: today() } }).catch(() => null),
      ]);
      setSummary(s);
      setWon(w.deals);
      // Jobs (signed to installed): a one-line nudge when any need the rep. Quiet before migration 038.
      api<JobBoard>("/v1/payday/jobs", { query: { today: today() } }).then(setJobs).catch(() => setJobs(null));
      // Business miles and expenses logged in Miles (another HS Finest app), for the tax panel.
      api<{ total_deduction: number; trips: number }>("/v1/miles-summary", { query: { year: month.slice(0, 4), today: today() } })
        .then((m) => setWriteOffs(m.trips || m.total_deduction ? m.total_deduction : null)).catch(() => setWriteOffs(null));
      // Opened from FirstKnock's "Log in Payday" on a Won lead: open the form for that deal, filled in.
      const q = new URLSearchParams(location.search);
      const wonId = q.get("won");
      if (wonId && !openedWon.current) {
        openedWon.current = true;
        history.replaceState(null, "", location.pathname);
        const deal = w.deals.find((d) => d.prospect_id === wonId);
        if (deal) {
          setLogging(deal);
          setTimeout(() => document.getElementById("won-log")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
        } else setNote(`${q.get("customer") || "That deal"} is already logged in Payday.`);
      }
      setTimeline(t);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [month]);

  useEffect(() => { load(); }, [load]);

  const addSale = async (sale: SaleInput) => {
    const saved = await api<Sale>("/v1/payday/sales", { method: "POST", body: sale });
    setLogging(null);
    // With a payout rule the server works out the commission, so show what it saved.
    setNote(`Logged ${money(saved?.commission ?? sale.commission)} for ${sale.customer || "that sale"}.`);
    await load();
  };

  /** "Got it" on one payment: a scheduled payment is marked on its own; a sale without a schedule as a whole. */
  const gotPayment = async (p: Payment) => {
    try {
      if (p.payout_id) {
        await api(`/v1/payday/payouts/${p.payout_id}`, { method: "PUT", body: { status: "paid", paid_on: today() } });
        setNote(`Marked ${money(p.amount)} from ${p.customer || "that sale"} (${p.label}) as paid.`);
        await load();
      } else await markPaid(p.sale_id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** The job behind an install payment was installed today: Payday re-dates it (and the payments after it). */
  const installed = async (p: Payment) => {
    try {
      await api(`/v1/payday/sales/${p.sale_id}/installed`, { method: "POST", body: { installed_on: today() } });
      setNote(`Marked ${p.customer || "that sale"} installed today. Its install payment is now dated from today.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const markPaid = async (id: number) => {
    try {
      const { sales } = await api<{ sales: Sale[] }>("/v1/payday/sales");
      const sale = sales.find((s) => s.id === id);
      if (!sale) return;
      await api(`/v1/payday/sales/${id}`, { method: "PUT", body: { ...sale, status: "paid", paid_on: today() } });
      setNote(`Marked ${money(sale.commission)} from ${sale.customer} as paid.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const s = summary;
  const isNow = month === thisMonth;
  const maxHist = Math.max(1, ...(s?.history.map((h) => h.earned) ?? [1]));

  return (
    <div className="page">
      <div className="head">
        <div>
          <h1>Your money</h1>
          <p className="lede">Every sale, every payout, and how close you are to your goal.</p>
        </div>
        <div className="month-pick">
          <button className="ghost small" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">←</button>
          <b>{monthLabel(month)}</b>
          <button className="ghost small" onClick={() => setMonth(shiftMonth(month, 1))} disabled={isNow} aria-label="Next month">→</button>
        </div>
      </div>

      {error && <div className="notice error">{error}</div>}
      {note && <div className="notice ok">{note}</div>}

      {jobs && jobs.at_risk.jobs > 0 && (
        <div className="notice error" style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <span><b>{money(jobs.at_risk.commission)}</b> of commission is on {jobs.at_risk.jobs} job{jobs.at_risk.jobs === 1 ? "" : "s"} that need you before they cancel.</span>
          <Link href="/jobs/">Open Jobs →</Link>
        </div>
      )}
      {timeline && <CashFlow t={timeline} onPaid={gotPayment} onInstalled={installed} />}

      {s && (
        <>
          <div className="stats">
            <div className="stat good"><b>{money(s.earned)}</b><span>Earned{isNow ? " so far" : ""}</span><small>{s.closes} close{s.closes === 1 ? "" : "s"}</small></div>
            {isNow && <div className="stat"><b>{money(s.forecast)}</b><span>On pace for this month</span><small>at your current rate</small></div>}
            <div className="stat"><b>{money(s.paid)}</b><span>Paid to you</span>{s.clawed_back > 0 && <small>−{money(s.clawed_back)} clawed back</small>}</div>
            <div className={`stat${s.overdue_count ? " warn" : ""}`}><b>{money(s.owed)}</b><span>Still owed to you</span>
              <small>{s.overdue_count ? `${s.overdue_count} payout${s.overdue_count === 1 ? "" : "s"} late` : "nothing late"}</small></div>
            <div className="stat"><b>{money(s.tax_set_aside)}</b><span>Set aside for taxes</span><small>{s.tax_rate}% of what you were paid</small></div>
          </div>

          <div className="grid2">
            <section className="panel">
              <h2>Monthly goal</h2>
              {s.goal ? (
                <>
                  <div className="goal-bar" role="progressbar" aria-valuenow={s.goal_pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${s.goal_pct ?? 0}%` }} />
                  </div>
                  <p>
                    <b>{money(s.earned)}</b> of {money(s.goal)}
                    {s.goal_remaining > 0 ? (
                      <> · {money(s.goal_remaining)} to go
                        {s.closes_to_goal != null && <> — about <b>{s.closes_to_goal} more close{s.closes_to_goal === 1 ? "" : "s"}</b> at your {money(s.avg_commission)} average</>}
                      </>
                    ) : <> · <b>Goal hit!</b> 🎉</>}
                  </p>
                </>
              ) : (
                <p className="muted">No goal set. <Link href="/settings/">Set a monthly goal</Link> and Payday counts how many closes you need.</p>
              )}
              {s.history.some((h) => h.earned > 0) ? (
              <div className="history" aria-label="Earned per month">
                {s.history.map((h) => (
                  <div key={h.month} className={h.month === month ? "now" : ""}>
                    <i style={{ height: `${(h.earned / maxHist) * 100}%` }} />
                    <b>{money(h.earned)}</b>
                    <span>{monthLabel(h.month).split(" ")[0].slice(0, 3)}</span>
                  </div>
                ))}
              </div>
              ) : (
                <p className="muted" style={{ marginBottom: 0, fontSize: "0.85rem" }}>Your last six months show up here as a chart once you log sales.</p>
              )}
            </section>

            <section className="panel">
              <h2>Taxes</h2>
              <p style={{ marginTop: 0 }}>Paid so far in {month.slice(0, 4)}: <b>{money(s.ytd_paid)}</b></p>
              <p>Keep about <b>{money(s.ytd_tax_set_aside)}</b> for taxes ({s.tax_rate}% of what you&apos;ve been paid).</p>
              <p>
                {writeOffs !== null
                  ? <>Business miles and expenses in <a href="https://miles.hsfinest.com/">Miles</a>: <b>{money(writeOffs)}</b> of write-offs this year.</>
                  : <>Driving for work? Log your miles in <a href="https://miles.hsfinest.com/">Miles</a>; they lower what you owe.</>}
              </p>
              <p className="muted" style={{ marginBottom: 0, fontSize: "0.85rem" }}>
                Change the percent on <a href="/settings/">Goal &amp; taxes</a>. Paid on a schedule? Set up a <a href="/rules/">payout rule</a>.
              </p>
            </section>
          </div>
        </>
      )}

      {won.length > 0 && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <h2>Won in FirstKnock — log the commission</h2>
          <ul className="list">
            {won.map((w) => (
              <li key={w.prospect_id}>
                <span><b>{w.name || "Lead"}</b> <span className="muted">{w.category}</span></span>
                <button className="small" onClick={() => setLogging(w)}>Log commission</button>
              </li>
            ))}
          </ul>
          {logging && (
            <div style={{ marginTop: 12 }} id="won-log">
              <h3>Log {logging.name}</h3>
              <SaleForm
                key={logging.prospect_id}
                initial={{ ...blankSale(), customer: logging.name, note: logging.outcome ?? "", prospect_id: logging.prospect_id }}
                submitLabel="Log commission"
                onSave={addSale}
                onCancel={() => setLogging(null)}
              />
            </div>
          )}
        </section>
      )}

      <section className="panel">
        <h2>Log a sale</h2>
        <SaleForm onSave={addSale} />
        <p className="muted" style={{ marginBottom: 0 }}>
          Mark a lead <b>Won</b> in <a href={`${FIRSTKNOCK_URL}/pipeline/`}>your FirstKnock pipeline</a> and it shows up here to log.
        </p>
      </section>
    </div>
  );
}
