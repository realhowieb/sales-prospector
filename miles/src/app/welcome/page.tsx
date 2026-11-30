"use client";

import { useSession } from "@/components/AuthGate";
import HsfMark from "@/components/HsfMark";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

const FEATURES = [
  { h: "Every business mile", p: "Log a day's driving in seconds, with the purpose the IRS asks for." },
  { h: "Straight from your routes", p: "Checked off stops on a FirstKnock knock route? Miles turns that day into a trip to confirm." },
  { h: "Expenses from a photo", p: "Snap a gas or meal receipt and the amount, store and date fill in." },
  { h: "Your deduction, live", p: "See what this year's miles and expenses take off your taxes, month by month." },
  { h: "Ready for tax time", p: "Download your trips and expenses as a spreadsheet for your tax preparer." },
  { h: "Works with Payday", p: "One HS Finest account: your commissions in Payday, your write-offs in Miles." },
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
        <span className="brand"><HsfMark /> <span>Miles <small>by HS Finest</small></span></span>
        <button className="ghost" onClick={() => go(false)}>{session ? "Open Miles" : "Sign in"}</button>
      </header>
      <section className="lp-hero">
        <p className="lp-kicker">For reps who drive for work</p>
        <h1>Every business mile is money back at tax time.</h1>
        <p className="lp-sub">Miles logs your driving and expenses, fills them in from your routes and receipts, and shows what they save you.</p>
        <button className="lp-cta" onClick={() => go(true)}>{session ? "Open Miles" : "Start free"}</button>
      </section>
      <section className="lp-grid">
        {FEATURES.map((f) => <div key={f.h} className="panel"><h3>{f.h}</h3><p>{f.p}</p></div>)}
      </section>
      <footer className="lp-foot muted">One HS Finest account signs you in to Miles, Payday, FirstKnock, Crew and Stock Scanner. Not tax advice: check the details with your tax preparer.</footer>
    </div>
  );
}
