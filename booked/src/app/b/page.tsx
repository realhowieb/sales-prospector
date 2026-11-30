"use client";

import { useEffect, useState } from "react";
import HsfMark from "@/components/HsfMark";
import { api, type SlotDay } from "@/lib/api";

type Page = { rep: string; company: string; title: string; location_kind: "in_person" | "phone"; location_note: string; duration_min: number; tz: string; days: SlotDay[] };
const blank = { name: "", email: "", phone: "", address: "", note: "", website: "" };

/** The public booking page. No sign-in. Times show in the visitor's own time zone. */
export default function Book() {
  const [code, setCode] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [day, setDay] = useState("");
  const [slot, setSlot] = useState("");
  const [form, setForm] = useState(blank);
  const [done, setDone] = useState<{ when: string } | null>(null);
  const [error, setError] = useState("");
  const [broken, setBroken] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async (c: string) => {
    try {
      const p = await api<Page>(`/v1/public/booking/${encodeURIComponent(c)}`);
      setPage(p);
      setDay((d) => (p.days.some((x) => x.date === d) ? d : p.days[0]?.date ?? ""));
    } catch (e) {
      setBroken((e as Error).message);
    }
  };
  useEffect(() => {
    const c = new URLSearchParams(location.search).get("c") ?? "";
    setCode(c);
    load(c);
  }, []);

  const who = page ? `${page.rep || "your rep"}${page.company ? ` at ${page.company}` : ""}` : "";
  const today = page?.days.find((d) => d.date === day);
  const local = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
  const myZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="page public-book">
      <div className="hero">
        <HsfMark size={44} />
        {broken ? <><h1>This booking link isn&apos;t working</h1><p className="muted">{broken}</p></> : !page ? <p className="muted">Loading…</p> : (
          <>
            <h1>{page.title || "Book a time"} with {who}</h1>
            <p className="muted" style={{ margin: 0 }}>{page.duration_min} minutes · {page.location_kind === "in_person" ? "at your place" : "by phone"}</p>
            {page.location_note && <p>{page.location_note}</p>}
          </>
        )}
      </div>

      {done && (
        <div className="panel" style={{ textAlign: "center" }}>
          <h2 style={{ marginTop: 0 }}>You&apos;re booked</h2>
          <p>{done.when} with {who}.</p>
          <p className="muted" style={{ marginBottom: 0 }}>A confirmation is on its way to {form.email}, with a link to add it to your calendar or cancel. You&apos;ll get a reminder the day before.</p>
        </div>
      )}

      {page && !done && !broken && (
        !page.days.length ? <div className="panel"><p style={{ margin: 0 }}>No times are open right now. Check back soon, or contact {who} directly.</p></div> : (
          <div className="panel">
            <b>Pick a day</b>
            <div className="day-chips" role="listbox" aria-label="Days">
              {page.days.map((d) => {
                const [w, rest] = d.label.split(", ");
                return (
                  <button key={d.date} type="button" role="option" aria-selected={d.date === day} className={d.date === day ? "on" : ""}
                    onClick={() => { setDay(d.date); setSlot(""); }}>
                    <small>{w.slice(0, 3)}</small>{rest}
                  </button>
                );
              })}
            </div>
            <div className="time-grid" role="listbox" aria-label="Times">
              {today?.times.map((t) => (
                <button key={t.start} type="button" role="option" aria-selected={t.start === slot} className={t.start === slot ? "on" : ""} onClick={() => { setSlot(t.start); setError(""); }}>
                  {local(t.start)}
                </button>
              ))}
            </div>
            {myZone !== page.tz && <p className="muted" style={{ fontSize: "0.8rem" }}>Times are shown in your time zone ({myZone.replace("_", " ")}).</p>}
            {error && !slot && <div className="notice error">{error}</div>}

            {slot && (
              <form style={{ display: "grid", gap: 12, marginTop: 16 }} onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError("");
                try {
                  const r = await api<{ when: string }>(`/v1/public/booking/${encodeURIComponent(code)}`, { method: "POST", body: { ...form, start: slot } });
                  setDone({ when: r.when });
                } catch (err) {
                  setError((err as Error).message);
                  if (/isn't available|just taken/.test((err as Error).message)) { setSlot(""); load(code); }
                } finally {
                  setBusy(false);
                }
              }}>
                <b>Your details</b>
                <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} autoComplete="name" /></label>
                <label>Email <span className="muted">(for the confirmation and reminder)</span>
                  <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required maxLength={160} autoComplete="email" />
                </label>
                <label>Phone{page.location_kind === "phone" ? "" : " (optional)"}
                  <input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required={page.location_kind === "phone"} maxLength={40} autoComplete="tel" />
                </label>
                {page.location_kind === "in_person" && (
                  <label>Address<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} required maxLength={200} autoComplete="street-address" /></label>
                )}
                <label>Anything to know first? <span className="muted">(optional)</span><textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} /></label>
                <label className="hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
                {error && <div className="notice error">{error}</div>}
                <button type="submit" disabled={busy}>{busy ? "Booking…" : `Book ${new Date(slot).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} at ${local(slot)}`}</button>
                <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>Your details go only to {who}. Powered by HS Finest.</p>
              </form>
            )}
          </div>
        )
      )}
    </div>
  );
}
