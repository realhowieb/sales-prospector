import { createBrowserClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/**
 * HS Finest single sign-on. When NEXT_PUBLIC_ACCOUNTS_URL is set (https://accounts.hsfinest.com),
 * sign-in, sign-up and password resets happen there, and the session lives in a cookie shared
 * across *.hsfinest.com (NEXT_PUBLIC_COOKIE_DOMAIN), so signing in once signs you in here too.
 * Leave it unset (local dev, or to roll back) and FirstKnock uses its own sign-in pages as before.
 */
export const ACCOUNTS_URL = (process.env.NEXT_PUBLIC_ACCOUNTS_URL ?? "").replace(/\/$/, "");
export const ssoEnabled = Boolean(ACCOUNTS_URL);
const cookieDomain = process.env.NEXT_PUBLIC_COOKIE_DOMAIN || undefined;

export const authConfigured = Boolean(url && anon);

const projectUrl = url || "https://not-configured.invalid";
const projectKey = anon || "missing";

// detectSessionInUrl lets the reset-password link sign the user in on /reset.
export const supabase: SupabaseClient = ssoEnabled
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

/** Where to send someone to sign in (or sign up) and come back to `returnTo`. */
export function accountsLoginUrl(returnTo: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ app: "firstknock", next: returnTo, ...extra });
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
export async function adoptLegacySession(): Promise<void> {
  if (!ssoEnabled || !authConfigured || typeof localStorage === "undefined") return;
  let key = "";
  try {
    key = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
    const raw = localStorage.getItem(key);
    if (!raw) return;
    localStorage.removeItem(key);
    const { data } = await supabase.auth.getSession();
    if (data.session) return; // already signed in through accounts.hsfinest.com
    const old = JSON.parse(raw) as { access_token?: string; refresh_token?: string; currentSession?: { access_token?: string; refresh_token?: string } };
    const s = old.currentSession ?? old;
    if (s.access_token && s.refresh_token) {
      await supabase.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
    }
  } catch {
    if (key) localStorage.removeItem(key);
  }
}
