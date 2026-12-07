"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { addToPipeline, api, type PipelineEntry } from "@/lib/api";
import { recallBusiness, type BusinessSnapshot } from "@/lib/business";
import { saveRouteStops } from "@/lib/field";
import { hoursFromNote, openState, parseHours } from "@/lib/hours";

type Activity = { key: string; source: string; title: string; detail?: string; date?: string | null; link?: string };
type Profile = {
  entry: PipelineEntry | null; visits: { outcome: string; local_date: string }[];
  quotes: { id: number; title: string; status: string; total: number; signed_at: string | null; created_at: string }[];
  activity: Activity[]; watchable: boolean; city: string;
  spot: { id: number; kind: string; status: string; note: string | null; broker_name: string | null; broker_company: string | null; broker_phone: string | null; created_at: string } | null;
};

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n || 0);
const day = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
const ICON: Record<string, string> = { "Building permit": "🏗️", "Liquor license": "🍷", "New on the map": "🗺️", "In the news": "📰" };

/** One business: what you know, what you've done, and what's happening at its address. */
export default function BusinessPage() {
  const [id, setId] = useState("");
  const [snap, setSnap] = useState<BusinessSnapshot | null>(null);
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const [added, setAdded] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const bid = q.get("id") ?? "";
    setId(bid);
    const s = recallBusiness(bid);
    setSnap(s);
    api<Profile>("/v1/business", { query: { id: bid, address: s?.address ?? "", city: s?.city ?? q.get("city") ?? "",
      ...(s?.lat != null && s?.lon != null ? { lat: String(s.lat), lon: String(s.lon) } : {}) } })
      .then(setP).catch((e) => setError((e as Error).message));
  }, []);

  const e = p?.entry;
  const name = e?.name || snap?.name || id;
  const address = [e?.address || snap?.address, !(e?.address || "").includes(",") && (snap?.city || p?.city)].filter(Boolean).join(", ");
  const phone = e?.phone || snap?.phone || "";
  const website = snap?.website || "";
  const inPipeline = Boolean(e) || added;
  const hours = snap?.hours || hoursFromNote(e?.note);
  const open = openState(parseHours(hours));

  async function add() {
    try {
      await addToPipeline(id, { name, category: snap?.category || "", note: snap?.insight || "", address: address || undefined, phone: phone || undefined,
        lat: snap?.lat ?? null, lon: snap?.lon ?? null });
      setAdded(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function route() {
    saveRouteStops([{ id, name, address, lat: e?.lat ?? snap?.lat ?? null, lon: e?.lon ?? snap?.lon ?? null }]);
    location.assign("/route/?from=picked");
  }

  return (
    <div className="page business">
      <p className="muted" style={{ margin: "0 0 6px" }}><a href="#" onClick={(ev) => { ev.preventDefault(); history.back(); }}>← Back</a></p>
      <div className="row" style={{ alignItems: "baseline", gap: 10 }}>
        <h1 style={{ margin: 0 }}>{name}</h1>
        {(snap?.category || e?.category) && <span className="tag">{snap?.category || e?.category}</span>}
        {typeof snap?.score === "number" && <span className={`tag ${snap.heat === "Hot" ? "hot" : ""}`}>Score {snap.score}{snap.heat ? ` · ${snap.heat}` : ""}</span>}
        {e && <span className="tag src">{e.stage}</span>}
      </div>
      {address && <p className="lede" style={{ marginBottom: 10 }}>📍 {address}</p>}
      {error && <div className="notice error">{error}</div>}

      <div className="row biz-actions">
        {phone && <a className="button" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>📞 Call {phone}</a>}
        {address && <a className="button ghost" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${name} ${address}`)}`} target="_blank" rel="noopener noreferrer">🧭 Directions</a>}
        {website && <a className="button ghost" href={/^https?:/.test(website) ? website : `https://${website}`} target="_blank" rel="noopener noreferrer">🌐 Website</a>}
        {inPipeline ? <Link className="button ghost" href="/pipeline/">✓ In your pipeline</Link> : <button onClick={add}>＋ Add to pipeline</button>}
        <button className="ghost" onClick={route}>Add to a route</button>
        <a className="button ghost" href={`https://closer.hsfinest.com/quote/?prospect=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}&address=${encodeURIComponent(address)}&phone=${encodeURIComponent(phone)}`}>✍️ Write a quote</a>
      </div>

      <div className="biz-grid">
        <section className="panel">
          <h2>About</h2>
          <dl className="biz-facts">
            {phone && <><dt>Phone</dt><dd>{phone}</dd></>}
            <dt>Website</dt><dd>{website ? <a href={/^https?:/.test(website) ? website : `https://${website}`} target="_blank" rel="noopener noreferrer">{website.replace(/^https?:\/\//, "")}</a> : snap ? <span className="tag hot">No website</span> : "Not known"}</dd>
            {hours && <><dt>Hours</dt><dd>{hours}{open && <span className={`open-state ${open.kind}`} style={{ marginLeft: 8 }}>🕒 {open.label}</span>}</dd></>}
            {snap?.independent !== undefined && <><dt>Ownership</dt><dd>{snap.independent ? "Independent" : "Chain or franchise"}</dd></>}
          </dl>
          {(snap?.insight || snap?.opener || snap?.pitch) && (
            <div className="biz-pitch">
              {snap?.insight && <p><b>Why call:</b> {snap.insight}</p>}
              {snap?.opener && <p><b>At the door:</b> “{snap.opener}”</p>}
              {snap?.pitch && <p><b>Lead with:</b> {snap.pitch}</p>}
            </div>
          )}
          {id.match(/^(node|way|relation)\//) && <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 0 }}><a href={`https://www.openstreetmap.org/${id}`} target="_blank" rel="noopener noreferrer">See it on OpenStreetMap</a> (fix wrong hours or phone there)</p>}
        </section>

        <section className="panel">
          <h2>Your history</h2>
          {!p ? <p className="muted">Loading…</p> : !e && !p.visits.length && !p.quotes.length ? (
            <p className="muted" style={{ margin: 0 }}>Nothing yet. Add it to your pipeline to track follow-ups and door knocks.</p>
          ) : (
            <>
              {e && (
                <p style={{ marginTop: 0 }}>
                  <b>{e.stage}</b>{e.next_follow_up ? ` · follow up ${day(e.next_follow_up)}` : ""}{e.outcome ? ` · last: ${e.outcome}` : ""}
                  {e.note && <span className="biz-note">{e.note}</span>}
                </p>
              )}
              {p.visits.length > 0 && (
                <>
                  <h3>Door knocks</h3>
                  <ul className="biz-list">{p.visits.map((v, i) => <li key={i}><span>{v.outcome}</span><span className="muted">{day(v.local_date)}</span></li>)}</ul>
                </>
              )}
              {p.quotes.length > 0 && (
                <>
                  <h3>Quotes</h3>
                  <ul className="biz-list">
                    {p.quotes.map((q) => (
                      <li key={q.id}><a href={`https://closer.hsfinest.com/quote/?id=${q.id}`}>{q.title} · {usd(q.total)}</a><span className="muted">{q.status === "signed" ? `signed ${day(q.signed_at)}` : q.status}</span></li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </section>

        <section className="panel wide">
          <h2>At this address</h2>
          {!p ? <p className="muted">Checking permits, licenses, news and the map…</p> : (
            <>
              {p.spot && (
                <p style={{ marginTop: 0 }}>📌 You logged a <b>Spot</b> here {day(p.spot.created_at)}{p.spot.note ? `: ${p.spot.note}` : ""}.
                  {p.spot.broker_phone && <> Leasing: {[p.spot.broker_name, p.spot.broker_company].filter(Boolean).join(", ")} <a href={`tel:${p.spot.broker_phone}`}>{p.spot.broker_phone}</a>.</>}
                  {" "}<Link href="/spots/">Open Spots</Link></p>
              )}
              {p.activity.length ? (
                <ul className="biz-list">
                  {p.activity.map((m) => (
                    <li key={m.key}>
                      <span>{ICON[m.source] ?? "•"} <b>{m.source}:</b> {m.link ? <a href={m.link} target="_blank" rel="noopener noreferrer">{m.title}</a> : m.title}
                        {m.detail && <span className="muted"> · {m.detail}</span>}</span>
                      <span className="muted">{day(m.date)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted" style={{ margin: 0 }}>
                  {p.watchable ? "No recent permits, liquor licenses, news or new map listings at this address." : "No street number on file, so there's nothing to match records against."}
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
