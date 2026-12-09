"use client";

import { useEffect, useState } from "react";
import { api, day, dayOf, money, today, type Job, type JobEvent, type JobReferral, type JobReview, type JobSettings, type Trade } from "@/lib/api";

const EVENT_LABEL: Record<string, string> = {
  created: "Job started", scheduled: "Install date set", installed: "Installed", hold: "Put on hold", resume: "Back on",
  cancelled: "Cancelled", reopened: "Reopened", contact: "You checked in", customer_question: "Customer asked a question",
  customer_reschedule: "Customer asked to reschedule", link_sent: "Status link sent", note: "Note",
  referral_asked: "Asked for referrals", review_asked: "Asked for a review",
};

function eventText(e: JobEvent): string {
  const d = e.detail ?? {};
  if (e.kind === "step") return String(d.done) === "false" ? `${d.label}: undone` : `${d.label}${d.on ? `: ${day(d.on)}` : ""}`;
  const extra = d.text || d.note || d.reason || (d.on ? day(d.on) : "") || (d.from === "closer" ? "from a signed quote in Closer" : "");
  return `${EVENT_LABEL[e.kind] ?? e.kind}${extra ? `: ${extra}` : ""}`;
}

/** Text, email or copy a message (the rep can edit it in their messages app before it goes). */
function SendBox({ message, phone, email, subject, onSent }: {
  message: string; phone: string | null; email: string | null; subject: string; onSent?: () => void;
}) {
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied("yes");
      onSent?.();
    } catch {
      setCopied("no");  // the browser refused: the rep can still select the message above and copy it
    }
    setTimeout(() => setCopied(""), 4000);
  };
  return (
    <>
      <p style={{ margin: "0 0 8px", fontSize: "0.88rem", background: "var(--bar)", padding: 10, borderRadius: 8, userSelect: "all" }}>{message}</p>
      <div className="row">
        {phone && <a className="button small" href={`sms:${phone}?&body=${encodeURIComponent(message)}`} onClick={onSent}>Text it</a>}
        {email && <a className="button small ghost" href={`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`} onClick={onSent}>Email it</a>}
        <button className="small ghost" onClick={copy}>{copied === "yes" ? "Copied" : "Copy message"}</button>
      </div>
      {copied === "no" && <p className="muted" style={{ margin: "6px 0 0", fontSize: "0.8rem" }}>Couldn&apos;t copy here. Tap the message above to select it, then copy.</p>}
    </>
  );
}

function ReferralSend({ job, referral }: { job: Job; referral: JobReferral }) {
  return <SendBox message={referral.message} phone={job.customer_phone} email={job.customer_email} subject="Know anyone who'd want the same?" />;
}

