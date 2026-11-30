"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "\"Not now\" becomes a time", p: "Text your link before you walk away. They pick a slot that suits them." },
  { h: "Your hours, your rules", p: "Pick the days and times, how long each visit is, the gap between them and the notice you need." },
  { h: "Reminders built in", p: "A confirmation for both of you and a reminder email the day before, with a one-tap cancel." },
  { h: "On your route", p: "Every booking lands in your FirstKnock pipeline for that day, so it's on your knock route." },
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
        <span className="brand"><HsfMark /> <span>Booked <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Booked" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For reps who hear &quot;come back later&quot;</p>
        <h1>Turn &quot;not a good time&quot; into a booked visit.</h1>
        <p className="lp-sub">A booking link with your hours. They pick a time, get a reminder, and it lands on your day.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Booked" : "Start free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Booked, FirstKnock, Payday, Crew, Miles and Referrals.</footer>
    </div>
  );
}
