"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import JobDetail from "@/components/JobDetail";
import { api, day, JOB_STAGE_LABEL, money, OPEN_JOB_STAGES, today, type Job, type JobBoard, type JobSettings, type JobStage } from "@/lib/api";

function JobCard({ job, onOpen }: { job: Job; onOpen: () => void }) {
  const when = job.stage === "scheduled" && job.install_on ? `Install ${day(job.install_on)}`
    : job.stage === "cooling_off" && job.cancel_window_ends ? `Can cancel until ${day(job.cancel_window_ends)}`
    : job.stage === "installed" && job.safe_on ? `Safe ${day(job.safe_on)}`
    : job.stage === "safe" && job.installed_on ? `Installed ${day(job.installed_on)}`
    : job.stage === "cancelled" ? `Cancelled ${day(job.cancelled_on)}${job.cancel_reason ? ` · ${job.cancel_reason}` : ""}`
    : `Signed ${day(job.signed_on)}`;
  return (
    <button className={`job-card${job.risks.length ? " flagged" : ""}`} onClick={onOpen}>
      <b>{job.customer_name}</b>
      <span className="meta">{[job.product, job.commission != null ? money(job.commission) : ""].filter(Boolean).join(" · ")}</span>
      <div className="meta">{when}</div>
      {job.next_step && (job.step_list?.length ?? 0) > 1 && job.stage !== "cancelled" && <div className="meta">Next: {job.next_step}</div>}
      {job.risks[0] && <div className="risk">{job.risks[0].text}</div>}
    </button>
  );
}

const blank = { customer_name: "", customer_phone: "", customer_email: "", address: "", product: "", signed_on: today(), install_on: "" };

