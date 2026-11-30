"use client";

import { useCallback, useEffect, useState } from "react";
import { TripForm } from "@/components/Forms";
import { api, day, downloadCsv, today, type Trip, type TripInput } from "@/lib/api";

export default function Trips() {
  const [year, setYear] = useState(Number(today().slice(0, 4)));
  const [rows, setRows] = useState<Trip[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setRows((await api<{ trips: Trip[] }>("/v1/miles/trips", { query: { year: String(year) } })).trips);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [year]);
  useEffect(() => { load(); }, [load]);

  const save = async (id: number, t: TripInput) => {
    await api(`/v1/miles/trips/${id}`, { method: "PUT", body: t });
    setEditing(null);
    await load();
  };
  const remove = async (t: Trip) => {
    if (!confirm(`Delete the ${t.miles}-mile trip on ${day(t.trip_date)}?`)) return;
    await api(`/v1/miles/trips/${t.id}`, { method: "DELETE" }).catch((e) => setError((e as Error).message));
    await load();
  };
  const total = (rows ?? []).reduce((n, t) => n + Number(t.miles), 0);

  return (
    <div className="page">
      <h1>Trips</h1>
      <p className="lede">Your mileage log: date, miles and business purpose for every trip, what the IRS asks you to keep.</p>
      {error && <div className="notice error">{error}</div>}
      <div className="table-wrap">
        <div className="table-tools">
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {[0, 1, 2].map((n) => Number(today().slice(0, 4)) - n).map((y) => <option key={y}>{y}</option>)}
          </select>
          <span className="spacer" />
          <span className="muted">{rows?.length ?? 0} trips · {Math.round(total * 10) / 10} miles</span>
          <button className="ghost small" disabled={!rows?.length} onClick={() => downloadCsv(`miles-trips-${year}.csv`,
            ["date", "miles", "purpose", "from", "to", "source"],
            (rows ?? []).map((t) => [t.trip_date, t.miles, t.purpose, t.from_label, t.to_label, t.source === "route" ? "knock route" : "entered"]))}>
            Download CSV
          </button>
        </div>
        {rows === null ? <p className="muted empty">Loading…</p> : !rows.length ? <p className="muted empty">No trips in {year} yet.</p> : (
          <div className="scroll">
            <table>
              <thead><tr><th>Date</th><th className="num">Miles</th><th>Purpose</th><th className="hide-sm">From → to</th><th /></tr></thead>
              <tbody>
                {rows.map((t) => editing === t.id ? (
                  <tr key={t.id}><td colSpan={5}><TripForm initial={t} submitLabel="Save changes" onSave={(b) => save(t.id, b)} onCancel={() => setEditing(null)} /></td></tr>
                ) : (
                  <tr key={t.id}>
                    <td className="nowrap">{day(t.trip_date)}</td>
                    <td className="num"><b>{t.miles}</b></td>
                    <td className="name">{t.purpose}{t.source === "route" && <span className="tag" title="Confirmed from a FirstKnock knock route"> route</span>}</td>
                    <td className="hide-sm muted">{[t.from_label, t.to_label].filter(Boolean).join(" → ")}</td>
                    <td className="actions-cell"><div className="actions">
                      <button className="small ghost" onClick={() => setEditing(t.id)}>Edit</button>
                      <button className="small ghost" onClick={() => remove(t)} aria-label="Delete">✕</button>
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
