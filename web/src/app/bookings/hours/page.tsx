"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import PipelineTabs from "@/components/PipelineTabs";
import { api, DAYS, type BookingPage, type Hours } from "@/lib/api";

type Form = Omit<BookingPage, "code">;
const ZONES = ["America/Los_Angeles", "America/Denver", "America/Phoenix", "America/Chicago", "America/New_York", "Pacific/Honolulu", "America/Anchorage"];

export default function YourHours() {
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    api<{ page: BookingPage | null; defaults: { hours: Hours; duration_min: number; tz: string } }>("/v1/booking-page")
      .then(({ page, defaults }) => setF(page ?? {
        display_name: "", company: "", title: "Free estimate", location_kind: "in_person", location_note: "", duration_min: defaults.duration_min,
        buffer_min: 15, hours: defaults.hours, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || defaults.tz, horizon_days: 14, notice_hours: 2, active: true,
      }))
      .catch((e) => setMsg({ kind: "error", text: (e as Error).message }));
  }, []);

  if (!f) return <div className="page">{msg ? <div className="notice error">{msg.text}</div> : <p className="muted">Loading…</p>}</div>;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });
  const setDay = (d: number, span: string[] | null) => {
    const hours = { ...f.hours };
    if (span) hours[String(d)] = [span];
    else delete hours[String(d)];
    set("hours", hours);
  };
  return (
    <div className="page">
      <PipelineTabs />
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>Your hours</h1>
        <Link href="/bookings/">← Bookings</Link>
      </div>
      <p className="lede">When people can book you, and what they&apos;re booking. Your email and phone are never shown on your page.</p>
      <form className="panel form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          await api("/v1/booking-page", { method: "PUT", body: f });
          setMsg({ kind: "ok", text: "Saved. Your booking link uses these hours now." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}>
        <label>Your name<input value={f.display_name} onChange={(e) => set("display_name", e.target.value)} maxLength={80} placeholder="Howie" /></label>
        <label>Company<input value={f.company} onChange={(e) => set("company", e.target.value)} maxLength={80} placeholder="Acme Solar" /></label>
        <label>What they&apos;re booking<input value={f.title} onChange={(e) => set("title", e.target.value)} maxLength={80} placeholder="Free solar estimate" /></label>
        <label>Where
          <select value={f.location_kind} onChange={(e) => set("location_kind", e.target.value as Form["location_kind"])}>
            <option value="in_person">At their place</option>
            <option value="phone">By phone</option>
          </select>
        </label>
        <label className="wide">Note on the page <span className="muted">(optional)</span>
          <input value={f.location_note} onChange={(e) => set("location_note", e.target.value)} maxLength={200} placeholder="Takes about 30 minutes. Have a recent power bill handy." />
        </label>

        <div className="wide hours-grid" role="group" aria-label="Days and times">
          <b>Days and times</b>
          {DAYS.map((name, d) => {
            const span = f.hours[String(d)]?.[0];
            return (
              <div key={name} className="hours-row">
                <label className="check-label"><input type="checkbox" checked={!!span} onChange={(e) => setDay(d, e.target.checked ? ["09:00", "17:00"] : null)} /> {name}</label>
                <div className="times">
                  {span ? (
                    <>
                      <input type="time" value={span[0]} aria-label={`${name} from`} onChange={(e) => setDay(d, [e.target.value, span[1]])} />
                      <span className="muted">to</span>
                      <input type="time" value={span[1]} aria-label={`${name} until`} onChange={(e) => setDay(d, [span[0], e.target.value])} />
                    </>
                  ) : <span className="muted">Not available</span>}
                </div>
              </div>
            );
          })}
        </div>

        <label>Each booking
          <select value={f.duration_min} onChange={(e) => set("duration_min", Number(e.target.value))}>
            {[15, 20, 30, 45, 60, 90].map((m) => <option key={m} value={m}>{m} minutes</option>)}
          </select>
        </label>
        <label>Gap between bookings
          <select value={f.buffer_min} onChange={(e) => set("buffer_min", Number(e.target.value))}>
            {[0, 10, 15, 30, 45, 60].map((m) => <option key={m} value={m}>{m ? `${m} minutes` : "None"}</option>)}
          </select>
        </label>
        <label>Notice I need
          <select value={f.notice_hours} onChange={(e) => set("notice_hours", Number(e.target.value))}>
            {[0, 1, 2, 4, 12, 24, 48].map((h) => <option key={h} value={h}>{h ? `${h} hour${h === 1 ? "" : "s"}` : "None"}</option>)}
          </select>
        </label>
        <label>Book up to
          <select value={f.horizon_days} onChange={(e) => set("horizon_days", Number(e.target.value))}>
            {[7, 14, 21, 30, 60].map((d) => <option key={d} value={d}>{d} days ahead</option>)}
          </select>
        </label>
        <label>Time zone
          <select value={f.tz} onChange={(e) => set("tz", e.target.value)}>
            {[...new Set([f.tz, ...ZONES])].map((z) => <option key={z} value={z}>{z.replace("America/", "").replace("Pacific/", "").replace("_", " ")}</option>)}
          </select>
        </label>
        <label className="check-label"><input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} /> Booking link is on</label>
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
        </div>
      </form>
    </div>
  );
}
