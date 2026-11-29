import { supabase } from "./supabase";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");
export const FIRSTKNOCK_URL = (process.env.NEXT_PUBLIC_FIRSTKNOCK_URL ?? "https://firstknock.hsfinest.com").replace(/\/$/, "");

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
    throw new ApiError(0, "Couldn't reach the Payday server. Check your connection and try again.");
  }
  if (res.status === 401 && !opts.retried) {
    // The saved sign-in expired just before this request: renew it once and try again, instead of
    // showing "Your session expired" while a fresh sign-in is a moment away.
    const { data: fresh } = await supabase.auth.refreshSession();
    if (fresh.session) return api<T>(path, { ...opts, retried: true });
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

export type Status = "pending" | "paid" | "clawed_back" | "cancelled";

export const STATUS_LABEL: Record<Status, string> = {
  pending: "Waiting on pay",
  paid: "Paid",
  clawed_back: "Clawed back",
  cancelled: "Cancelled",
};

export type Sale = {
  id: number;
  sold_on: string;
  customer: string;
  product: string;
  sale_amount: number;
  commission: number;
  status: Status;
  expected_pay_date: string | null;
  paid_on: string | null;
  prospect_id: string | null;
  note: string;
};

export type SaleInput = Omit<Sale, "id" | "prospect_id"> & { prospect_id?: string | null };

export type Summary = {
  month: string;
  earned: number;
  closes: number;
  paid: number;
  clawed_back: number;
  owed: number;
  overdue_count: number;
  upcoming: { id: number; customer: string; commission: number; expected_pay_date: string }[];
  goal: number;
  goal_remaining: number;
  goal_pct: number | null;
  avg_commission: number;
  closes_to_goal: number | null;
  forecast: number;
  tax_rate: number;
  tax_set_aside: number;
  ytd_paid: number;
  ytd_tax_set_aside: number;
  history: { month: string; earned: number }[];
};

export type PaydaySettings = { monthly_goal: number; tax_rate: number };

export type WonDeal = { prospect_id: string; name: string; category: string; outcome: string };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = (n: number | null | undefined) => usd.format(n ?? 0);
export const moneyExact = (n: number | null | undefined) => usdCents.format(n ?? 0);

/** "2026-11-30" -> "Nov 30", read as a calendar date (no time-zone shift). */
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
