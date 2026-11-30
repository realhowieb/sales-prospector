"use client";

import { useEffect, useState } from "react";
import { api, money } from "@/lib/api";

export default function Rate() {
  const [rate, setRate] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    api<{ rate_per_mile: number }>("/v1/miles-settings").then((r) => setRate(r.rate_per_mile)).catch((e) => setMsg({ kind: "error", text: e.message }));
  }, []);

  return (
    <div className="page" style={{ maxWidth: 640 }}>
      <h1>Per-mile rate</h1>
      <p className="lede">Miles multiplies your business miles by this rate to estimate your mileage deduction.</p>
      {rate === null ? (msg ? <div className="notice error">{msg.text}</div> : <p className="muted">Loading…</p>) : (
        <form className="panel form" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg(null);
          try {
            const r = await api<{ rate_per_mile: number }>("/v1/miles-settings", { method: "PUT", body: { rate_per_mile: rate } });
            setRate(r.rate_per_mile);
            setMsg({ kind: "ok", text: "Saved. Your totals use the new rate." });
          } catch (err) {
            setMsg({ kind: "error", text: (err as Error).message });
          } finally {
            setBusy(false);
          }
        }}>
          <label>Rate per business mile ($)
            <input type="number" min="0.01" max="5" step="0.005" inputMode="decimal" value={rate} onChange={(e) => setRate(Number(e.target.value))} />
          </label>
          <p className="muted wide" style={{ margin: 0 }}>
            Use the IRS standard mileage rate for business for the year you&apos;re logging (it changes most years; search
            &quot;IRS standard mileage rate&quot;), or the rate your tax preparer gives you. At ${rate.toFixed(3)}, 100 business miles
            are worth {money(rate * 100)}.
          </p>
          <div className="row wide">
            <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
          </div>
        </form>
      )}
    </div>
  );
}
