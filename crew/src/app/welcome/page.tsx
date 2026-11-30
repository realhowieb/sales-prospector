"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "A live leaderboard", p: "Closes, leads worked and leads added for every rep, today, this week or this month." },
  { h: "Built from real work", p: "Numbers come straight from FirstKnock and Payday, so nobody types in their stats twice." },
  { h: "Contests that run themselves", p: "Pick a goal, dates and a prize. Standings update as reps log their work." },
  { h: "Territories", p: "Assign each rep an area so two people don't knock the same street." },
  { h: "Pay stays private", p: "Managers see commission totals. Reps see ranks and closes, not each other's pay." },
  { h: "Invite with one link", p: "Send your crew a join link. They sign in with their HS Finest account and they're on the board." },
];

export default function Welcome() {
  const session = useSession();
  const go = (signup: boolean) => {
    if (session) return location.assign("/");
    if (ssoEnabled) location.assign(accountsLoginUrl(`${location.origin}/`, signup ? { signup: "1" } : {}));
  };
  return (
    <div className="landing">
      <header className="lp-top">
        <span className="brand"><HsfMark /> <span>Crew <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Crew" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For door-to-door sales managers</p>
        <h1>See who&apos;s knocking, who&apos;s closing, and who needs a hand.</h1>
        <p className="lp-sub">Crew puts your whole team on one leaderboard, runs contests for you, and keeps territories straight, using the work your reps already log in FirstKnock and Payday.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Crew" : "Start your team free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Crew, FirstKnock, Payday, Stock Scanner and TollGuard.</footer>
    </div>
  );
}
