"use client";

import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addToPipeline, api, downloadCsv, toCsv, type NewLead, type PipelineEntry } from "@/lib/api";
import { nameKey, saveRouteStops } from "@/lib/field";
import { usePlan } from "@/lib/plan";

// One pipeline read shared by every lead table on the page, refreshed after adding.
let pipelineIndex: Promise<{ ids: Set<string>; names: Map<string, string> }> | null = null;

function loadPipelineIndex() {
  pipelineIndex ??= api<{ entries: PipelineEntry[] }>("/v1/pipeline")
    .then((r) => ({
      ids: new Set(r.entries.map((e) => e.prospect_id)),
      names: new Map(r.entries.filter((e) => e.name).map((e) => [nameKey(e.name), e.name] as [string, string])),
    }))
    .catch(() => ({ ids: new Set<string>(), names: new Map<string, string>() }));
  return pipelineIndex;
}

export type Column<T> = { key: string; label: string; render?: (row: T) => ReactNode; className?: string };

type Props<T> = {
  rows: T[];
  columns: Column<T>[];
  rowId: (row: T) => string;
  toPipeline: (row: T) => NewLead;
  csvName: string;
  total?: number; // how many the search found (free plans see the top few)
  limited?: boolean;
  details?: (row: T) => ReactNode; // optional "Details" toggle that opens a row underneath
};

export function ScoreBar({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <span className="score" title={`Score ${v}`}>
      <span className="bar"><span style={{ width: `${v}%` }} /></span>
      <b>{v}</b>
    </span>
  );
}

export function ExtLink({ href, label }: { href?: string; label?: string }) {
  if (!href) return null;
  const url = /^https?:\/\//.test(href) ? href : `https://${href}`;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label ?? url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
    </a>
  );
}

export default function LeadTable<T extends Record<string, unknown>>({ rows, columns, rowId, toPipeline, csvName, total, limited, details }: Props<T>) {
  const { pro } = usePlan();
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<{ ids: Set<string>; names: Map<string, string> } | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    loadPipelineIndex().then((ix) => live && setSaved(ix));
    return () => { live = false; };
  }, []);

  const inPipeline = (id: string) => added.has(id) || Boolean(saved?.ids.has(id));
  /** Name of a saved lead that looks like this row (same business name, different source), if any. */
  const lookalike = (r: T) => {
    if (!saved || inPipeline(rowId(r))) return undefined;
    const key = nameKey(toPipeline(r).name || "");
    return key.length > 2 ? saved.names.get(key) : undefined;
  };

  function planRoute() {
    const chosen = rows.filter((r) => picked.has(rowId(r)));
    saveRouteStops(chosen.map((r) => {
      const p = toPipeline(r);
      return { id: rowId(r), name: p.name, address: p.address, lat: p.lat ?? null, lon: p.lon ?? null, note: p.note };
    }));
    router.push("/route/?from=picked");
  }

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => Object.values(r).some((v) => typeof v === "string" && v.toLowerCase().includes(q)));
  }, [rows, filter]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function addPicked() {
    setBusy(true);
    setMsg(null);
    const chosen = rows.filter((r) => picked.has(rowId(r)) && !inPipeline(rowId(r)));
    const twins = chosen.filter((r) => lookalike(r));
    if (twins.length) {
      const names = twins.slice(0, 5).map((r) => `• ${toPipeline(r).name}`).join("\n");
      const ok = confirm(`${twins.length === 1 ? "This looks like a lead" : `${twins.length} of these look like leads`} already in your pipeline:\n${names}${twins.length > 5 ? "\n…" : ""}\n\nAdd anyway?`);
      if (!ok) {
        setBusy(false);
        return;
      }
    }
    try {
      for (const r of chosen) await addToPipeline(rowId(r), toPipeline(r));
      setAdded((prev) => new Set([...prev, ...chosen.map(rowId)]));
      setPicked(new Set());
      pipelineIndex = null; // next table load sees the new leads
      setMsg({ kind: "ok", text: `Added ${chosen.length} to My Pipeline.` });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="table-wrap">
      <div className="table-tools">
        <input className="search" placeholder="Filter results…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="muted">{shown.length} shown</span>
        <span className="spacer" />
        <button disabled={!picked.size || busy} onClick={addPicked}>
          {busy ? "Adding…" : `Add ${picked.size || ""} to pipeline`}
        </button>
        <button className="ghost" disabled={picked.size < 2} onClick={planRoute}
          title="Put the picked leads in driving order and open them in Google Maps">
          🧭 Route {picked.size >= 2 ? picked.size : ""}
        </button>
        {pro ? (
          <button className="ghost" onClick={() => downloadCsv(csvName, toCsv(shown, columns.map((c) => c.key)))}>
            Download CSV
          </button>
        ) : (
          <Link className="button ghost" href="/account/" title="CSV download is part of HS Finest Sales Pro">Download CSV · Sales Pro</Link>
        )}
      </div>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      <div className="scroll">
        {/* On phones the table turns into one card per lead (globals.css, .lead-table). */}
        <table className="lead-table">
          <thead>
            <tr>
              <th className="check" aria-label="Select" />
              {columns.map((c) => (
                <th key={c.key} className={c.className}>{c.label}</th>
              ))}
              {details && <th aria-label="Details" />}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const id = rowId(r);
              const isOpen = open.has(id);
              return (
                <Fragment key={id}>
                <tr className={picked.has(id) ? "picked" : ""}>
                  <td className="check">
                    {inPipeline(id) ? (
                      <span title="Already in your pipeline">✓</span>
                    ) : (
                      <>
                        <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} aria-label="Select lead" />
                        {lookalike(r) && <span className="dupe" title={`“${lookalike(r)}” is already in your pipeline`}>≈</span>}
                      </>
                    )}
                  </td>
                  {columns.map((c) => (
                    <td key={c.key} className={c.className} data-label={c.label}>
                      {/* Table cells ignore min-width; an inner block keeps text columns readable. */}
                      <div className="cell">{c.render ? c.render(r) : String(r[c.key] ?? "")}</div>
                    </td>
                  ))}
                  {details && (
                    <td className="nowrap more">
                      <button className="small ghost" aria-expanded={isOpen}
                        onClick={() => setOpen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })}>
                        {isOpen ? "Hide" : "Details"}
                      </button>
                    </td>
                  )}
                </tr>
                {details && isOpen && (
                  <tr className="details-row">
                    <td />
                    <td colSpan={columns.length + 1}>{details(r)}</td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {limited && (
        <div className="notice info upsell">
          Showing the top {rows.length} of {total ?? rows.length} leads. <Link href="/account/">Upgrade to HS Finest Sales Pro</Link> to see all of them, plus the daily or weekly lead email, phone &amp; email lookup and CSV.
        </div>
      )}
    </div>
  );
}
