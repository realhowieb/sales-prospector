"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type SavedRouteSummary } from "@/lib/api";
import { isOffline, listCopy, saveListCopy } from "@/lib/offline";

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

export default function SavedRoutes() {
  const [routes, setRoutes] = useState<SavedRouteSummary[] | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [offlineList, setOfflineList] = useState(false);

  const load = () =>
    api<{ routes: SavedRouteSummary[]; limit: number | null }>("/v1/routes")
      .then((r) => { setRoutes(r.routes); setLimit(r.limit); setOfflineList(false); saveListCopy(r.routes); })
      .catch((e) => {
        const copy = listCopy();
        if (isOffline(e) && copy.length) { setRoutes(copy); setOfflineList(true); }
        else setError((e as Error).message);
      });
  useEffect(() => { load(); }, []);

  const remove = async (r: SavedRouteSummary) => {
    if (!confirm(`Delete "${r.name}"? Visits you logged stay on your leads.`)) return;
    try {
      await api(`/v1/routes/${r.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <div className="row" style={{ alignItems: "baseline" }}>
        <h1 style={{ flex: 1 }}>Saved routes</h1>
        <Link className="button" href="/route/">🧭 Build a route</Link>
      </div>
      <p className="lede">Routes you saved, ready to open on any device. Check off stops as you knock and each visit is logged on the lead.</p>
      {error && <div className="notice error">{error}</div>}
      {offlineList && <div className="notice info">📴 No signal: these are the routes saved on this phone. Open one to keep knocking.</div>}
      {routes === null ? (!error && <p className="muted">Loading…</p>) : !routes.length ? (
        <div className="notice info">No saved routes yet. Build one on the <Link href="/route/">Route</Link> page and click 💾 Save route.</div>
      ) : (
        <ul className="saved-list">
          {routes.map((r) => (
            <li key={r.id} className="panel">
              <span>
                <Link href={`/routes/view/?id=${r.id}`}><b>{r.name}</b></Link>
                <div className="muted" style={{ fontSize: "0.85rem" }}>
                  {r.stops} stop{r.stops === 1 ? "" : "s"} · {r.visited ? `${r.visited} of ${r.stops} knocked` : "not started"} · saved {when(r.updated_at)}
                </div>
              </span>
              <span className="row">
                <Link className="button small" href={`/routes/view/?id=${r.id}`}>{r.visited && r.visited < r.stops ? "Keep going" : "Open"}</Link>
                <button className="small ghost" onClick={() => remove(r)} aria-label={`Delete ${r.name}`}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {limit !== null && routes && (
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          Free accounts keep {limit} saved routes ({routes.length} used). <Link href="/account/">HS Finest Sales Pro</Link> saves as many as you like.
        </p>
      )}
    </div>
  );
}
