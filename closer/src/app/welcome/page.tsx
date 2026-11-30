"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "Quote in two minutes", p: "Lines, discount, tax and the deposit, with your company and terms filled in. It looks right on a phone and on paper." },
  { h: "Signed on your phone", p: "Hand it across the table, or text the link. They sign with a finger and get their copy by email." },
  { h: "Nothing to retype", p: "A signed quote marks the lead Won in FirstKnock and logs the sale and your commission in Payday." },
  { h: "A record that holds", p: "Each signature keeps the time and a fingerprint of exactly what was signed, so nobody can change it later." },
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
        <span className="brand"><HsfMark /> <span>Closer <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Closer" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For reps who close at the kitchen table</p>
        <h1>Get the yes in writing before you leave.</h1>
        <p className="lp-sub">Write the quote, get it signed on your phone, and record the deposit. Then it&apos;s Won and your commission is logged.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Closer" : "Start free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Closer, FirstKnock, Payday, Crew, Miles, Referrals and Booked.</footer>
    </div>
  );
}
