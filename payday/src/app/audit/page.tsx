"use client";

import { useCallback, useEffect, useState } from "react";
import { api, day, moneyExact, shiftDays, STATUS_LABEL, today, type Audit, type Payment } from "@/lib/api";

type Preset = "14" | "30" | "last_month" | "this_month" | "custom";

function range(preset: Preset): [string, string] {
  const t = today();
  if (preset === "14") return [shiftDays(t, -13), t];
  if (preset === "30") return [shiftDays(t, -29), t];
  const [y, m] = t.split("-").map(Number);
  if (preset === "this_month") return [`${t.slice(0, 7)}-01`, t];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(py, pm, 0).getDate();
  const mm = String(pm).padStart(2, "0");
  return [`${py}-${mm}-01`, `${py}-${mm}-${String(last).padStart(2, "0")}`];
}

const esc = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function csv(a: Audit): string {
  const head = ["expected_on", "deal_ref", "customer", "sold_on", "payment", "amount", "status", "paid_on"];
  const rows = a.rows.map((p) => [p.expected_on, p.deal_ref, p.customer, p.sold_on, p.label, p.amount.toFixed(2), STATUS_LABEL[p.status], p.paid_on]);
  const foot = [[], ["", "", "", "", "Expected", a.expected.toFixed(2)], ["", "", "", "", "Received", a.received.toFixed(2)], ["", "", "", "", "Missing", a.missing.toFixed(2)]];
  return [head, ...rows, ...foot].map((r) => r.map(esc).join(",")).join("\n");
}

export default function AuditPage() {
  const [preset, setPreset] = useState<Preset>("14");
  const [[start, end], setRange] = useState<[string, string]>(() => range("14"));
  const [audit, setAudit] = useState<Audit | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setAudit(await api<Audit>("/v1/payday/audit", { query: { start, end } }));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [start, end]);
  useEffect(() => { load(); }, [load]);

  const pick = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") setRange(range(p));
  };

  const gotIt = async (p: Payment) => {
    try {
      if (p.payout_id) await api(`/v1/payday/payouts/${p.payout_id}`, { method: "PUT", body: { status: "paid", paid_on: today() } });
      else {
        const sale = (await api<{ sales: (Record<string, unknown> & { id: number })[] }>("/v1/payday/sales")).sales.find((s) => s.id === p.sale_id);
        if (sale) await api(`/v1/payday/sales/${p.sale_id}`, { method: "PUT", body: { ...sale, status: "paid", paid_on: today() } });
      }
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const download = () => {
    if (!audit) return;
    const url = URL.createObjectURL(new Blob([csv(audit)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `paycheck-audit-${start}-to-${end}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const missing = audit?.rows.filter((p) => p.status === "pending") ?? [];

  return (
    <div className="page audit" style={{ maxWidth: 960 }}>
      <h1>Paycheck audit</h1>
      <p className="lede no-print">Every payment that should have landed in a pay period, next to what did. Download it or save it as a PDF to show your manager.</p>

      <div className="row no-print audit-tools">
        <select value={preset} onChange={(e) => pick(e.target.value as Preset)} aria-label="Pay period">
          <option value="14">Last 14 days</option>
          <option value="30">Last 30 days</option>
          <option value="this_month">This month</option>
          <option value="last_month">Last month</option>
          <option value="custom">Pick dates</option>
        </select>
        {preset === "custom" && (
          <>
            <label className="inline">from <input type="date" value={start} max={end} onChange={(e) => e.target.value && setRange([e.target.value, end])} /></label>
            <label className="inline">to <input type="date" value={end} min={start} onChange={(e) => e.target.value && setRange([start, e.target.value])} /></label>
          </>
        )}
        <span className="spacer" />
        <button className="ghost small" disabled={!audit?.rows.length} onClick={download}>Download CSV</button>
        <button className="small" disabled={!audit} onClick={() => window.print()}>Save as PDF</button>
      </div>

      {error && <div className="notice error">{error}</div>}

      {audit && (
        <>
          <p className="print-only audit-period">Commission payments due {day(audit.start)} – {day(audit.end)}, {audit.start.slice(0, 4)}</p>
          <div className="stats audit-totals">
            <div className="stat"><b>{moneyExact(audit.expected)}</b><span>Should have been paid</span></div>
            <div className="stat"><b>{moneyExact(audit.received)}</b><span>Marked as received</span></div>
            <div className={`stat${audit.missing > 0 ? " warn" : ""}`}><b>{moneyExact(audit.missing)}</b>
              <span>Missing</span><small>{audit.missing_count ? `${audit.missing_count} payment${audit.missing_count === 1 ? "" : "s"}` : "nothing missing"}</small></div>
          </div>

          {audit.rows.length ? (
            <div className="table-wrap">
              <div className="scroll">
                <table>
                  <thead>
                    <tr><th>Due</th><th>Deal #</th><th>Customer</th><th className="hide-sm">Payment</th><th className="num">Amount</th><th>Status</th><th className="no-print" /></tr>
                  </thead>
                  <tbody>
                    {audit.rows.map((p) => (
                      <tr key={`${p.sale_id}-${p.payout_id ?? "s"}`} className={p.status === "pending" ? "missing" : p.status === "clawed_back" ? "struck" : ""}>
                        <td className="nowrap">{p.expected_on ? day(p.expected_on) : ""}</td>
                        <td>{p.deal_ref || <span className="muted">—</span>}</td>
                        <td className="name">{p.customer}<div className="muted show-sm" style={{ fontWeight: 400 }}>{p.label}</div>
                          <div className="muted" style={{ fontSize: "0.78rem", fontWeight: 400 }}>sold {day(p.sold_on)}</div></td>
                        <td className="hide-sm">{p.label}</td>
                        <td className="num"><b>{moneyExact(p.amount)}</b></td>
                        <td className="nowrap">
                          <span className={`status-tag ${p.status === "pending" ? "overdue" : p.status}`}>{p.status === "pending" ? "Missing" : STATUS_LABEL[p.status]}</span>
                          {p.status === "paid" && p.paid_on && <div className="muted" style={{ fontSize: "0.78rem" }}>on {day(p.paid_on)}</div>}
                        </td>
                        <td className="no-print actions-cell">{p.status === "pending" && <button className="small ghost" onClick={() => gotIt(p)}>Got it</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : <p className="muted">No payments were due in this period.</p>}

          {missing.length > 0 && (
            <div className="panel audit-ask">
              <h2>What to ask about</h2>
              <p style={{ marginTop: 0 }}>
                {missing.length === 1 ? "This payment was" : `These ${missing.length} payments were`} due by {day(audit.end)} and {missing.length === 1 ? "hasn't" : "haven't"} shown up ({moneyExact(audit.missing)}{missing.length === 1 ? "" : " in all"}):
              </p>
              <ul>
                {missing.map((p) => (
                  <li key={`${p.sale_id}-${p.payout_id ?? "s"}`}>
                    {p.deal_ref ? `#${p.deal_ref} ` : ""}{p.customer} ({p.label}, sold {day(p.sold_on)}): {moneyExact(p.amount)}, due {p.expected_on ? day(p.expected_on) : "—"}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="muted print-only" style={{ fontSize: "0.8rem" }}>Made with Payday by HS Finest on {day(today())}.</p>
        </>
      )}
    </div>
  );
}
