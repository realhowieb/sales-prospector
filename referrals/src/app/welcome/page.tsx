"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "A link for every happy customer", p: "Make it after the sale and send it by text or email in one tap." },
  { h: "Your own page", p: "Friends see who recommended you and leave their details. Your email and phone stay private." },
  { h: "Straight into your pipeline", p: "Every friend lands in FirstKnock as a new lead, due for a call today." },
  { h: "Rewards you won't forget", p: "Promise a reward and Referrals tells you when it's owed: the moment the friend is Won." },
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
        <span className="brand"><HsfMark /> <span>Referrals <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Referrals" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For sales reps</p>
        <h1>Your next customer already knows your last one.</h1>
        <p className="lp-sub">Referrals turns happy customers into warm leads: a link they share, a page their friends fill in, and every one in your pipeline.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Referrals" : "Start free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Referrals, FirstKnock, Payday, Crew and Miles.</footer>
    </div>
  );
}
