"use client";

import { useCallback, useEffect, useState } from "react";
import { ExpenseForm } from "@/components/Forms";
import { api, CATEGORIES, day, downloadCsv, money, today, type Expense, type ExpenseInput } from "@/lib/api";
import { usePlan } from "@/lib/plan";

export default function Expenses() {
  const { pro } = usePlan();
  const [year, setYear] = useState(Number(today().slice(0, 4)));
  const [rows, setRows] = useState<Expense[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setRows((await api<{ expenses: Expense[] }>("/v1/miles/expenses", { query: { year: String(year) } })).expenses);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [year]);
  useEffect(() => { load(); }, [load]);

  const save = async (id: number, x: ExpenseInput) => {
    await api(`/v1/miles/expenses/${id}`, { method: "PUT", body: x });
    setEditing(null);
    await load();
  };
  const remove = async (x: Expense) => {
    if (!confirm(`Delete ${money(x.amount)}${x.vendor ? ` at ${x.vendor}` : ""}?`)) return;
    await api(`/v1/miles/expenses/${x.id}`, { method: "DELETE" }).catch((e) => setError((e as Error).message));
    await load();
  };
  const total = (rows ?? []).reduce((n, x) => n + Number(x.amount), 0);

  return (
    <div className="page">
      <h1>Expenses</h1>
      <p className="lede">Gas, tolls, meals, supplies and the rest. Keep the receipts too; this is your list of them.</p>
      {error && <div className="notice error">{error}</div>}
      <div className="table-wrap">
        <div className="table-tools">
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {[0, 1, 2].map((n) => Number(today().slice(0, 4)) - n).map((y) => <option key={y}>{y}</option>)}
          </select>
          <span className="spacer" />
          <span className="muted">{rows?.length ?? 0} expenses · {money(total)}</span>
          <button className="ghost small" disabled={!rows?.length} onClick={() => downloadCsv(`miles-expenses-${year}.csv`,
            ["date", "amount", "category", "vendor", "note"],
            (rows ?? []).map((x) => [x.spent_on, Number(x.amount).toFixed(2), CATEGORIES[x.category] ?? x.category, x.vendor, x.note]))}>
            Download CSV
          </button>
        </div>
        {rows === null ? <p className="muted empty">Loading…</p> : !rows.length ? <p className="muted empty">No expenses in {year} yet.</p> : (
          <div className="scroll">
            <table>
              <thead><tr><th>Date</th><th className="num">Amount</th><th>Category</th><th className="hide-sm">Vendor</th><th /></tr></thead>
              <tbody>
                {rows.map((x) => editing === x.id ? (
                  <tr key={x.id}><td colSpan={5}><ExpenseForm pro={pro} initial={x} submitLabel="Save changes" onSave={(b) => save(x.id, b)} onCancel={() => setEditing(null)} /></td></tr>
                ) : (
                  <tr key={x.id}>
                    <td className="nowrap">{day(x.spent_on)}</td>
                    <td className="num"><b>{money(Number(x.amount))}</b></td>
                    <td>{CATEGORIES[x.category] ?? x.category}{x.note && <div className="muted" style={{ fontSize: "0.8rem" }}>{x.note}</div>}</td>
                    <td className="hide-sm">{x.vendor}</td>
                    <td className="actions-cell"><div className="actions">
                      <button className="small ghost" onClick={() => setEditing(x.id)}>Edit</button>
                      <button className="small ghost" onClick={() => remove(x)} aria-label="Delete">✕</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
