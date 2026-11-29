"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Onboard from "@/components/Onboard";
import { api, day, fmt, FIRSTKNOCK_URL, medal, METRIC_LABEL, PAYDAY_URL, PERIOD_LABEL, today, type Board, type Contest, type Metric, type Period } from "@/lib/api";
import { useCrew } from "@/lib/useCrew";

export default function Leaderboard() {
  const { view, setView, error } = useCrew();
  const [period, setPeriod] = useState<Period>("week");
  const [metric, setMetric] = useState<Metric>("closes");
  const [board, setBoard] = useState<Board | null>(null);
  const [contests, setContests] = useState<Contest[]>([]);
  const [err, setErr] = useState("");
  const onTeam = !!view?.team;

  const load = useCallback(async () => {
    if (!onTeam) return;
    try {
      setErr("");
      setBoard(await api<Board>("/v1/crew/leaderboard", { query: { period, metric, today: today() } }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [onTeam, period, metric]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (onTeam) api<{ contests: Contest[] }>("/v1/crew/contests", { query: { today: today() } }).then((r) => setContests(r.contests.filter((c) => c.status === "live"))).catch(() => {});
  }, [onTeam]);

  if (error) return <div className="page"><div className="notice error">{error}</div></div>;
  if (!view) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!view.team) return <Onboard onDone={setView} />;

  const manager = view.me.role === "manager";
  const metrics = (Object.keys(METRIC_LABEL) as Metric[]).filter((m) => manager || m !== "commission");
  const solo = view.members.length < 2;

  return (
    <div className="page">
      <div className="head">
        <div>
          <h1>{view.team.name}</h1>
          <p className="lede" style={{ marginBottom: 0 }}>
            {board ? `${day(board.start)}${board.start !== board.end ? ` – ${day(board.end)}` : ""}` : " "} · {view.members.length} on the team
          </p>
        </div>
        <div className="actions">
          <div className="seg" role="group" aria-label="Period">
            {(Object.keys(PERIOD_LABEL) as Period[]).map((p) => (
              <button key={p} className={period === p ? "on" : ""} onClick={() => setPeriod(p)}>{PERIOD_LABEL[p]}</button>
            ))}
          </div>
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)} aria-label="Rank by">
            {metrics.map((m) => <option key={m} value={m}>Rank by {METRIC_LABEL[m].toLowerCase()}</option>)}
          </select>
        </div>
      </div>

      {err && <div className="notice error">{err}</div>}
      {solo && manager && (
        <div className="notice info">It&apos;s just you so far. <Link href="/team/">Invite your reps</Link> with your team&apos;s join code.</div>
      )}

      {board && (
        <>
          <div className="stats">
            {(["doors", "closes", "leads_worked", ...(manager ? ["commission"] : ["leads_added"])] as Metric[]).map((m) => (
              <div key={m} className={`stat${m === metric ? " good" : ""}`}><b>{fmt(m, board.totals[m] ?? 0)}</b><span>Team {METRIC_LABEL[m].toLowerCase()}</span></div>
            ))}
          </div>

          <div className="grid2">
            <section className="panel">
              <h2>Ranked by {METRIC_LABEL[board.metric].toLowerCase()}</h2>
              <ol className="board">
                {board.rows.map((r) => (
                  <li key={r.user_id} className={r.user_id === view.me.user_id ? "me" : ""}>
                    <span className="rank" aria-label={`Rank ${r.rank}`}>{medal(r.rank)}</span>
                    <span className="who">
                      <b>{r.name}{r.user_id === view.me.user_id && " (you)"}</b>
                      <span className="sub">
                        {board.metric !== "doors" && <span>{r.doors ?? 0} doors</span>}
                        {board.metric !== "closes" && <span>{r.closes} closes</span>}
                        {board.metric !== "leads_worked" && <span>{r.leads_worked} worked</span>}
                        {board.metric !== "leads_added" && <span>{r.leads_added} added</span>}
                        {manager && board.metric !== "commission" && r.commission != null && <span>{fmt("commission", r.commission)}</span>}
                        {r.territory && <span>📍 {r.territory}</span>}
                      </span>
                    </span>
                    <span className="value">{fmt(board.metric, r[board.metric] ?? 0)}</span>
                  </li>
                ))}
              </ol>
            </section>

            <section className="panel">
              <h2>Contests</h2>
              {contests.length ? (
                <ul className="list">
                  {contests.map((c) => {
                    const leader = c.standings?.[0];
                    return (
                      <li key={c.id}>
                        <span>
                          <b>{c.title}</b>{c.prize && <> · 🎁 {c.prize}</>}
                          <div className="muted" style={{ fontSize: "0.85rem" }}>
                            {METRIC_LABEL[c.metric]} · ends {day(c.ends_on)}{leader && leader.rank === 1 && <> · leading: <b>{leader.name}</b></>}
                          </div>
                        </span>
                        <Link href="/contests/" className="button small ghost">Standings</Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">No contest running.{manager && <> <Link href="/contests/">Start one</Link> to give the team something to chase.</>}</p>
              )}
              <p className="muted" style={{ marginBottom: 0, fontSize: "0.85rem" }}>
                Numbers come from <a href={`${FIRSTKNOCK_URL}/pipeline/`}>FirstKnock</a> (doors knocked, leads added, worked and won)
                and <a href={`${PAYDAY_URL}/`}>Payday</a> (sales and commission). Log your work there and it shows up here.
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
