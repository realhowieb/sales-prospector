"use client";

import { useMemo, useState } from "react";
import { api, type PipelineEntry } from "@/lib/api";
import { addressFromNote } from "@/lib/field";

const DISMISS_KEY = "fk.pipeline.notDuplicates";   // groups the rep said aren't the same business
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const addrKey = (e: PipelineEntry) => norm(e.address || addressFromNote(e.note || "")).slice(0, 12);
const groupKey = (g: PipelineEntry[]) => g.map((e) => e.prospect_id).sort().join("|");

/**
 * Cards that look like the same business: the same name at the same address. A card with no address joins the
 * others of that name when they all share one address; with several addresses (a chain) it's left alone.
 */
export function duplicateGroups(entries: PipelineEntry[]): PipelineEntry[][] {
  const byName = new Map<string, PipelineEntry[]>();
  for (const e of entries) {
    const n = norm(e.name || "");
    if (n) byName.set(n, [...(byName.get(n) ?? []), e]);
  }
  const groups: PipelineEntry[][] = [];
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const byAddr = new Map<string, PipelineEntry[]>();
    for (const e of same) byAddr.set(addrKey(e), [...(byAddr.get(addrKey(e)) ?? []), e]);
    const blank = byAddr.get("") ?? [];
    byAddr.delete("");
    const placed = [...byAddr.values()];
    if (placed.length === 1) groups.push([...placed[0], ...blank]);
    else {
      if (!placed.length) groups.push(blank);
      groups.push(...placed);
    }
  }
  return groups.filter((g) => g.length > 1);
}

/** The card to keep by default: the one used most recently (its stage and follow-up are the current ones). */
const defaultKeep = (g: PipelineEntry[]) =>
  [...g].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || "") || (b.note || "").length - (a.note || "").length)[0].prospect_id;

const dismissed = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]")); } catch { return new Set(); } };

export default function Duplicates({ entries, sourceOf, onMerged, onClose }: {
  entries: PipelineEntry[];
  sourceOf: (id: string) => string;
  onMerged: (entry: PipelineEntry, removed: string[]) => void;
  onClose: () => void;
}) {
  const [hidden, setHidden] = useState<Set<string>>(dismissed);
  const groups = useMemo(() => duplicateGroups(entries).filter((g) => !hidden.has(groupKey(g))), [entries, hidden]);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [merged, setMerged] = useState(0);

  const keeperOf = (g: PipelineEntry[]) => (keep[groupKey(g)] && g.some((e) => e.prospect_id === keep[groupKey(g)]) ? keep[groupKey(g)] : defaultKeep(g));

  async function merge(g: PipelineEntry[]): Promise<boolean> {
    const k = keeperOf(g);
    setBusy(groupKey(g));
    setError("");
    try {
      const r = await api<{ entry: PipelineEntry; removed: string[] }>("/v1/pipeline-merge", {
        method: "POST", body: { keep: k, drop: g.map((e) => e.prospect_id).filter((id) => id !== k) },
      });
      onMerged(r.entry, r.removed);
      setMerged((n) => n + 1);
      return true;
    } catch (e) {
      setError(`${g[0].name}: ${(e as Error).message}`);
      return false;
    } finally {
      setBusy("");
    }
  }

  async function mergeAll() {
    for (const g of groups) if (!(await merge(g))) return;
  }

  const notDupes = (g: PipelineEntry[]) => {
    const next = new Set(hidden).add(groupKey(g));
    setHidden(next);
    try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...next])); } catch {}
  };

  return (
    <div className="panel duplicates">
      <div className="row">
        <b>🔁 Duplicate cards</b>
        <span className="muted">
          {groups.length ? `${groups.length} business${groups.length === 1 ? " has" : "es have"} more than one card` : "No duplicates left."}
          {merged ? ` · ${merged} merged` : ""}
        </span>
        <span style={{ flex: 1 }} />
        {groups.length > 1 && <button className="small" disabled={Boolean(busy)} onClick={mergeAll}>Merge all {groups.length}</button>}
        <button className="small ghost" onClick={onClose}>Close</button>
      </div>
      {groups.length > 0 && (
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          Merging keeps the card you pick and folds the others into it: notes joined, blank address, phone or email filled in,
          calls added up, door knocks moved over. The other cards are then removed.
        </p>
      )}
      {error && <div className="notice error">{error}</div>}
      {groups.map((g) => {
        const k = keeperOf(g);
        return (
          <fieldset key={groupKey(g)} className="dupe-group" disabled={Boolean(busy)}>
            <legend><b>{g[0].name}</b> · {g.length} cards</legend>
            {g.map((e) => (
              <label key={e.prospect_id} className="check-label dupe-card">
                <input type="radio" name={groupKey(g)} checked={e.prospect_id === k}
                  onChange={() => setKeep((m) => ({ ...m, [groupKey(g)]: e.prospect_id }))} />
                <span>
                  <b>{e.prospect_id === k ? "Keep" : "Merge in"}</b>{" "}
                  <span className="muted">
                    {[sourceOf(e.prospect_id), e.stage, e.address || addressFromNote(e.note || ""), e.next_follow_up && `follow up ${e.next_follow_up}`,
                      e.updated_at && `updated ${e.updated_at.slice(0, 10)}`].filter(Boolean).join(" · ")}
                  </span>
                  {e.note && <span className="muted dupe-note">{e.note.split("\n")[0].slice(0, 120)}</span>}
                </span>
              </label>
            ))}
            <div className="row">
              <button className="small" onClick={() => merge(g)}>{busy === groupKey(g) ? "Merging…" : "Merge"}</button>
              <button className="small ghost" onClick={() => notDupes(g)}>Not the same business</button>
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
