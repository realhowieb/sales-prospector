"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { localDate } from "@/lib/field";

type Totals = { doors: number; answered: number; wins: number; answer_rate: number | null; close_rate: number | null };
type Stats = {
  today: Totals; week: Totals; period: Totals; days: number;
  by_day: { date: string; doors: number; answered: number; wins: number }[];
  outcomes: Record<string, number>;
};

const pct = (v: number | null) => (v == null ? "—" : `${v}%`);
const weekday = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "narrow" });
};
const dayLabel = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

/** The rep's own numbers: doors knocked, how many answered, wins, from the visits they log. */
export default function MyStats() {
  const [days, setDays] = useState(28);
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setS(null);
    api<Stats>("/v1/stats", { query: { days, today: localDate() } }).then(setS).catch((e) => setError((e as Error).message));
  }, [days]);

  const max = Math.max(1, ...(s?.by_day.map((d) => d.doors) ?? [1]));
  const outcomeTotal = s ? Object.values(s.outcomes).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="page" style={{ maxWidth: 1000 }}>
      <div className="row" style={{ alignItems: "baseline" }}>
        <h1 style={{ flex: 1 }}>My stats</h1>
        <div className="tabs" style={{ margin: 0 }}>
          {[7, 28, 90].map((d) => <button key={d} className={days === d ? "on" : ""} onClick={() => setDays(d)}>{d} days</button>)}
        </div>
      </div>
      <p className="lede">Every door you log, from <Link href="/pipeline/">My Pipeline</Link> or a <Link href="/routes/">saved route</Link>, counts here.</p>
      {error && <div className="notice error">{error}</div>}
      {!s ? (!error && <p className="muted">Loading…</p>) : (
        <>
          <div className="stats">
            <div className="stat hot"><b>{s.today.doors}</b><span>Doors today</span></div>
            <div className="stat"><b>{s.week.doors}</b><span>Doors this week</span></div>
            <div className="stat"><b>{s.period.doors}</b><span>Doors, last {s.days} days</span></div>
            <div className="stat"><b>{pct(s.period.answer_rate)}</b><span>Answered the door</span></div>
            <div className="stat"><b>{s.period.wins}</b><span>Wins, last {s.days} days</span></div>
            <div className="stat"><b>{pct(s.period.close_rate)}</b><span>Close rate (wins ÷ answered)</span></div>
          </div>

          {s.period.doors === 0 ? (
            <div className="notice info">
              No doors logged yet in the last {s.days} days. Tap <b>Not home</b>, <b>Talked to owner</b>, <b>Come back</b> or <b>Not interested</b>
              on a lead in My Pipeline or a saved route, and it shows up here.
            </div>
          ) : (
            <>
              <section className="panel" style={{ marginBottom: 14 }}>
                <h2>Doors per day</h2>
                <div className="knock-chart" role="img" aria-label={`Doors knocked per day over the last ${s.days} days`}>
                  {s.by_day.map((d) => (
                    <div key={d.date} title={`${dayLabel(d.date)}: ${d.doors} doors, ${d.answered} answered, ${d.wins} wins`}>
                      <i style={{ height: `${(d.doors / max) * 100}%` }}><em style={{ height: d.doors ? `${(d.answered / d.doors) * 100}%` : 0 }} /></i>
                      {s.days <= 28 && <span>{weekday(d.date)}</span>}
                    </div>
                  ))}
                </div>
                <p className="muted" style={{ margin: "8px 0 0", fontSize: "0.85rem" }}>
                  <span className="key doors" /> Doors knocked <span className="key answered" /> Someone answered
                </p>
              </section>
              <section className="panel">
                <h2>What happened at the door</h2>
                <ul className="outcomes">
                  {Object.entries(s.outcomes).map(([o, n]) => (
                    <li key={o}>
                      <span>{o}</span>
                      <span className="bar"><span style={{ width: `${outcomeTotal ? (n / outcomeTotal) * 100 : 0}%` }} /></span>
                      <b>{n}</b>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