/** One job, opened from the board: schedule it, mark it installed, check in, send the status link, hold or cancel. */
export default function JobDetail({ id, reasons, trades, onClose, onChanged }: {
  id: number; reasons: string[]; trades: Trade[]; onClose: () => void; onChanged: () => void;
}) {
  const [job, setJob] = useState<(Job & { events: JobEvent[]; referral: JobReferral | null; review: JobReview | null }) | null>(null);
  const [reward, setReward] = useState("");
  const [reviewUrl, setReviewUrl] = useState("");
  const [installOn, setInstallOn] = useState("");
  const [installedOn, setInstalledOn] = useState(today());
  const [contactNote, setContactNote] = useState("");
  const [reason, setReason] = useState("");
  const [edit, setEdit] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({ customer_name: "", customer_phone: "", customer_email: "", address: "", product: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const load = async () => {
    try {
      const j = await api<Job & { events: JobEvent[]; referral: JobReferral | null; review: JobReview | null }>(`/v1/payday/jobs/${id}`, { query: { today: today() } });
      setJob(j);
      setInstallOn(j.install_on ?? "");
      setFields({ customer_name: j.customer_name, customer_phone: j.customer_phone ?? "", customer_email: j.customer_email ?? "",
        address: j.address ?? "", product: j.product, note: j.note, ...(j.step_list ? { trade: j.trade ?? "" } : {}) });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const act = async (path: string, body?: unknown, method = "POST") => {
    setBusy(true);
    setError("");
    try {
      await api(`/v1/payday/jobs/${id}${path}`, { method, body, query: { today: today() } });
      await load();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm("Stop tracking this job? Its Payday sale stays as it is.")) return;
    await act("", undefined, "DELETE");
    onClose();
  };

  const linkSent = () => api(`/v1/payday/jobs/${id}/link-sent`, { method: "POST" }).then(load).catch(() => {});
  const first = job?.customer_name.split(" ")[0] ?? "";
  const msg = job ? `Hi ${first}, here's where your install stands. You can check it anytime or send me a question: ${job.status_url}` : "";
  const closed = job?.stage === "cancelled" || job?.stage === "safe";

  return (
    <>
      <div className="drawer-back" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Job">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
          <span className="muted">Job</span>
          <button className="small ghost" onClick={onClose} aria-label="Close">✕ Close</button>
        </div>
        {error && <div className="notice error">{error}</div>}
        {!job ? <p className="muted">Loading…</p> : (
          <>
            <div className="panel">
              <h2>{job.customer_name}</h2>
              <div className="row" style={{ gap: 8 }}>
                <span className={`stage-tag ${job.stage}`}>{job.stage_label}</span>
                {job.product && <span className="muted">{job.product}</span>}
              </div>
              <p className="muted" style={{ margin: "8px 0 0", fontSize: "0.88rem" }}>
                Signed {day(job.signed_on)}
                {job.stage === "cooling_off" && job.cancel_window_ends && ` · can cancel until ${day(job.cancel_window_ends)}`}
                {job.commission != null && <> · <b style={{ color: "var(--text)" }}>{money(job.commission)}</b> commission</>}
                {job.safe_on && ` · safe from clawback ${job.safe_on <= today() ? "since" : "on"} ${day(job.safe_on)}`}
                {job.cancelled_on && ` · cancelled ${day(job.cancelled_on)}${job.cancel_reason ? ` (${job.cancel_reason})` : ""}`}
              </p>
              {job.risks.map((r) => <div key={r.code} className="notice error" style={{ marginBottom: 0 }}>{r.text}</div>)}
            </div>

            {!job.cancelled_on && job.step_list && job.step_list.length > 1 && (
              <div className="panel">
                <h3 style={{ margin: "0 0 4px" }}>Steps</h3>
                <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                  {trades.find((t) => t.key === job.trade_used)?.label ?? "Steps"}. The customer&apos;s status page shows these too.
                </p>
                <ol className="job-steps">
                  {job.step_list.map((st) => (
                    <li key={st.key} className={st.done ? "done" : ""}>
                      <span>{st.done ? "✓" : "○"} {st.label}{st.done_on ? ` · ${day(st.done_on)}` : st.done ? " · done" : ""}</span>
                      {st.key === "install" ? (
                        !st.done && <span className="muted" style={{ fontSize: "0.8rem" }}>Mark installed below</span>
                      ) : st.done_on ? (
                        <button className="small ghost" disabled={busy} onClick={() => act("/step", { key: st.key, done: false })}>Undo</button>
                      ) : !st.done && (
                        <button className="small" disabled={busy} onClick={() => act("/step", { key: st.key })}>Done today</button>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {!closed && !job.installed_on && (
              <div className="panel">
                <h3 style={{ margin: "0 0 8px" }}>Install</h3>
                <div className="row">
                  <label className="inline">Scheduled for
                    <input type="date" value={installOn} onChange={(e) => setInstallOn(e.target.value)} />
                  </label>
                  <button className="small" disabled={busy || installOn === (job.install_on ?? "")}
                    onClick={() => act("", { install_on: installOn || null }, "PUT")}>{installOn ? "Save date" : "Clear date"}</button>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <label className="inline">Installed on
                    <input type="date" value={installedOn} max={today()} onChange={(e) => setInstalledOn(e.target.value)} />
                  </label>
                  <button className="small" disabled={busy || !installedOn} onClick={() => act("/installed", { installed_on: installedOn })}>Mark installed</button>
                </div>
                {job.payday_sale_id && <p className="muted" style={{ fontSize: "0.8rem", margin: "8px 0 0" }}>Marking it installed re-dates the sale&apos;s install payment in Payday.</p>}
              </div>
            )}

            {job.installed_on && !job.cancelled_on && (
              <div className={`panel${job.referral_ready ? " referral-ready" : ""}`}>
                <h3 style={{ margin: "0 0 4px" }}>{job.referral ? "Referrals" : "Ask for a referral"}</h3>
                {job.referral ? (
                  <>
                    <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                      Asked {dayOf(job.referral.asked_at)}{job.referral.reward ? `, with ${job.referral.reward} per friend` : ""}.{" "}
                      <b style={{ color: "var(--text)" }}>{job.referral.friends} friend{job.referral.friends === 1 ? "" : "s"}</b> signed up so far
                      {job.referral.friends > 0 && <> (they&apos;re in your <a href="https://firstknock.hsfinest.com/referrals/">FirstKnock pipeline</a>)</>}.
                      {!job.referral.active && " The link is turned off in FirstKnock."}
                    </p>
                    <ReferralSend job={job} referral={job.referral} />
                  </>
                ) : (
                  <>
                    <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                      {job.referral_ready ? "It's installed and safe from clawback: the best time to ask a happy customer for friends. "
                        : "You can ask now, or wait until it's safe from clawback (Payday reminds you then). "}
                      This makes their own referral link. Friends who use it land in your FirstKnock pipeline.
                    </p>
                    <div className="row">
                      <input style={{ flex: 1 }} placeholder="Reward per friend (optional), e.g. a $50 gift card" value={reward} maxLength={120}
                        onChange={(e) => setReward(e.target.value)} />
                      <button className="small" disabled={busy} onClick={() => act("/referral", { reward })}>Make referral link</button>
                    </div>
                  </>
                )}
              </div>
            )}

            {job.installed_on && !job.cancelled_on && job.review && (
              <div className={`panel${job.review_ready ? " referral-ready" : ""}`}>
                <h3 style={{ margin: "0 0 4px" }}>Ask for a review</h3>
                {job.review.url && job.review.message ? (
                  <>
                    <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                      {job.review.asked_at ? `Asked ${dayOf(job.review.asked_at)}. You can send it again.` : "Reviews from happy customers bring in the next ones."}
                    </p>
                    <SendBox message={job.review.message} phone={job.customer_phone} email={job.customer_email}
                      subject="A quick favor" onSent={() => !job.review?.asked_at && act("/review-asked")} />
                  </>
                ) : (
                  <form className="row" onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    setError("");
                    try {
                      const prefs = await api<JobSettings>("/v1/payday/jobs-settings");
                      await api("/v1/payday/jobs-settings", { method: "PUT", body: { ...prefs, review_url: reviewUrl } });
                      await load();
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}>
                    <p className="muted" style={{ margin: 0, fontSize: "0.85rem", flexBasis: "100%" }}>
                      Where should customers leave you a review? Paste your Google Business review link (or Yelp, or your company&apos;s page) once and every job can use it.
                    </p>
                    <input type="url" required style={{ flex: 1 }} placeholder="https://g.page/r/…/review" value={reviewUrl} maxLength={500}
                      onChange={(e) => setReviewUrl(e.target.value)} />
                    <button className="small" disabled={busy}>Save link</button>
                  </form>
                )}
              </div>
            )}

            {!closed && (
              <div className="panel">
                <h3 style={{ margin: "0 0 8px" }}>Check in</h3>
                <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                  {job.last_contact_at ? `Last check-in ${dayOf(job.last_contact_at)}.` : "No check-in logged yet."}
                  {job.risks.some((r) => r.code === "customer_waiting") && ` They wrote on ${dayOf(job.customer_request_at)}: see History below. Logging a check-in marks it answered.`}
                </p>
                <div className="row">
                  <input style={{ flex: 1 }} placeholder="What you talked about (optional)" value={contactNote} maxLength={1000}
                    onChange={(e) => setContactNote(e.target.value)} />
                  <button className="small" disabled={busy} onClick={async () => { await act("/contact", { note: contactNote }); setContactNote(""); }}>Log check-in</button>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  {job.customer_phone && <a className="button small ghost" href={`tel:${job.customer_phone}`}>📞 Call</a>}
                  {job.customer_phone && <a className="button small ghost" href={`sms:${job.customer_phone}`}>💬 Text</a>}
                </div>
              </div>
            )}

            <div className="panel">
              <h3 style={{ margin: "0 0 4px" }}>Customer status page</h3>
              <p className="muted" style={{ margin: "0 0 8px", fontSize: "0.85rem" }}>
                A page with no sign-in showing their install progress and your contact info, so they don&apos;t wonder what&apos;s happening.
                It shows your company from Closer, never Payday or your commission.
                {job.status_seen_at ? ` They last opened it ${dayOf(job.status_seen_at)}.` : " They haven't opened it yet."}
              </p>
              <div className="row">
                {job.customer_phone && <a className="button small" href={`sms:${job.customer_phone}?&body=${encodeURIComponent(msg)}`} onClick={linkSent}>Text it</a>}
                {job.customer_email && <a className="button small ghost" href={`mailto:${job.customer_email}?subject=${encodeURIComponent("Your install status")}&body=${encodeURIComponent(msg)}`} onClick={linkSent}>Email it</a>}
                <button className="small ghost" onClick={async () => {
                  try { await navigator.clipboard.writeText(job.status_url); setCopied(true); linkSent(); setTimeout(() => setCopied(false), 2000); }
                  catch { setError(`Couldn't copy here. The link is ${job.status_url}`); }
                }}>
                  {copied ? "Copied" : "Copy link"}</button>
                <a className="small" href={job.status_url} target="_blank" rel="noreferrer">Preview</a>
              </div>
            </div>

            <div className="panel">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h3 style={{ margin: 0 }}>Details</h3>
                {!edit && <button className="small ghost" onClick={() => setEdit(true)}>Edit</button>}
              </div>
              {edit ? (
                <form style={{ display: "grid", gap: 8, marginTop: 8 }} onSubmit={async (e) => { e.preventDefault(); await act("", fields, "PUT"); setEdit(false); }}>
                  <label>Customer<input required value={fields.customer_name} onChange={(e) => setFields({ ...fields, customer_name: e.target.value })} /></label>
                  <label>Phone<input value={fields.customer_phone} onChange={(e) => setFields({ ...fields, customer_phone: e.target.value })} /></label>
                  <label>Email<input type="email" value={fields.customer_email} onChange={(e) => setFields({ ...fields, customer_email: e.target.value })} /></label>
                  <label>Address<input value={fields.address} onChange={(e) => setFields({ ...fields, address: e.target.value })} /></label>
                  <label>Product<input value={fields.product} onChange={(e) => setFields({ ...fields, product: e.target.value })} /></label>
                  {"trade" in fields && trades.length > 0 && (
                    <label>Steps to follow
                      <select value={fields.trade} onChange={(e) => setFields({ ...fields, trade: e.target.value })}>
                        <option value="">My default ({trades.find((t) => t.key === job.trade_used && !job.trade)?.label ?? "from Job settings"})</option>
                        {trades.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                      </select>
                    </label>
                  )}
                  <label>Note<textarea rows={3} value={fields.note} onChange={(e) => setFields({ ...fields, note: e.target.value })} /></label>
                  <div className="row"><button className="small" disabled={busy}>Save</button><button type="button" className="small ghost" onClick={() => setEdit(false)}>Cancel</button></div>
                </form>
              ) : (
                <p style={{ margin: "8px 0 0", fontSize: "0.9rem" }}>
                  {[job.customer_phone, job.customer_email, job.address].filter(Boolean).join(" · ") || <span className="muted">No contact details yet.</span>}
                  {job.note && <><br /><span className="muted">{job.note}</span></>}
                </p>
              )}
            </div>

            <div className="panel">
              <h3 style={{ margin: "0 0 8px" }}>History</h3>
              <ul className="events">
                {job.events.map((e) => <li key={e.id}><span>{eventText(e)}</span><span className="muted nowrap">{dayOf(e.at)}</span></li>)}
                {!job.events.length && <li className="muted">Nothing yet.</li>}
              </ul>
            </div>

            <div className="panel">
              {job.cancelled_on ? (
                <button className="small ghost" disabled={busy} onClick={() => act("/reopen")}>Reopen job</button>
              ) : (
                <div style={{ display: "grid", gap: 10 }}>
                  {!job.installed_on && (
                    <div><button className="small ghost" disabled={busy} onClick={() => act("/hold", { on_hold: !job.on_hold })}>
                      {job.on_hold ? "Take off hold" : "Put on hold"}</button></div>
                  )}
                  <div className="row">
                    <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why it cancelled">
                      <option value="">Why did it cancel?</option>
                      {reasons.map((r) => <option key={r}>{r}</option>)}
                    </select>
                    <button className="small ghost" disabled={busy || !reason} style={{ color: "var(--err)" }}
                      onClick={() => confirm(`Cancel ${job.customer_name}'s job? ${job.payday_sale_id ? "Its Payday sale will be cancelled (or clawed back if any of it was paid)." : ""}`) && act("/cancel", { reason })}>
                      Cancel job</button>
                  </div>
                </div>
              )}
              <div style={{ marginTop: 12 }}><button className="small ghost link" onClick={remove}>Stop tracking this job</button></div>
            </div>
          </>
        )}
      </aside>
    </>
  );
}
