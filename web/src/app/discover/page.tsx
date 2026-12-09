"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import LeadTable, { ExtLink, ScoreBar, type Column } from "@/components/LeadTable";
import type { MapPoint } from "@/components/LeadMap";
import { api, type Options } from "@/lib/api";
import { milesLabel, whereAmI } from "@/lib/field";
import Link from "next/link";
import { businessHref, rememberBusiness, snapshotOf } from "@/lib/business";

const LeadMap = dynamic(() => import("@/components/LeadMap"), { ssr: false, loading: () => <p className="muted">Loading map…</p> });

type Row = Record<string, unknown>;

const HEATS = ["Hot", "Warm", "Cool"] as const;
const SORTS = { score: "Lead score", near: "Nearest first", name: "Name (A–Z)", category: "Category" } as const;
const RADII = [0.5, 1, 2, 5];
const MAP_LIMIT = 80;

const cols: Column<Row>[] = [
  { key: "score", label: "Score", render: (r) => <ScoreBar value={Number(r.score)} /> },
  { key: "name", label: "Business", className: "name",
    render: (r) => <Link href={businessHref(String(r.id))} onClick={() => rememberBusiness(snapshotOf(r))}>{String(r.name)}</Link> },
  { key: "category", label: "Category", className: "nowrap" },
  { key: "phone", label: "Phone", className: "nowrap" },
  {
    key: "website", label: "Website",
    render: (r) => (r.website ? <ExtLink href={r.website as string} /> : <span className="tag hot">No website</span>),
  },
  { key: "address", label: "Address", className: "nowrap" },
  { key: "insight", label: "Why call", className: "wrap" },
];
const distanceCol: Column<Row> = { key: "miles", label: "Away", className: "nowrap", render: (r) => (typeof r.miles === "number" ? milesLabel(r.miles) : "") };

function Details({ r }: { r: Row }) {
  return (
    <div className="details">
      {Boolean(r.opener) && <div className="opener"><b>At the door:</b> “{String(r.opener)}”</div>}
      {Boolean(r.pitch) && <div><b>Lead with:</b> {String(r.pitch)}</div>}
      {Boolean(r.why) && <div><b>Why this score:</b> {String(r.why)}</div>}
      <div>
        <b>{r.independent ? "Independent" : "Chain / franchise"}</b>
        {r.city ? ` · ${String(r.city)}` : ""}
        {r.heat ? ` · ${String(r.heat)} lead` : ""}
      </div>
      {Boolean(r.hours) && <div><b>Hours:</b> {String(r.hours)}</div>}
      {Boolean(r.website) && <div><b>Website:</b> <ExtLink href={r.website as string} /></div>}
      <div className="muted">
        <a href={`https://www.openstreetmap.org/${String(r.id)}`} target="_blank" rel="noopener noreferrer">View on OpenStreetMap</a>
        {" · "}
        <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${r.address ?? ""} ${r.city ?? ""}`)}`}
          target="_blank" rel="noopener noreferrer">Google Maps</a>
      </div>
    </div>
  );
}

