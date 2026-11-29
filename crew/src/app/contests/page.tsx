"use client";

import { useCallback, useEffect, useState } from "react";
import Onboard from "@/components/Onboard";
import { api, day, fmt, medal, METRIC_LABEL, today, type Contest, type Metric } from "@/lib/api";
import { useCrew } from "@/lib/useCrew";

const blank = () => ({ title: "", metric: "closes" as Metric, starts_on: today(), ends_on: today(6), prize: "" });

export default function Contests() {
  const { view, setView, error } = useCrew();
  const [contests, setContests] = useState<Contest[] | null>(null);
  const [form, setForm] = useState(blank());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const onTeam = !!view?.team;

  const load = useCallback(async () => {
    if (!onTeam) return;
    try {
      setContests((await api<{ contests: Contest[] }>("/v1/crew/contests", { query: { today: today() } })).contests);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [onTeam]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="page"><div className="notice error">{error}</div></div>;
  if (!view) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!view.team) return <Onboard onDone={setView} />;
  const manager = view.me.role === "manager";
  const me = view.me.user_id;

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <h1>Contests</h1>
      <p className="lede">Short races with a prize: most closes this week, most leads worked this month.</p>
      {err && <div className="notice error">{err}</div>}

      {manager && (
        <form className="panel form" style={{ marginBottom: 14 }} onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          try {
            await api("/v1/crew/contests", { method: "POST", body: form });
            setForm(blank());
            await load();
          } catch (e2) {
            setErr((e2 as Error).message);
          } finally {
            setBusy(false);
          }
        }}>
          <h2 className="wide" style={{ margin: 0 }}>Start a contest</h2>
          <label className="wide">Name<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Turkey Week Blitz" required maxLength={120} /></label>
          <label>Winner has the most
            <select value={form.metric} onChange={(e) => setForm({ ...form, metric: e.target.value as Metric })}>
              {(Object.keys(METRIC_LABEL) as Metric[]).map((m) => <option key={m} value={m}>{METRIC_LABEL[m].toLowerCase()}</option>)}
            </select>
          </label>
          <label>Starts<input type="date" value={form.starts_on} onChange={(e) => setForm({ ...form, starts_on: e.target.value })} required /></label>
          <label>Ends<input type="date" value={form.ends_on} min={form.starts_on} onChange={(e) => setForm({ ...form, ends_on: e.target.value })} required /></label>
          <label>Prize<input value={form.prize} onChange={(e) => setForm({ ...form, prize: e.target.value })} placeholder="e.g. $200 gift card" maxLength={200} /></label>
          {form.metric === "commission" && <p className="muted wide" style={{ margin: 0, fontSize: "0.85rem" }}>Reps see the standings and their own total, not each other&apos;s dollar amounts.</p>}
          <div className="wide"><button disabled={busy}>{busy ? "Starting…" : "Start contest"}</button></div>
        </form>
      )}

      {contests === null ? <p className="muted">Loading…</p> : !contests.length ? (
        <div className="panel empty muted">{manager ? "No contests yet. Start one above." : "No contests yet. Your manager starts them."}</div>
      ) : contests.map((c) => (
        <section key={c.id} className="panel" style={{ marginBottom: 12 }}>
          <div className="head" style={{ marginBottom: 4 }}>
            <div>
              <h2 style={{ margin: 0 }}>{c.title} {c.status && <span className={`pill ${c.status}`}>{c.status === "live" ? "Live" : c.status === "upcoming" ? "Upcoming" : "Ended"}</span>}</h2>
              <p className="muted" style={{ margin: "4px 0 0" }}>Most {METRIC_LABEL[c.metric].toLowerCase()} · {day(c.starts_on)} – {day(c.ends_on)}{c.prize && <> · 🎁 {c.prize}</>}</p>
            </div>
            {manager && <button className="small danger" onClick={async () => {
              if (!confirm(`Delete "${c.title}"?`)) return;
              try { await api(`/v1/crew/contests/${c.id}`, { method: "DELETE" }); await load(); } catch (e) { setErr((e as Error).message); }
            }}>Delete</button>}
          </div>
          {c.standings ? (
            <ol className="board">
              {c.standings.map((s) => (
                <li key={s.user_id} className={s.user_id === me ? "me" : ""}>
                  <span className="rank">{c.status === "upcoming" ? "–" : medal(s.rank)}</span>
                  <span className="who"><b>{s.name}{s.user_id === me && " (you)"}</b></span>
                  <span className="value">{fmt(c.metric, s.value)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="muted">Ended more than 30 days ago.</p>}
        </section>
      ))}
    </div>
  );
}
