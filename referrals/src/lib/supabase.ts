import { createBrowserClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/**
 * HS Finest single sign-on. When NEXT_PUBLIC_ACCOUNTS_URL is set (https://accounts.hsfinest.com),
 * sign-in, sign-up and password resets happen there, and the session lives in a cookie shared
 * across *.hsfinest.com (NEXT_PUBLIC_COOKIE_DOMAIN), so signing in once signs you in here too (Referrals shares the session with FirstKnock and accounts.hsfinest.com).
 * Referrals has no sign-in pages of its own, so it needs NEXT_PUBLIC_ACCOUNTS_URL set.
 */
export const ACCOUNTS_URL = (process.env.NEXT_PUBLIC_ACCOUNTS_URL ?? "").replace(/\/$/, "");
export const ssoEnabled = Boolean(ACCOUNTS_URL);
const cookieDomain = process.env.NEXT_PUBLIC_COOKIE_DOMAIN || undefined;

export const authConfigured = Boolean(url && anon);

const projectUrl = url || "https://not-configured.invalid";
const projectKey = anon || "missing";

function makeClient(): SupabaseClient {
  return ssoEnabled
  ? // Must match accounts.hsfinest.com's client exactly (cookie name, domain, path).
    createBrowserClient(projectUrl, projectKey, {
      cookieOptions: {
        domain: cookieDomain,
        path: "/",
        sameSite: "lax",
        secure: typeof location !== "undefined" && location.protocol === "https:",
      },
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : createClient(projectUrl, projectKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
}

// The build copies this module into several bundles (the layout and each page). Keep ONE client per
// page on globalThis: separate clients each hold their own idea of the session, so one can decide
// "signed out" while another is still signing in. detectSessionInUrl lets the reset-password link
// sign the user in on /reset.
const g = globalThis as typeof globalThis & { __referralsSupabase?: SupabaseClient };
export const supabase: SupabaseClient = typeof window === "undefined" ? makeClient() : (g.__referralsSupabase ??= makeClient());

/** Where to send someone to sign in (or sign up) and come back to `returnTo`. */
export function accountsLoginUrl(returnTo: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ app: "referrals", next: returnTo, ...extra });
  return `${ACCOUNTS_URL}/login/?${q}`;
}

/** Sign out of every HS Finest app, then land on `returnTo`. */
export function accountsLogoutUrl(returnTo: string): string {
  return `${ACCOUNTS_URL}/logout/?next=${encodeURIComponent(returnTo)}`;
}

/**
 * People signed in before SSO have their session in this browser's localStorage, not in the shared
 * cookie. Move it over once so they stay signed in. Safe to call on every load.
 */
export function adoptLegacySession(): Promise<void> {
  // One run per page load, kept on the page itself: this module can be loaded twice (more than one
  // bundle includes it) and the sign-in gate can set up twice, and a second caller must wait for the
  // same hand-over instead of seeing "no session" halfway through it.
  const w = globalThis as typeof globalThis & { __referralsAdoption?: Promise<void> };
  w.__referralsAdoption ??= adopt();
  return w.__referralsAdoption;
}

async function adopt(): Promise<void> {
  if (!ssoEnabled || !authConfigured || typeof localStorage === "undefined") return;
  const key = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
  const raw = localStorage.getItem(key);
  if (!raw) return;
  let tokens: { access_token?: string; refresh_token?: string };
  try {
    const old = JSON.parse(raw) as typeof tokens & { currentSession?: typeof tokens };
    tokens = old.currentSession ?? old;
  } catch {
    localStorage.removeItem(key); // unreadable: nothing to keep
    return;
  }
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session && tokens.access_token && tokens.refresh_token) {
      // An error here means the old sign-in has expired or was revoked: drop it, they sign in again.
      await supabase.auth.setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token });
    }
    localStorage.removeItem(key);
  } catch {
    // Offline, or they left the page mid-way: keep the old session and try again next time.
  }
}
