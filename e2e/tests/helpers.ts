import type { BrowserContext, Page, Route } from "@playwright/test";

export const FIRSTKNOCK = "http://localhost:4401";
export const PAYDAY = "http://localhost:4402";
export const CREW = "http://localhost:4403";
export const MILES = "http://localhost:4404";
export const REFERRALS = "http://localhost:4405";
export const BOOKED = "http://localhost:4406";
export const CLOSER = "http://localhost:4407";
const API = "http://localhost:8000";

/** Sign the browser in as a test rep, the way Supabase stores a session (cookie for HS Finest sign-in, localStorage otherwise). */
export async function signIn(context: BrowserContext, opts: { id?: string; email?: string; pro?: boolean; onboarded?: boolean } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const user = { id: opts.id ?? "rep-1", email: opts.email ?? "rep@example.com", aud: "authenticated",
    app_metadata: opts.pro ? { plan: "pro" } : {}, user_metadata: opts.onboarded === false ? {} : { onboarded: true } };
  const session = { access_token: "e2e.token.x", refresh_token: "r", expires_at: now + 3600, expires_in: 3600, token_type: "bearer", user };
  const value = "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
  await context.addCookies([{ name: "sb-e2e-auth-token", value, domain: "localhost", path: "/" }]);
  await context.addInitScript((s) => localStorage.setItem("sb-e2e-auth-token", JSON.stringify(s)), session);
  await context.route("https://e2e.supabase.co/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
  return user;
}

export type Call = { method: string; path: string; body: unknown };
type Handler = (call: Call, route: Route) => unknown | Promise<unknown>;

/**
 * A fake API. `handlers` maps "METHOD /path" (path without the query; a trailing * matches a prefix)
 * to a function returning the JSON body, or fail(status, detail) for an error. Every call is recorded.
 */
export async function fakeApi(page: Page, handlers: Record<string, Handler>) {
  const calls: Call[] = [];
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const call: Call = { method: req.method(), path: url.pathname, body: req.postData() ? JSON.parse(req.postData()!) : null };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    calls.push(call);
    const key = Object.keys(handlers).find((k) => {
      const [m, p] = k.split(" ");
      return m === call.method && (p.endsWith("*") ? call.path.startsWith(p.slice(0, -1)) : p === call.path);
    });
    if (!key) return route.fulfill({ status: 404, headers: cors, contentType: "application/json", body: JSON.stringify({ detail: "Not Found" }) });
    const out = await handlers[key](call, route);
    const err = out instanceof Failure ? out : null;
    await route.fulfill({ status: err?.status ?? 200, headers: cors, contentType: "application/json", body: JSON.stringify(err ? { detail: err.detail } : out) });
  });
  return calls;
}

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

class Failure {
  constructor(public status: number, public detail: string) {}
}

/** An error reply from the fake API, shaped like FastAPI's: { detail }. */
export const fail = (status: number, detail: string) => new Failure(status, detail);
