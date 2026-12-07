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

export async function api<T>(path: string, opts: { method?: string; query?: Record<string, string>; body?: unknown; retried?: boolean } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const qs = new URLSearchParams(Object.entries(opts.query ?? {}).filter(([, v]) => v !== ""));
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
    throw new ApiError(0, "Couldn't reach the Booked server. Check your connection and try again.");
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

export type Hours = Record<string, string[][]>;
export type BookingPage = { code: string; display_name: string; company: string; title: string; location_kind: "in_person" | "phone";
  location_note: string; duration_min: number; buffer_min: number; hours: Hours; tz: string; horizon_days: number; notice_hours: number; active: boolean };
export type Booking = { id: number; starts_at: string; ends_at: string; name: string; phone: string | null; email: string; address: string | null;
  note: string | null; status: "booked" | "cancelled"; prospect_id: string | null; created_at: string };
export type Slot = { start: string; label: string };
export type SlotDay = { date: string; label: string; times: Slot[] };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const money = (n: number) => usd.format(n || 0);
export const money0 = (n: number) => usd0.format(n || 0);
export const today = () => new Date().toLocaleDateString("en-CA");
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}



export const bookingLink = (code: string) => `${typeof location !== "undefined" ? location.origin : "https://booked.hsfinest.com"}/b/?c=${code}`;
export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** "Mon, Dec 7 · 10:00 am" in the browser's time zone. */
export function whenLabel(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase()}`;
}
