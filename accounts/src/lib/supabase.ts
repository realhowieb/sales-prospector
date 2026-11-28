import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
// ".hsfinest.com" in production: the sign-in cookie is then shared with firstknock.hsfinest.com,
// which is what makes one sign-in work everywhere. Blank on localhost.
const domain = process.env.NEXT_PUBLIC_COOKIE_DOMAIN || undefined;

export const authConfigured = Boolean(url && anon);

// Must match FirstKnock's client exactly (cookie name, domain, path), or the two sites won't see
// the same session.
export const supabase: SupabaseClient = createBrowserClient(url || "https://not-configured.invalid", anon || "missing", {
  cookieOptions: { domain, path: "/", sameSite: "lax", secure: typeof location !== "undefined" && location.protocol === "https:" },
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});
