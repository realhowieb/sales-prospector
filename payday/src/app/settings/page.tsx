"use client";

import { useEffect, useState } from "react";
import { api, money, type PaydaySettings } from "@/lib/api";

export default function Settings() {
  const [s, setS] = useState<PaydaySettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    api<PaydaySettings>("/v1/payday/settings").then(setS).catch((e) => setMsg({ kind: "error", text: e.message }));
  }, []);

  if (!s) return <div className="page">{msg ? <div className="notice error">{msg.text}</div> : <p className="muted">Loading…</p>}</div>;

  return (
    <div className="page" style={{ maxWidth: 640 }}>
      <h1>Goal &amp; taxes</h1>
      <p className="lede">Set what you&apos;re aiming for each month, how much of every check to keep for taxes, and whether to get an email when a payment is late.</p>
      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg(null);
          try {
            setS(await api<PaydaySettings>("/v1/payday/settings", { method: "PUT", body: s }));
            setMsg({ kind: "ok", text: "Saved." });
          } catch (err) {
            setMsg({ kind: "error", text: (err as Error).message });
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>Monthly commission goal ($)
          <input type="number" min="0" step="50" inputMode="decimal" value={s.monthly_goal || ""} placeholder="e.g. 8000"
            onChange={(e) => setS({ ...s, monthly_goal: Math.max(0, Number(e.target.value || 0)) })} />
        </label>
        <label>Set aside for taxes (%)
          <input type="number" min="0" max="100" step="1" value={s.tax_rate}
            onChange={(e) => setS({ ...s, tax_rate: Math.min(100, Math.max(0, Number(e.target.value || 0))) })} />
        </label>
        <p className="muted wide" style={{ margin: 0 }}>
          Most door-to-door reps are paid as 1099 contractors, so no tax comes out of their checks. Setting aside
          25–30% is a common rule of thumb; your tax preparer can give you the right number. At {s.tax_rate}%, a{" "}
          {money(1000)} check means keeping {money(1000 * s.tax_rate / 100)}.
        </p>
        {s.late_alerts !== null && s.late_alerts !== undefined && (
          <label className="wide check">
            <input type="checkbox" checked={s.late_alerts} onChange={(e) => setS({ ...s, late_alerts: e.target.checked })} />
            <span>
              <b>Email me when a payment is late</b>
              <span className="muted"> · the morning after a payment&apos;s expected date passes without it marked as received, then a weekly reminder while it&apos;s still missing.</span>
            </span>
          </label>
        )}
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
        </div>
      </form>
    </div>
  );
}
