"use client";

import { useEffect, useState } from "react";
import { api, SALES_PRO, TEAM_PLAN, type TeamView } from "@/lib/api";

/** The team's plan: free up to N reps, or HS Finest Sales Team ($ per rep seat, Sales Pro for everyone). */
export default function PlanPanel({ view, onRefresh }: { view: TeamView; onRefresh: () => void }) {
  const plan = view.plan;
  const manager = view.me.role === "manager";
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);

  useEffect(() => {
    if (!new URLSearchParams(location.search).has("upgraded")) return;
    history.replaceState(null, "", location.pathname);
    setMsg({ kind: "info", text: "Payment received. Switching the team to the paid plan…" });
    let tries = 0;
    const t = setInterval(() => {
      onRefresh();
      if (++tries >= 6) clearInterval(t);
    }, 2500);
    return () => clearInterval(t);
  }, [onRefresh]);
  useEffect(() => {
    if (plan?.paid && msg?.kind === "info") setMsg({ kind: "ok", text: `You're on ${TEAM_PLAN}. Every rep now has ${SALES_PRO}.` });
  }, [plan?.paid, msg?.kind]);

  if (!plan) return null;
  const go = async (path: string, body: unknown) => {
    setBusy(path);
    setMsg(null);
    try {
      const { url } = await api<{ url: string }>(path, { method: "POST", body });
      location.href = url;
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
      setBusy("");
    }
  };
  const back = typeof location !== "undefined" ? `${location.origin}/team/` : "";
  const seats = Math.max(plan.reps, 1);

  if (!manager) {
    return (
      <section className="panel" style={{ marginBottom: 14 }}>
        <h2>Your team&apos;s plan</h2>
        {plan.paid
          ? <p style={{ margin: 0 }}>Your team is on <b>{TEAM_PLAN}</b>, so you have <b>{SALES_PRO}</b> (FirstKnock Pro and Payday Pro) at no cost to you.</p>
          : <p className="muted" style={{ margin: 0 }}>Free plan (up to {plan.free_reps} reps). When your manager starts {TEAM_PLAN}, every rep gets {SALES_PRO} included.</p>}
      </section>
    );
  }

  return (
    <section className="panel" style={{ marginBottom: 14 }}>
      <h2>Plan</h2>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      {plan.paid ? (
        <>
          <p style={{ marginTop: 0 }}>
            <b>{TEAM_PLAN}</b> · {plan.seats ?? seats} rep seat{(plan.seats ?? seats) === 1 ? "" : "s"} at ${plan.seat_price}/month each
            {plan.status && plan.status !== "active" && <> · <span className="pill">{plan.status.replace("_", " ")}</span></>}
            {plan.renews_at && <> · renews {new Date(plan.renews_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</>}
          </p>
          <p className="muted">Every rep has {SALES_PRO}. Seats follow your team: adding or removing a rep adjusts the bill, prorated.</p>
          <button className="small ghost" disabled={!!busy} onClick={() => go("/v1/crew/billing/portal", { return_to: back })}>
            {busy ? "Opening…" : "Manage billing"}
          </button>
        </>
      ) : (
        <>
          <p style={{ marginTop: 0 }}>
            <b>Free</b> · {plan.reps} of {plan.free_reps} reps
            {plan.reps >= plan.free_reps && <span className="muted"> · full: new reps can&apos;t join until you upgrade</span>}
          </p>
          <p className="muted">
            {TEAM_PLAN}: <b>${plan.seat_price} per rep a month</b>, no limit on reps, and every rep gets {SALES_PRO}{" "}
            (FirstKnock Pro + Payday Pro, ${29}/month on their own). Your manager seat is free.
          </p>
          <div className="actions">
            <button disabled={!!busy} onClick={() => go("/v1/crew/billing/checkout", { interval: "month", return_to: back })}>
              {busy ? "Opening checkout…" : `Start team plan — ${seats} seat${seats === 1 ? "" : "s"}, $${seats * plan.seat_price}/mo`}
            </button>
            <button className="ghost" disabled={!!busy} onClick={() => go("/v1/crew/billing/checkout", { interval: "year", return_to: back })}>
              Pay yearly (2 months free)
            </button>
          </div>
        </>
      )}
    </section>
  );
}
