"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Onboard from "@/components/Onboard";
import { api, day, PAYDAY_URL, today, type TeamJobs } from "@/lib/api";
import { useCrew } from "@/lib/useCrew";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const days = (v: number | null) => (v == null ? "—" : `${v} day${v === 1 ? "" : "s"}`);

export default function TeamJobsPage() {
  const { view, setView, error } = useCrew();
  const [data, setData] = useState<TeamJobs | null>(null);
  const [err, setErr] = useState("");
  const manager = view?.team ? view.me.role === "manager" : false;

  useEffect(() => {
    if (!manager) return;
    api<TeamJobs>("/v1/crew/jobs", { query: { today: today() } }).then(setData).catch((e) => setErr((e as Error).message));
  }, [manager]);

  if (error) return <div className="page"><div className="notice error">{error}</div></div>;
  if (!view) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!view.team) return <Onboard onDone={setView} />;
  if (!manager) {
    return (
      <div className="page">
        <h1>Jobs</h1>
        <p className="lede">Your team&apos;s jobs are for the manager. Track your own installs, cancellations and clawback
          windows in <a href={`${PAYDAY_URL}/jobs/`}>Payday Jobs</a>.</p>
      </div>
    );
  }

  const t = data?.totals;
  return (
    <div className="page">
      <h1>Jobs</h1>
      <p className="lede">
        Every job your reps track in <a href={`${PAYDAY_URL}/jobs/`}>Payday Jobs</a>, from signed to installed. Rates are over
        the last {data?.window_days ?? 90} days. You see each job&apos;s stage and what&apos;s wrong, never the customer&apos;s phone, email or address.
      </p>
      {err && <div className="notice error">{err}</div>}
      {data === null && !err && <p className="muted">Loading…</p>}

      {data && t && (
        t.tracking === 0 ? (
          <div className="panel empty">
            <h2>No jobs yet</h2>
            <p className="muted">Jobs show up here once your reps track them in Payday: from a signed Closer quote, or &quot;Track job&quot; on a sale.
              Share <a href={`${PAYDAY_URL}/jobs/`}>{PAYDAY_URL.replace(/^https?:\/\//, "")}/jobs</a> with your team.</p>
          </div>
        ) : (
          <>
            <div className="stats">
              <div className="stat"><b>{t.at_risk}</b><span>jobs that need a rep{t.at_risk_commission ? ` · ${usd.format(t.at_risk_commission)} at stake` : ""}</span></div>
              <div className="stat"><b>{t.open}</b><span>open jobs</span></div>
              <div className="stat"><b>{pct(t.cancel_rate)}</b><span>cancel rate ({t.cancelled} of {t.signed} signed)</span></div>
              <div className="stat"><b>{days(t.avg_days_to_install)}</b><span>average from signing to install</span></div>
            </div>

            <section className="panel" style={{ marginBottom: 14 }}>
              <h2>Needs attention</h2>
              {data.at_risk.length ? (
                <div className="scroll">
                  <table>
                    <thead><tr><th>Rep</th><th>Customer</th><th>Stage</th><th>What&apos;s wrong</th><th className="nowrap">At stake</th></tr></thead>
                    <tbody>
                      {data.at_risk.map((j) => (
                        <tr key={j.id}>
                          <td className="nowrap">{j.rep}</td>
                          <td><b>{j.customer_name}</b><div className="muted" style={{ fontSize: "0.8rem" }}>
                            {[j.product, j.signed_on ? `signed ${day(j.signed_on)}` : ""].filter(Boolean).join(" · ")}</div></td>
                          <td className="nowrap"><span className="tag">{j.stage_label}</span>{j.next_step && <div className="muted" style={{ fontSize: "0.8rem" }}>Next: {j.next_step}</div>}</td>
                          <td>{j.risks.map((r) => <div key={r}>{r}</div>)}</td>
                          <td className="nowrap">{j.commission != null ? usd.format(j.commission) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="muted" style={{ margin: 0 }}>Nothing flagged. Every open job is on track.</p>}
            </section>

            <div className="grid2" style={{ alignItems: "start" }}>
              <section className="panel">
                <h2>By rep</h2>
                <div className="scroll">
                  <table>
                    <thead><tr><th>Rep</th><th>Open</th><th>Need a rep</th><th>Cancel rate</th><th className="nowrap">Days to install</th></tr></thead>
                    <tbody>
                      {data.reps.map((r) => (
                        <tr key={r.user_id}>
                          <td className="nowrap"><b>{r.name}</b></td>
                          <td>{r.open}</td>
                          <td>{r.at_risk}{r.at_risk_commission ? <span className="muted"> · {usd.format(r.at_risk_commission)}</span> : null}</td>
                          <td className="nowrap">{pct(r.cancel_rate)}{r.signed ? <span className="muted"> · {r.cancelled}/{r.signed}</span> : null}</td>
                          <td>{r.avg_days_to_install ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted" style={{ margin: "8px 0 0", fontSize: "0.8rem" }}>
                  Reps who don&apos;t track jobs in Payday show zeros. <Link href="/team/">Team</Link>
                </p>
              </section>
              <section className="panel">
                <h2>Why jobs cancel</h2>
                {data.cancel_reasons.length ? (
                  <ul className="list">
                    {data.cancel_reasons.map((c) => (
                      <li key={c.reason}><span>{c.reason}</span><b>{c.count}</b></li>
                    ))}
                  </ul>
                ) : <p className="muted" style={{ margin: 0 }}>No cancellations in the last {data.window_days} days.</p>}
              </section>
            </div>
          </>
        )
      )}
    </div>
  );
}
