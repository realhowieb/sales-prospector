/**
 * Working without signal: a saved copy of each saved route (and the leads on it), and an outbox of door
 * visits made while offline. Visits carry their knock id, so sending one twice still counts once.
 * Everything lives in this browser's localStorage; reads and writes never throw.
 */
import { api, ApiError, type PipelineEntry, type SavedRoute, type SavedRouteSummary } from "./api";

const ROUTE_KEY = (id: string) => `fk.route.${id}`;
const LEADS_KEY = "fk.leads";
const OUTBOX_KEY = "fk.outbox";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export const saveRouteCopy = (route: SavedRoute) => write(ROUTE_KEY(String(route.id)), route);
export const routeCopy = (id: string) => read<SavedRoute | null>(ROUTE_KEY(id), null);
export const saveListCopy = (routes: SavedRouteSummary[]) => write("fk.routes", routes);
export const listCopy = () => read<SavedRouteSummary[]>("fk.routes", []);
export const saveLeadsCopy = (entries: PipelineEntry[]) => write(LEADS_KEY, entries);
export const leadsCopy = () => read<PipelineEntry[]>(LEADS_KEY, []);

/** True when the request never reached the server (no signal), as opposed to the server saying no. */
export const isOffline = (e: unknown) => e instanceof ApiError && e.status === 0;

export type QueuedVisit = { routeId: string; stopId: string; outcome: string; lead: Record<string, unknown>; queuedAt: string };

export const outbox = () => read<QueuedVisit[]>(OUTBOX_KEY, []);

export function queueVisit(v: Omit<QueuedVisit, "queuedAt">) {
  write(OUTBOX_KEY, [...outbox(), { ...v, queuedAt: new Date().toISOString() }]);
}

/**
 * Send queued visits, oldest first. Stops at the first one that can't reach the server (still offline);
 * drops one the server refuses (e.g. the route was deleted), so it can't block the rest. Returns how many were sent.
 */
let flushing: Promise<number> | null = null;

export function flushOutbox(): Promise<number> {
  // One send at a time: the page and the "back online" listener can both ask at once.
  flushing ??= sendQueued().finally(() => { flushing = null; });
  return flushing;
}

async function sendQueued(): Promise<number> {
  let sent = 0;
  for (const v of outbox()) {
    try {
      await api(`/v1/pipeline/${encodeURIComponent(v.stopId)}`, { method: "PUT", body: v.lead });
      await api(`/v1/routes/${v.routeId}/visit`, { method: "POST", body: { stop_id: v.stopId, outcome: v.outcome } });
      sent++;
    } catch (e) {
      if (isOffline(e)) break;
    }
    write(OUTBOX_KEY, outbox().filter((q) => q.queuedAt !== v.queuedAt || q.stopId !== v.stopId));
  }
  return sent;
}
