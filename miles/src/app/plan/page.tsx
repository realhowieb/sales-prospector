"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { FREE_ENTRIES, PLAN_NAME, PRICES, usePlan } from "@/lib/plan";

const PRO = [
  "Unlimited trips and expenses in Miles, plus receipt reading from a photo",
  "Payday Pro and FirstKnock Pro included: unlimited sales, every lead, phone & email lookup",
  "One plan for every HS Finest sales app, on your HS Finest account",
];

export default function Plan() {
  const { pro, team, trialDays, loaded } = usePlan();
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);

  useEffect(() => {
    if (new URLSearchParams(location.search).has("upgraded")) {
      setMsg({ kind: "ok", text: `Payment received. ${PLAN_NAME} can take a minute to switch on; refresh this page if it still says Free.` });
      history.replaceState(null, "", "/plan/");
    }
  }, []);

  async function go(path: string, body: unknown) {
    setBusy(path);
    setMsg(null);
    try {
      const { url } = await api<{ url: string }>(path, { method: "POST", body });
      location.href = url;
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
      setBusy("");
    }
  }
  const back = typeof location !== "undefined" ? `${location.origin}/plan/` : "";

  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <h1>Your plan</h1>
      <p className="lede">Miles is free for up to {FREE_ENTRIES} trips and expenses a month. {PLAN_NAME} makes it unlimited, reads receipts for you, and includes Payday and FirstKnock Pro.</p>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      {!loaded ? <p className="muted">Loading…</p> : (
        <div className="grid2">
          <section className="panel">
            <h2>Free</h2>
            <p style={{ fontSize: "1.8rem", fontWeight: 700, margin: "0 0 8px" }}>$0</p>
            <ul className="list"><li>Up to {FREE_ENTRIES} trips and expenses a month</li><li>Your deduction for the year, CSV export</li></ul>
            {!pro && <p className="muted">Your plan</p>}
          </section>
          <section className="panel" style={{ borderColor: "var(--accent)" }}>
            <h2>{PLAN_NAME}</h2>
            <p style={{ fontSize: "1.8rem", fontWeight: 700, margin: "0 0 2px" }}>${PRICES.month}<small style={{ fontSize: "0.9rem", fontWeight: 400 }} className="muted">/month</small></p>
            <p className="muted" style={{ marginTop: 0 }}>or ${PRICES.year}/year, two months free</p>
            <ul className="list">{PRO.map((f) => <li key={f}>{f}</li>)}</ul>
            {team ? <p className="notice ok">Included with your Crew team&apos;s plan.</p>
              : pro ? (
                <button className="ghost" disabled={!!busy} onClick={() => go("/v1/billing/portal", { return_to: back })}>{busy ? "Opening…" : "Manage billing"}</button>
              ) : (
                <div className="row">
                  <button disabled={!!busy} onClick={() => go("/v1/billing/checkout", { interval: "month", return_to: back })}>
                    {busy ? "Opening checkout…" : trialDays ? `Start ${trialDays}-day free trial` : `Upgrade — $${PRICES.month}/mo`}
                  </button>
                  <button className="ghost" disabled={!!busy} onClick={() => go("/v1/billing/checkout", { interval: "year", return_to: back })}>${PRICES.year}/year</button>
                  {trialDays > 0 && (
                    <p className="muted" style={{ flexBasis: "100%", margin: "4px 0 0", fontSize: "0.85rem" }}>
                      Free for {trialDays} days, then ${PRICES.month}/month. Cancel before the trial ends and you won&apos;t be charged.
                    </p>
                  )}
                </div>
              )}
          </section>
        </div>
      )}
      <p className="muted" style={{ fontSize: "0.85rem" }}>Payments are handled by Stripe. Cancel anytime from Manage billing. Managing a team?
        <a href="https://crew.hsfinest.com/"> Crew</a>&apos;s team plan includes {PLAN_NAME} for every rep.</p>
    </div>
  );
}