export default function Jobs() {
  const [board, setBoard] = useState<JobBoard | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [done, setDone] = useState<"safe" | "cancelled" | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [prefs, setPrefs] = useState<JobSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const b = await api<JobBoard>("/v1/payday/jobs", { query: { today: today() } });
      setBoard(b);
      setPrefs((p) => p ?? b.settings);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    const id = Number(new URLSearchParams(location.search).get("job"));  // opened from an email
    if (id) setOpen(id);
  }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const j = await api<Job>("/v1/payday/jobs", { method: "POST", query: { today: today() },
        body: { ...form, install_on: form.install_on || null } });
      setForm(blank);
      setAdding(false);
      await load();
      setOpen(j.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const savePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setPrefs(await api<JobSettings>("/v1/payday/jobs-settings", { method: "PUT", body: prefs }));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const jobs = board?.jobs ?? [];
  const flagged = jobs.filter((j) => j.risks.length);
  const atCap = board?.free_open_jobs != null && board.open >= board.free_open_jobs;

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1>Jobs</h1>
          <p className="lede">Every job you sold, from signed to installed and safe from clawback. Flags the ones likely to cancel, so you can save them while there&apos;s time.</p>
        </div>
        <button onClick={() => setAdding((v) => !v)} disabled={atCap && !adding}>{adding ? "Close" : "+ Add job"}</button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {atCap && (
        <div className="notice info">Free accounts track {board!.free_open_jobs} open jobs at a time. <Link href="/plan/">Upgrade to Sales Pro</Link> for unlimited.</div>
      )}

      {adding && (
        <form className="panel controls" onSubmit={add} style={{ marginBottom: 14 }}>
          <label>Customer<input required value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} /></label>
          <label>Phone<input value={form.customer_phone} onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} /></label>
          <label>Email<input type="email" value={form.customer_email} onChange={(e) => setForm({ ...form, customer_email: e.target.value })} /></label>
          <label>Product<input value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} /></label>
          <label className="wide">Address<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          <label>Signed on<input type="date" required value={form.signed_on} max={today()} onChange={(e) => setForm({ ...form, signed_on: e.target.value })} /></label>
          <label>Install date (if set)<input type="date" value={form.install_on} onChange={(e) => setForm({ ...form, install_on: e.target.value })} /></label>
          <div><button>Add job</button></div>
          <p className="muted wide" style={{ margin: 0, fontSize: "0.82rem" }}>
            Quotes signed in Closer become jobs on their own. For a sale already in Payday, use <b>Track job</b> on the <Link href="/sales/">Sales</Link> page so the two stay linked.
          </p>
        </form>
      )}

      {board === null ? <p className="muted">Loading…</p> : (
        <>
          <div className="stats">
            <div className={`stat${board.at_risk.jobs ? " warn" : ""}`}><b>{money(board.at_risk.commission)}</b><span>commission on {board.at_risk.jobs} job{board.at_risk.jobs === 1 ? "" : "s"} that need you</span></div>
            <div className="stat"><b>{board.open}</b><span>open jobs</span></div>
            <div className="stat"><b>{board.installs_this_week}</b><span>installs in the next 7 days</span></div>
            <div className="stat"><b>{board.counts.cooling_off}</b><span>still in cooling-off</span></div>
          </div>

          {flagged.length > 0 && (
            <section className="panel" style={{ marginBottom: 14 }}>
              <h2>Needs you today</h2>
              <div className="needs-list">
                {flagged.map((j) => (
                  <button key={j.id} className="job-card flagged" onClick={() => setOpen(j.id)} style={{ marginBottom: 0 }}>
                    <b>{j.customer_name} <span className={`stage-tag ${j.stage}`} style={{ marginLeft: 6 }}>{j.stage_label}</span></b>
                    {j.risks.map((r) => <div key={r.code} className="risk">{r.text}</div>)}
                  </button>
                ))}
              </div>
            </section>
          )}

          {(board.referral_ready > 0 || board.review_ready > 0) && (
            <section className="panel referral-ready" style={{ marginBottom: 14 }}>
              <h2>Happy customers: ready to ask</h2>
              <p className="muted" style={{ margin: "0 0 8px" }}>Installed and safe from clawback, the best time to ask for friends and a review.</p>
              <div className="needs-list">
                {jobs.filter((j) => j.referral_ready || j.review_ready).map((j) => (
                  <button key={j.id} className="job-card" onClick={() => setOpen(j.id)} style={{ marginBottom: 0 }}>
                    <b>{j.customer_name}</b>
                    <span className="meta">{[j.product, j.installed_on ? `installed ${day(j.installed_on)}` : ""].filter(Boolean).join(" · ")} · Ask for{" "}
                      {[j.referral_ready && "a referral", j.review_ready && "a review"].filter(Boolean).join(" and ")} →</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {!jobs.length ? (
            <div className="panel">
              <p style={{ margin: 0 }}>No jobs yet. When a customer signs a quote in <a href="https://closer.hsfinest.com">Closer</a>, it shows up here on its own.
                You can also <button className="small ghost link" onClick={() => setAdding(true)}>add one</button> or track a sale from the <Link href="/sales/">Sales</Link> page.</p>
            </div>
          ) : (
            <div className="jobs-board">
              {OPEN_JOB_STAGES.map((st) => {
                const col = jobs.filter((j) => j.stage === st);
                return (
                  <div className="jobs-col" key={st}>
                    <h3><span>{JOB_STAGE_LABEL[st]}</span><span>{col.length}</span></h3>
                    {col.map((j) => <JobCard key={j.id} job={j} onOpen={() => setOpen(j.id)} />)}
                  </div>
                );
              })}
            </div>
          )}

          {(board.counts.safe > 0 || board.counts.cancelled > 0) && (
            <section style={{ margin: "8px 0 20px" }}>
              <div className="chips">
                {(["safe", "cancelled"] as JobStage[]).map((st) => (
                  <button key={st} className={`chip${done === st ? " on" : ""}`} onClick={() => setDone(done === st ? null : st as "safe" | "cancelled")}>
                    {JOB_STAGE_LABEL[st]} · {board.counts[st]}</button>
                ))}
              </div>
              {done && (
                <div className="jobs-board" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
                  {jobs.filter((j) => j.stage === done).map((j) => <JobCard key={j.id} job={j} onOpen={() => setOpen(j.id)} />)}
                </div>
              )}
            </section>
          )}

          {prefs && (
            <form id="settings" className="panel" onSubmit={savePrefs} style={{ marginTop: 20 }}>
              <h2>Job settings</h2>
              <div className="controls">
                <label>Cooling-off window (business days)
                  <input type="number" min={0} max={30} value={prefs.cancel_business_days} onChange={(e) => setPrefs({ ...prefs, cancel_business_days: Number(e.target.value) })} />
                </label>
                <label>Flag when not scheduled after (days)
                  <input type="number" min={1} max={90} value={prefs.unscheduled_days} onChange={(e) => setPrefs({ ...prefs, unscheduled_days: Number(e.target.value) })} />
                </label>
                <label>Flag when on hold for (days)
                  <input type="number" min={1} max={180} value={prefs.hold_days} onChange={(e) => setPrefs({ ...prefs, hold_days: Number(e.target.value) })} />
                </label>
                <label className="check-label"><input type="checkbox" checked={prefs.email_alerts} onChange={(e) => setPrefs({ ...prefs, email_alerts: e.target.checked })} />
                  Morning email when a job needs me</label>
                {"trade" in prefs && board?.trades && (
                  <label className="wide">My trade (the steps each job follows)
                    <select value={prefs.trade} onChange={(e) => setPrefs({ ...prefs, trade: e.target.value })}>
                      {board.trades.map((t) => <option key={t.key} value={t.key}>{t.label}: {t.steps.join(" → ")}</option>)}
                    </select>
                  </label>
                )}
                {"review_url" in prefs && (
                  <label className="wide">Review link (where customers leave you a review)
                    <input type="url" placeholder="https://g.page/r/…/review" value={prefs.review_url ?? ""} maxLength={500}
                      onChange={(e) => setPrefs({ ...prefs, review_url: e.target.value })} />
                  </label>
                )}
              </div>
              <p className="muted" style={{ fontSize: "0.82rem" }}>
                The cooling-off window counts Monday to Saturday after the day it&apos;s signed (the FTC&apos;s door-to-door rule is 3 business days). Your state or company may give
                customers longer; set it to match. It applies to new jobs.
              </p>
              <div className="row"><button className="small">Save settings</button>{saved && <span className="muted">Saved</span>}</div>
            </form>
          )}
        </>
      )}

      {open !== null && board && (
        <JobDetail id={open} reasons={board.cancel_reasons} trades={board.trades ?? []} onClose={() => { setOpen(null); history.replaceState(null, "", location.pathname); }} onChanged={load} />
      )}
    </div>
  );
}
