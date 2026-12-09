import { accountsLoginUrl, ssoEnabled, supabase } from "./supabase";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");
export const FIRSTKNOCK_URL = (process.env.NEXT_PUBLIC_FIRSTKNOCK_URL ?? "https://firstknock.hsfinest.com").replace(/\/$/, "");
export const PAYDAY_URL = (process.env.NEXT_PUBLIC_PAYDAY_URL ?? "https://payday.hsfinest.com").replace(/\/$/, "");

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
    throw new ApiError(0, "Couldn't reach the Crew server. Check your connection and try again.");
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

export type Metric = "doors" | "closes" | "leads_worked" | "leads_added" | "commission";
export const METRIC_LABEL: Record<Metric, string> = {
  doors: "Doors knocked",
  closes: "Closes",
  leads_worked: "Leads worked",
  leads_added: "Leads added",
  commission: "Commission",
};
export type Period = "today" | "week" | "month";
export const PERIOD_LABEL: Record<Period, string> = { today: "Today", week: "This week", month: "This month" };

export type Member = { user_id: string; email?: string; display_name: string; role: "manager" | "rep"; territory: string; joined_at: string };
export type CrewView =
  | { team: null }
  | {
      team: { id: string; name: string; join_code?: string };
      me: { user_id: string; role: "manager" | "rep"; display_name: string; territory: string };
      members: Member[];
      metrics: Record<Metric, string>;
      plan?: TeamPlan;
    };
export type TeamPlan = {
  name: string; paid: boolean; reps: number; free_reps: number; seat_price: number;
  // managers only
  status?: string; seats?: number; renews_at?: string | null; has_billing?: boolean;
};
export const SALES_PRO = "HS Finest Sales Pro";
export const TEAM_PLAN = "HS Finest Sales Team";
export type TeamView = Exclude<CrewView, { team: null }>;

export type Row = {
  user_id: string; name: string; role: string; territory: string; rank: number;
  doors: number; leads_added: number; leads_worked: number; closes: number; commission?: number;
};
export type Board = { period: Period; start: string; end: string; metric: Metric; rows: Row[]; totals: Partial<Record<Metric, number>> };

export type TeamJob = {
  id: number; rep: string; rep_id: string; customer_name: string; product: string; stage: string; stage_label: string;
  next_step: string | null; risks: string[]; commission: number | null; signed_on: string | null; install_on: string | null;
  days_since_signed: number | null;
};
export type TeamJobRep = {
  user_id: string; name: string; open: number; at_risk: number; at_risk_commission: number; signed: number; cancelled: number;
  installed: number; cancel_rate: number | null; avg_days_to_install: number | null;
};
export type TeamJobs = {
  window_days: number; since: string;
  totals: { open: number; at_risk: number; at_risk_commission: number; signed: number; cancelled: number;
            cancel_rate: number | null; avg_days_to_install: number | null; tracking: number };
  reps: TeamJobRep[]; at_risk: TeamJob[]; cancel_reasons: { reason: string; count: number }[];
};

export type Contest = {
  id: number; title: string; metric: Metric; starts_on: string; ends_on: string; prize: string;
  status?: "upcoming" | "live" | "ended";
  standings?: { rank: number; name: string; user_id: string; value: number | null }[];
};

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const fmt = (metric: Metric, v: number | null | undefined) =>
  v == null ? "—" : metric === "commission" ? usd.format(v) : String(v);

export function day(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function today(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const medal = (rank: number) => (rank === 1 ? "🥇" : rank === 2 ? "🥈" : rank === 3 ? "🥉" : String(rank));
