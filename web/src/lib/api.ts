import { accountsLoginUrl, ssoEnabled, supabase } from "./supabase";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");

/** Turn the server's generic replies ("Not Found", "Internal Server Error") into something a rep can act on. */
export function friendlyError(status: number, detail: string): string {
  if (!/^(not found|method not allowed|internal server error|bad gateway|service unavailable|request failed \(\d+\))$/i.test(detail.trim())) return detail;
  if (status === 404 || status === 405) return `That didn't go through: the server didn't recognise the request (${status}). Reload the page and try again; if it keeps happening, let us know.`;
  if (status === 429) return "Too many tries in a row. Wait a minute and try again.";
  if (status >= 500) return `Something went wrong on our side (${status}). Try again in a minute.`;
  return detail;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | undefined>;

export async function api<T>(path: string, opts: { method?: string; query?: Query; body?: unknown; retried?: boolean } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const qs = new URLSearchParams();
  const trade = data.session?.user.user_metadata?.trade as string | undefined;
  if (trade) qs.set("trade", trade);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") qs.set(k, String(v));
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}${qs.size ? `?${qs}` : ""}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Couldn't reach the FirstKnock server. Check your connection and try again.");
  }
  if (res.status === 401 && token && !opts.retried) {
    // The saved sign-in expired, or another HS Finest app renewed it a moment ago (they share one sign-in):
    // renew it, or pick up the newer one from the shared cookie, and try again.
    const { data: fresh } = await supabase.auth.refreshSession();
    const next = fresh.session?.access_token || (await supabase.auth.getSession()).data.session?.access_token;
    if (next && next !== token) return api<T>(path, { ...opts, retried: true });
    // Really signed out. Just loading a page: go sign in and come straight back. Saving something: say so,
    // so whatever was typed isn't thrown away by a reload.
    if ((opts.method ?? "GET") === "GET" && ssoEnabled && typeof location !== "undefined") {
      location.assign(accountsLoginUrl(location.href));
      return new Promise<T>(() => {});
    }
    throw new ApiError(401, "You've been signed out. Copy anything you typed, then reload the page to sign in again.");
  }
  if (res.status === 503 && (opts.method ?? "GET") === "GET" && !opts.retried) {
    // The server couldn't check the sign-in for a moment (or is restarting): one quiet retry.
    await new Promise((r) => setTimeout(r, 1500));
    return api<T>(path, { ...opts, retried: true });
  }
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") detail = j.detail;
      else if (Array.isArray(j.detail)) detail = j.detail.map((d: { msg: string }) => d.msg).join("; ");
    } catch {}
    throw new ApiError(res.status, friendlyError(res.status, detail));
  }
  return res.json() as Promise<T>;
}

export type Options = {
  territories: Record<string, string[]>;
  metros: string[];
  categories: string[];
  profiles: string[];
  stages: string[];
  trades: { id: string; label: string; emoji: string; sells: string }[];
};

export type PipelineEntry = {
  prospect_id: string;
  name: string;
  category: string;
  stage: string;
  note: string;
  next_follow_up: string | null;
  last_contacted?: string | null;
  call_attempts?: number | null;
  outcome?: string | null;
  updated_at?: string;
  // Saved once the database has the field-tools columns (migrations/022).
  address?: string | null;
  phone?: string | null;
  lat?: number | null;
  lon?: number | null;
  won_at?: string | null;
  email?: string | null; // saved once the database has migrations/042
  opener?: string; // computed by the API for the rep's trade
};

/** What a lead table hands to the pipeline. Location fields are optional and only sent when known. */
export type NewLead = { name: string; category: string; note: string; address?: string; phone?: string; lat?: number | null; lon?: number | null };

export function addToPipeline(id: string, lead: NewLead) {
  const body: Record<string, unknown> = { name: lead.name, category: lead.category, stage: "New lead", note: lead.note };
  if (lead.address) body.address = lead.address.slice(0, 300);
  if (lead.phone) body.phone = lead.phone.slice(0, 60);
  if (typeof lead.lat === "number" && typeof lead.lon === "number" && Number.isFinite(lead.lat) && Number.isFinite(lead.lon)) {
    body.lat = lead.lat;
    body.lon = lead.lon;
  }
  return api<PipelineEntry>(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "PUT", body });
}

export function toCsv(rows: Record<string, unknown>[], cols: string[]): string {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

/** Parse CSV text (quoted fields, "" escapes, CRLF) into rows keyed by lower-cased header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim())) rows.push(row);
  const [head, ...body] = rows;
  if (!head) return [];
  const keys = head.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

export function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---- Saved knock routes ----------------------------------------------------
export type RouteStop = { id: string; name: string; address: string; lat: number; lon: number };
export type SavedRoute = {
  id: number; name: string; stops: RouteStop[]; start: { lat: number; lon: number } | null;
  visits: Record<string, { outcome: string; at: string }>; created_at?: string; updated_at?: string;
};
export type SavedRouteSummary = { id: number; name: string; stops: number; visited: number; updated_at: string };

// --- Referrals (customer referral links; friends become leads) and Booked (callback booking links) ----------------
export type Referrer = { id: number; code: string; customer_name: string; customer_contact: string | null; reward: string | null;
  note: string | null; active: boolean; created_at: string };
export type Referral = { id: number; referrer_id: number; name: string; phone: string | null; email: string | null; address: string | null;
  note: string | null; prospect_id: string | null; reward_status: "none" | "owed" | "paid"; reward_paid_on: string | null; created_at: string; stage: string };
export type ReferralProfile = { display_name: string; company: string; blurb: string };
export const referralLink = (code: string) => `${typeof location !== "undefined" ? location.origin : "https://firstknock.hsfinest.com"}/r/?c=${code}`;
export function shortDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export type Hours = Record<string, string[][]>;
export type BookingPage = { code: string; display_name: string; company: string; title: string; location_kind: "in_person" | "phone";
  location_note: string; duration_min: number; buffer_min: number; hours: Hours; tz: string; horizon_days: number; notice_hours: number; active: boolean };
export type Booking = { id: number; starts_at: string; ends_at: string; name: string; phone: string | null; email: string; address: string | null;
  note: string | null; status: "booked" | "cancelled"; prospect_id: string | null; created_at: string };
/** The booking page customers open stays on booked.hsfinest.com. */
export const BOOKED_URL = (process.env.NEXT_PUBLIC_BOOKED_URL ?? "https://booked.hsfinest.com").replace(/\/$/, "");
export const bookingLink = (code: string) => `${BOOKED_URL}/b/?c=${code}`;
export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

