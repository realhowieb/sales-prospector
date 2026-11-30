"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "Every sale in one place", p: "Log a close in seconds: customer, what you sold, your commission, when it should pay." },
  { h: "Know what you're owed", p: "See every payout still coming and which ones are late, so nothing slips through." },
  { h: "Hit your number", p: "Set a monthly goal and Payday tells you how many more closes get you there." },
  { h: "No surprise tax bill", p: "Paid as a 1099? Payday shows how much of each check to put aside." },
  { h: "Clawbacks counted", p: "Cancellations and chargebacks come off your totals, so your numbers stay real." },
  { h: "Works with FirstKnock", p: "Mark a lead Won in FirstKnock and it's waiting in Payday to log." },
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
        <span className="brand"><HsfMark /> <span>Payday <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Payday" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For door-to-door sales reps</p>
        <h1>Know exactly what you&apos;ve earned, and what you&apos;re still owed.</h1>
        <p className="lp-sub">Payday tracks every commission from close to check, keeps you on pace for your goal, and tells you what to save for taxes.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Payday" : "Start free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Payday, FirstKnock, Stock Scanner and TollGuard.</footer>
    </div>
  );
}
