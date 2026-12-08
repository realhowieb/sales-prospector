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
    throw new ApiError(0, "Couldn't reach the Closer server. Check your connection and try again.");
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

export type Line = { desc: string; qty: number; price: number };
export type Quote = { id: number; code: string; status: "open" | "signed" | "void"; title: string; customer_name: string;
  customer_email: string | null; customer_phone: string | null; address: string | null; prospect_id: string | null; items: Line[];
  discount: number; tax_rate: number; deposit_due: number; terms: string; valid_until: string | null; commission: number;
  subtotal: number; tax: number; total: number; signed_name: string | null; signed_at: string | null; signed_hash: string | null;
  signature?: string | null; deposit_amount: number | null; deposit_method: string | null; deposit_on: string | null;
  deposit_note: string | null; payday_sale_id: number | null; created_at: string; updated_at: string };
export type Profile = { company: string; rep_name: string; phone: string; terms: string; tax_rate: number; deposit_percent: number };
export type PublicQuote = { status: Quote["status"]; title: string; customer_name: string; address: string | null; items: Line[];
  discount: number; tax_rate: number; subtotal: number; tax: number; total: number; deposit_due: number; terms: string;
  valid_until: string | null; signed_name: string | null; signed_at: string | null; signed_hash: string | null;
  company: string; rep: string; rep_phone: string; signature?: string | null; deposit_recorded?: boolean };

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




export const quoteLink = (code: string) => `${typeof location !== "undefined" ? location.origin : "https://closer.hsfinest.com"}/q/?c=${code}`;

/** Subtotal, then the discount, then tax on what's left (the server does the same). */
export function totals(items: Line[], discount: number, taxRate: number) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const subtotal = round(items.filter((i) => i.desc.trim()).reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0));
  const off = Math.min(Number(discount) || 0, subtotal);
  const tax = round((subtotal - off) * (Number(taxRate) || 0) / 100);
  return { subtotal, discount: off, tax, total: round(subtotal - off + tax) };
}

export const signedWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
