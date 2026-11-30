"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, bookingLink, type Booking, type BookingPage } from "@/lib/api";
import { FREE_BOOKINGS, usePlan } from "@/lib/plan";

const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA");
const dayTitle = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();

function Share({ page }: { page: BookingPage }) {
  const [copied, setCopied] = useState("");
  const link = bookingLink(page.code);
  const text = `Here's my calendar: pick any time that works and you'll get a reminder the day before. ${link}`;
  const copy = async (what: string, v: string) => {
    try { await navigator.clipboard.writeText(v); setCopied(what); setTimeout(() => setCopied(""), 2000); } catch {}
  };
  return (
    <div className="share-box">
      <b>Your booking link</b>
      <div className="share-link">
        <input readOnly value={link} aria-label="Your booking link" onFocus={(e) => e.target.select()} />
        <button className="small" onClick={() => copy("link", link)}>{copied === "link" ? "Copied" : "Copy link"}</button>
      </div>
      <div className="row">
        <a className="button small" href={`sms:?&body=${encodeURIComponent(text)}`}>💬 Text it</a>
        <a className="button small ghost" href={`mailto:?subject=${encodeURIComponent("Pick a time")}&body=${encodeURIComponent(text)}`}>✉️ Email it</a>
        <a className="small" href={link} target="_blank" rel="noopener noreferrer">See your page</a>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>Tip: when someone says &quot;not a good time&quot;, text them this before you walk away.</p>
    </div>
  );
}

export default function Bookings() {
  const { pro } = usePlan();
  const [page, setPage] = useState<BookingPage | null | undefined>(undefined);
  const [items, setItems] = useState<Booking[]>([]);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [p, b] = await Promise.all([api<{ page: BookingPage | null }>("/v1/booking-page"), api<{ bookings: Booking[] }>("/v1/bookings")]);
      setPage(p.page);
      setItems(b.bookings);
    } catch (e) {
      setError((e as Error).message);
      setPage(null);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function cancel(b: Booking) {
    if (!confirm(`Cancel ${b.name}'s booking? They'll get an email saying you'll be in touch.`)) return;
    setBusy(b.id);
    try {
      await api(`/v1/bookings/${b.id}/cancel`, { method: "POST" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(0);
    }
  }

  const now = new Date().toISOString();
  const upcoming = items.filter((b) => b.ends_at >= now);
  const groups = upcoming.reduce<Record<string, Booking[]>>((g, b) => ((g[dayKey(b.starts_at)] ??= []).push(b), g), {});
  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <h1>Bookings</h1>
      <p className="lede">People who said &quot;come back later&quot; pick a time on your page. Each booking emails you both, sends a reminder the day before, and shows up in your FirstKnock pipeline for that day.</p>
      {error && <div className="notice error">{error}</div>}
      {page === undefined ? <p className="muted">Loading…</p> : !page ? (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Set your hours to get a link</h2>
          <p>Pick the days and times you can do visits or calls. It takes a minute.</p>
          <Link className="button" href="/settings/">Set your hours</Link>
        </div>
      ) : (
        <>
          {!page.active && <div className="notice info">Your booking link is turned off. Turn it on in <Link href="/settings/">Your hours</Link>.</div>}
          {page.active && <Share page={page} />}
          <section className="panel">
            <h2 style={{ marginTop: 0 }}>Coming up</h2>
            {!upcoming.length ? <p className="muted" style={{ margin: 0 }}>No bookings yet. Send your link to someone who said &quot;not now&quot;.</p> : (
              Object.entries(groups).map(([k, list]) => (
                <div key={k} className="day-group">
                  <h3>{dayTitle(list[0].starts_at)}</h3>
                  <ul className="book-list">
                    {list.map((b) => (
                      <li key={b.id} className={b.status}>
                        <span><b>{time(b.starts_at)}</b> · {b.name}
                          <div className="muted" style={{ fontSize: "0.82rem" }}>{[b.phone, b.email, b.address].filter(Boolean).join(" · ")}{b.note ? ` · “${b.note}”` : ""}</div>
                        </span>
                        {b.status === "booked" ? (
                          <span className="row" style={{ gap: 6 }}>
                            {b.phone && <a className="button small ghost" href={`tel:${b.phone}`}>Call</a>}
                            <button className="small ghost" disabled={busy === b.id} onClick={() => cancel(b)}>Cancel</button>
                          </span>
                        ) : <span className="tag">Cancelled</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </section>
          {!pro && <p className="muted" style={{ fontSize: "0.85rem" }}>Free: {FREE_BOOKINGS} bookings a month. <Link href="/plan/">Sales Pro</Link> makes it unlimited.</p>}
        </>
      )}
    </div>
  );
}
