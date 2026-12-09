"use client";

import { useEffect, useState } from "react";
import { api, day, type PublicJob } from "@/lib/api";

/** The customer's install status page. No sign-in, opened from a link the rep texts or emails. Shows the rep's
 * company (from Closer), never Payday or any commission. */
export default function JobStatus() {
  const [code, setCode] = useState("");
  const [job, setJob] = useState<PublicJob | null>(null);
  const [broken, setBroken] = useState("");
  const [kind, setKind] = useState<"question" | "reschedule" | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const c = new URLSearchParams(location.search).get("c") ?? "";
    setCode(c);
    api<PublicJob>(`/v1/public/job/${encodeURIComponent(c)}`).then(setJob).catch((e) => setBroken((e as Error).message));
  }, []);

  useEffect(() => {
    if (job) document.title = `Your install status${job.company ? ` · ${job.company}` : ""}`;
  }, [job]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/v1/public/job/${encodeURIComponent(code)}/message`, { method: "POST", body: { kind, text, reply_to: replyTo } });
      setSent(true);
      setKind(null);
      setText("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (broken) return (
    <div className="page" style={{ maxWidth: 560, textAlign: "center" }}>
      <h1>This status link isn&apos;t working</h1><p className="muted">{broken}</p>
    </div>
  );
  if (!job) return <div className="page" style={{ maxWidth: 560 }}><p className="muted">Loading…</p></div>;

  const who = job.rep || job.company || "your rep";
  const headline = job.cancelled ? "This job was cancelled"
    : job.installed_on ? "Your install is done"
    : job.on_hold ? "Your install is on hold for now"
    : job.install_on ? `Your install is set for ${day(job.install_on)}`
    : "We're getting your install scheduled";

  return (
    <div className="page" style={{ maxWidth: 560 }}>
      {job.company && <p className="muted" style={{ margin: "0 0 4px", fontWeight: 600 }}>{job.company}</p>}
      <h1>{job.customer_first_name ? `Hi ${job.customer_first_name}, ` : ""}{headline.charAt(0).toLowerCase() + headline.slice(1)}</h1>
      {job.product && <p className="lede" style={{ marginBottom: 0 }}>{job.product} · signed {day(job.signed_on)}</p>}

      {!job.cancelled && (
        <ol className="status-steps panel">
          {job.steps.map((s, i) => (
            <li key={s.label} className={s.done ? "done" : ""}>
              <span className="dot">{s.done ? "✓" : i + 1}</span>
              {s.label}
              {s.label === "Install scheduled" && job.install_on && !job.installed_on && <span className="muted" style={{ fontWeight: 400 }}>· {day(job.install_on)}</span>}
              {s.label === "Installed" && job.installed_on && <span className="muted" style={{ fontWeight: 400 }}>· {day(job.installed_on)}</span>}
            </li>
          ))}
        </ol>
      )}

      <div className="panel" style={{ margin: "14px 0" }}>
        <p style={{ margin: 0 }}>Questions? <b>{who}</b>{job.rep && job.company ? ` at ${job.company}` : ""} is your contact.</p>
        {job.rep_phone && (
          <div className="row" style={{ marginTop: 10 }}>
            <a className="button small" href={`tel:${job.rep_phone}`}>📞 Call {job.rep_phone}</a>
            <a className="button small ghost" href={`sms:${job.rep_phone}`}>💬 Text</a>
          </div>
        )}
      </div>

      {!job.cancelled && (
        sent ? <div className="notice ok">Sent. {who} will get back to you soon.</div> : kind ? (
          <form className="panel" style={{ display: "grid", gap: 10 }} onSubmit={send}>
            <label>{kind === "reschedule" ? "What day or time works better?" : "Your question"}
              <textarea rows={4} required minLength={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label>Best way to reach you (optional)
              <input value={replyTo} maxLength={160} placeholder="Phone or email" onChange={(e) => setReplyTo(e.target.value)} />
            </label>
            {error && <div className="notice error">{error}</div>}
            <div className="row"><button disabled={busy}>Send to {who}</button><button type="button" className="ghost" onClick={() => setKind(null)}>Cancel</button></div>
          </form>
        ) : (
          <div className="row">
            <button className="ghost" onClick={() => setKind("question")}>I have a question</button>
            {!job.installed_on && <button className="ghost" onClick={() => setKind("reschedule")}>I need to reschedule</button>}
          </div>
        )
      )}
    </div>
  );
}
