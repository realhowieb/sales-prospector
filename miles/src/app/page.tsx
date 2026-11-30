"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ExpenseForm, TripForm } from "@/components/Forms";
import { api, day, money, money0, today, type ExpenseInput, type Suggestion, type Summary, type TripInput } from "@/lib/api";
import { FREE_ENTRIES, usePlan } from "@/lib/plan";

export default function ThisYear() {
  const { pro } = usePlan();
  const [s, setS] = useState<Summary | null>(null);
  const [suggest, setSuggest] = useState<Suggestion[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const [sum, sg] = await Promise.all([
        api<Summary>("/v1/miles-summary", { query: { today: today() } }),
        api<{ suggestions: Suggestion[] }>("/v1/miles-route-suggestions").catch(() => ({ suggestions: [] })),
      ]);
      setS(sum);
      setSuggest(sg.suggestions);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const addTrip = async (t: TripInput) => {
    await api("/v1/miles/trips", { method: "POST", body: t });
    setNote(`Logged ${t.miles} miles.`);
    await load();
  };
  const addExpense = async (x: ExpenseInput) => {
    await api("/v1/miles/expenses", { method: "POST", body: x });
    setNote(`Added ${money(x.amount)}${x.vendor ? ` at ${x.vendor}` : ""}.`);
    await load();
  };
  const confirm = async (g: Suggestion) => {
    setBusy(g.source_ref);
    try {
      await api("/v1/miles/trips", { method: "POST", body: { trip_date: g.trip_date, miles: g.miles, purpose: g.purpose, from_label: g.from_label,
        to_label: g.to_label, source: "route", source_ref: g.source_ref } });
      setNote(`Logged ${g.miles} miles from your ${day(g.trip_date)} route.`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const maxMonth = Math.max(1, ...(s?.months.map((m) => m.miles) ?? [1]));
  const free = /Free accounts can log/.test(error);
  return (
    <div className="page">
      <h1>{s ? `Your ${s.year} so far` : "Your year so far"}</h1>
      <p className="lede">Business miles and expenses, and what they take off your taxes. Log as you go; it&apos;s all ready at tax time.</p>
      {note && <div className="notice ok">{note}</div>}
      {error && <div className="notice error">{error}{free && <> <Link href="/plan/">See plans</Link></>}</div>}

      {s && (
        <>
          <div className="stats">
            <div className="stat good"><b>{money0(s.total_deduction)}</b><span>Total write-off</span><small>miles, expenses &amp; tolls</small></div>
            <div className="stat"><b>{s.miles.toLocaleString()}</b><span>Business miles</span><small>{s.this_week_miles} this week</small></div>
            <div className="stat"><b>{money0(s.mileage_deduction)}</b><span>Mileage deduction</span><small>at ${s.rate.toFixed(2)}/mile · <Link href="/settings/">change</Link></small></div>
            <div className="stat"><b>{money0(s.expenses)}</b><span>Expenses</span><small>{s.by_category.slice(0, 2).map((c) => c.label).join(", ") || "none yet"}</small></div>
          </div>

          {suggest.length > 0 && (
            <section className="panel suggest">
              <h2>From your knock routes</h2>
              <p className="muted" style={{ marginTop: 0 }}>Days you checked off stops on a saved FirstKnock route. The miles are an estimate (the straight line between stops plus a bit for roads); fix them if your odometer says otherwise.</p>
              <ul className="list">
                {suggest.slice(0, 6).map((g) => (
                  <li key={g.source_ref}>
                    <span><b>{day(g.trip_date)}</b> · {g.purpose}<div className="muted" style={{ fontSize: "0.85rem" }}>{g.from_label} → {g.to_label}</div></span>
                    <span className="actions"><b>~{g.miles} mi</b>
                      <button className="small" disabled={busy === g.source_ref} onClick={() => confirm(g)}>{busy === g.source_ref ? "Saving…" : "Log it"}</button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="grid2">
            <section className="panel">
              <h2>Log a trip</h2>
              <TripForm onSave={addTrip} />
            </section>
            <section className="panel" id="expense">
              <h2>Add an expense</h2>
              <ExpenseForm pro={pro} onSave={addExpense} />
            </section>
          </div>

          {s.trips > 0 && (
            <section className="panel">
              <h2>Miles by month</h2>
              <div className="months" aria-label="Business miles per month">
                {s.months.map((m) => (
                  <div key={m.month}><i style={{ height: `${(m.miles / maxMonth) * 100}%` }} /><b>{m.miles ? Math.round(m.miles) : ""}</b><span>{m.label}</span></div>
                ))}
              </div>
            </section>
          )}
          {!pro && <p className="muted" style={{ fontSize: "0.85rem" }}>Free: {FREE_ENTRIES} trips and expenses a month. <Link href="/plan/">Sales Pro</Link> makes it unlimited and reads receipts for you.</p>}
          <p className="muted" style={{ fontSize: "0.8rem" }}>Not tax advice. Whether and how much you can deduct depends on your situation; your tax preparer can confirm.</p>
        </>
      )}
      {!s && !error && <p className="muted">Loading…</p>}
    </div>
  );
}
