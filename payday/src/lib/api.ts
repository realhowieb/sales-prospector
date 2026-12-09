import { accountsLoginUrl, ssoEnabled, supabase } from "./supabase";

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
  rule_id?: number | null;
  clawback_days?: number | null;
  deal_ref?: string | null;
  installed_on?: string | null;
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

export type PaydaySettings = { monthly_goal: number; tax_rate: number; late_alerts?: boolean | null };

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

// ---- Payout rules, scheduled payments, cash-flow timeline, paycheck audit -------------------------
export type PartKind = "percent" | "flat" | "share"; // share: % of the commission the rep enters
export type PartWhen = "signing" | "days_after" | "next_payday";
export type PayoutPart = { label: string; kind: PartKind; amount: number; when: PartWhen; days: number };
export type PaySchedule = { every: "weekly" | "biweekly" | "semimonthly" | "monthly"; anchor: string } | null;
export type PayoutRule = {
  id?: number; name: string; parts: PayoutPart[]; schedule: PaySchedule; clawback_days: number; is_default?: boolean;
  description?: string;
};

export type Payment = {
  sale_id: number; payout_id: number | null; customer: string; deal_ref: string; sold_on: string;
  label: string; amount: number; expected_on: string | null; status: Status; paid_on: string | null; late?: boolean;
};
export type Timeline = {
  cleared: { total: number; days: number; payments: Payment[] };
  landing: { total: number; late_total: number; next: { date: string; total: number; late: boolean; payments: Payment[] } | null;
    groups: { date: string; total: number; late: boolean; payments: Payment[] }[] };
  at_risk: { total: number; sales: { sale_id: number; customer: string; deal_ref: string; until: string; days_left: number;
    paid_at_risk: number; pending_at_risk: number }[] };
};
export type Audit = { start: string; end: string; rows: Payment[]; expected: number; received: number; missing: number; missing_count: number };
export type Payout = { id: number; sale_id: number; label: string; amount: number; expected_on: string | null; status: Status; paid_on: string | null };

/** The commission a rule gives for a sale amount (the server works out the dates). */
export const splitsCommission = (rule: PayoutRule | undefined) => !!rule?.parts.some((p) => p.kind === "share");
export const ruleTotal = (rule: PayoutRule | undefined, saleAmount: number) =>
  rule ? Math.round(rule.parts.reduce((t, p) => t + (p.kind === "percent" ? (saleAmount * p.amount) / 100 : p.amount), 0) * 100) / 100 : 0;

export function shiftDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

// ---- Jobs (Aftercare): from signed to installed and safe ---------------------------------------
export type JobStage = "cooling_off" | "sold" | "scheduled" | "on_hold" | "installed" | "safe" | "cancelled";
export const JOB_STAGE_LABEL: Record<JobStage, string> = {
  cooling_off: "Cooling-off", sold: "Needs scheduling", scheduled: "Scheduled", on_hold: "On hold",
  installed: "Installed", safe: "Safe", cancelled: "Cancelled",
};
export const OPEN_JOB_STAGES: JobStage[] = ["cooling_off", "sold", "scheduled", "on_hold", "installed"];
export type JobRisk = { code: string; text: string };
export type Job = {
  id: number; quote_id: number | null; payday_sale_id: number | null; prospect_id: string | null;
  customer_name: string; customer_phone: string | null; customer_email: string | null; address: string | null; product: string;
  signed_on: string; cancel_window_ends: string | null; install_on: string | null; installed_on: string | null;
  on_hold: boolean; held_at: string | null; cancelled_on: string | null; cancel_reason: string | null;
  status_code: string; status_seen_at: string | null; last_contact_at: string | null; customer_request_at: string | null;
  note: string; stage: JobStage; stage_label: string; risks: JobRisk[]; safe_on: string | null;
  commission: number | null; sale_status: Status | null; status_url: string;
  referral_ready: boolean; referrer_id?: number | null; referral_asked_at?: string | null;
  review_ready: boolean; review_asked_at?: string | null;
  trade?: string | null; trade_used: string; step_list: JobStep[] | null; next_step: string | null;
};
export type JobStep = { key: string; label: string; customer_label: string; done_on: string | null; done: boolean; after_install: boolean };
export type Trade = { key: string; label: string; steps: string[] };
export type JobReview = { url: string | null; message: string | null; asked_at: string | null };
export type JobReferral = { link: string; message: string; reward: string | null; active: boolean; friends: number; asked_at: string | null };
export type JobEvent = { id: number; kind: string; detail: Record<string, string>; at: string };
export type JobSettings = { cancel_business_days: number; unscheduled_days: number; hold_days: number; email_alerts: boolean; review_url?: string; trade?: string };
export type JobBoard = {
  jobs: Job[]; counts: Record<JobStage, number>; at_risk: { jobs: number; commission: number }; open: number;
  installs_this_week: number; referral_ready: number; review_ready: number; settings: JobSettings; cancel_reasons: string[]; free_open_jobs: number | null;
  trades?: Trade[];
};
export type PublicJob = {
  customer_first_name: string; product: string; signed_on: string; install_on: string | null; installed_on: string | null;
  cancelled: boolean; on_hold: boolean; steps: { label: string; done: boolean }[]; company: string; rep: string; rep_phone: string;
};

/** "2026-12-08T17:00:00Z" -> "Dec 8" in the viewer's time zone. */
export function dayOf(ts: string | null | undefined): string {
  return ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
}