/** "3 hours ago" / "yesterday" for when older map results were fetched. */
function ago(iso: string): string {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export default function Discover() {
  const [opts, setOpts] = useState<Options | null>(null);
  const [metro, setMetro] = useState("");
  const [area, setArea] = useState("");
  const [cats, setCats] = useState<string[]>([]);
  const [profile, setProfile] = useState("");
  const [cap, setCap] = useState(200);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limited, setLimited] = useState(false);
  const [stale, setStale] = useState<string | null>(null);   // the map servers were busy: when these results are from
  const [label, setLabel] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Refine: applied to the results you already have, no new search.
  const [minScore, setMinScore] = useState(0);
  const [noWebsite, setNoWebsite] = useState(false);
  const [indieOnly, setIndieOnly] = useState(false);
  const [heats, setHeats] = useState<string[]>([]);
  const [sort, setSort] = useState<keyof typeof SORTS>("score");
  const [showMap, setShowMap] = useState(false);
  const [radius, setRadius] = useState(1);
  const [here, setHere] = useState<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    api<Options>("/v1/options")
      .then((o) => {
        setOpts(o);
        setMetro(o.metros[0] ?? "");
        setCats(o.categories.slice(0, 3));
        // Empty = let the API pick the profile for the rep's trade.
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  async function run(nearMe = false) {
    setLoading(true);
    setError("");
    setRows(null);
    try {
      let at: { lat: number; lon: number } | null = null;
      if (nearMe) {
        at = await whereAmI();
        setHere(at);
      } else setHere(null);
      const res = await api<{ area: string; prospects: Row[]; count: number; limited?: boolean; stale_since?: string | null }>("/v1/discover", {
        query: at ? { categories: cats.join(","), profile, cap, lat: at.lat, lon: at.lon, radius_mi: radius }
          : { metro, area, categories: cats.join(","), profile, cap },
      });
      setSort(at ? "near" : "score");
      setRows(res.prospects);
      setTotal(res.count);
      setLimited(Boolean(res.limited));
      setStale(res.stale_since ?? null);
      setLabel(res.area);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const view = useMemo(() => {
    const out = (rows ?? []).filter((r) =>
      Number(r.score) >= minScore
      && (!noWebsite || !r.website)
      && (!indieOnly || r.independent)
      && (!heats.length || heats.includes(String(r.heat))));
    if (sort === "name") out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    else if (sort === "near") out.sort((a, b) => Number(a.miles ?? 99) - Number(b.miles ?? 99))
    else if (sort === "category") out.sort((a, b) => String(a.category).localeCompare(String(b.category)) || Number(b.score) - Number(a.score));
    else out.sort((a, b) => Number(b.score) - Number(a.score));
    return out;
  }, [rows, minScore, noWebsite, indieOnly, heats, sort]);

  const points = useMemo<MapPoint[]>(
    () => view.slice(0, MAP_LIMIT).map((r) => ({
      id: String(r.id), lat: Number(r.lat), lon: Number(r.lon), label: String(r.name),
      detail: `${r.category} · score ${r.score}`, heat: String(r.heat),
    })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)),
    [view],
  );

  const refined = minScore > 0 || noWebsite || indieOnly || heats.length > 0;
  const avg = view.length ? Math.round(view.reduce((s, r) => s + Number(r.score), 0) / view.length) : 0;

  return (
    <div className="page">
      <h1>Discover</h1>
      <p className="lede">Every business of a given type in an area, scored for how winnable it is for what you sell.</p>
      <div className="panel">
        <div className="controls">
          <label>
            Metro
            <select value={metro} onChange={(e) => setMetro(e.target.value)}>
              {opts?.metros.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          <label>
            …or any city / neighborhood
            <input value={area} placeholder="Redwood City, CA" onChange={(e) => setArea(e.target.value)} />
          </label>
          <label>
            What do you sell?
            <select value={profile} onChange={(e) => setProfile(e.target.value)}>
              <option value="">Match my trade</option>
              {opts?.profiles.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label>
            Max results
            <select value={cap} onChange={(e) => setCap(Number(e.target.value))}>
              {[50, 100, 200, 400].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
        <div style={{ marginTop: 12 }}>
          <div className="muted" style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: 6 }}>Categories</div>
          <div className="chips">
            {opts?.categories.map((c) => (
              <button key={c} className={`chip ${cats.includes(c) ? "on" : ""}`}
                onClick={() => setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c])}>
                {c}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button disabled={!cats.length || loading} onClick={() => run(false)}>{loading ? "Searching…" : "Search"}</button>
        <span className="muted">or</span>
        <button className="ghost" disabled={!cats.length || loading} onClick={() => run(true)}>📍 Near me</button>
        <select value={radius} onChange={(e) => setRadius(Number(e.target.value))} aria-label="How far">
          {RADII.map((r) => <option key={r} value={r}>within {r} mi</option>)}
        </select>
        {area && <span className="muted">Searching “{area}” instead of the metro.</span>}
        {cap > 200 && <span className="muted">Bigger searches take longer.</span>}
      </div>
      {loading && <div className="notice info">Searching OpenStreetMap — can take up to a minute when the free map servers are busy…</div>}
      {error && <div className="notice error">{error}</div>}
      {stale && !loading && <div className="notice info">The free map servers are busy right now, so these are the results from {ago(stale)}. New businesses since then won&apos;t show until they&apos;re back.</div>}
      {rows && (
        <>
          <div className="filters">
            <label>
              Min score
              <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))}>
                {[0, 40, 50, 60, 70, 80].map((n) => <option key={n} value={n}>{n ? `${n}+` : "Any"}</option>)}
              </select>
            </label>
            <label>
              Sort by
              <select value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORTS)}>
                {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <div className="chips" role="group" aria-label="Lead heat">
              {HEATS.map((h) => (
                <button key={h} className={`chip ${heats.includes(h) ? "on" : ""}`}
                  onClick={() => setHeats(heats.includes(h) ? heats.filter((x) => x !== h) : [...heats, h])}>
                  {h}
                </button>
              ))}
            </div>
            <label className="check-label">
              <input type="checkbox" checked={noWebsite} onChange={(e) => setNoWebsite(e.target.checked)} /> No website only
            </label>
            <label className="check-label">
              <input type="checkbox" checked={indieOnly} onChange={(e) => setIndieOnly(e.target.checked)} /> Independents only
            </label>
            {refined && (
              <button className="small ghost" onClick={() => { setMinScore(0); setNoWebsite(false); setIndieOnly(false); setHeats([]); }}>
                Clear filters
              </button>
            )}
          </div>
          <div className="stats">
            <div className="stat">
              <b>{refined ? view.length : limited ? total : rows.length}</b>
              <span>{refined ? `Match your filters (of ${rows.length})` : `Businesses in ${label}`}</span>
            </div>
            <div className="stat"><b>{view.filter((r) => r.heat === "Hot").length}</b><span>Hot leads</span></div>
            <div className="stat"><b>{view.filter((r) => !r.website).length}</b><span>No website</span></div>
            <div className="stat"><b>{view.filter((r) => r.phone).length}</b><span>With phone</span></div>
            <div className="stat"><b>{avg}</b><span>Average score</span></div>
          </div>
          <div className="row" style={{ marginBottom: 8 }}>
            <label className="check-label">
              <input type="checkbox" checked={showMap} disabled={!points.length} onChange={(e) => setShowMap(e.target.checked)} />
              Show map of the top {Math.min(MAP_LIMIT, view.length)}
            </label>
          </div>
          {showMap && points.length > 0 && <LeadMap points={points} start={here} />}
          <LeadTable rows={view} columns={here ? [cols[0], distanceCol, ...cols.slice(1)] : cols} csvName="discover.csv" rowId={(r) => String(r.id)}
            total={total} limited={limited} details={(r) => <Details r={r} />}
            toPipeline={(r) => ({
              name: String(r.name), category: String(r.category),
              note: [[r.address, r.phone, r.website].filter(Boolean).join(" · "), r.hours ? `Hours: ${String(r.hours)}` : ""].filter(Boolean).join("\n"),
              address: [r.address, r.city].filter(Boolean).join(", "), phone: String(r.phone || ""),
              lat: Number(r.lat), lon: Number(r.lon),
            })} />
        </>
      )}
    </div>
  );
}
