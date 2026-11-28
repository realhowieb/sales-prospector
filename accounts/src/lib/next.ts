/**
 * Where to send someone after they sign in, sign out or confirm their email.
 *
 * Only HS Finest sites (hsfinest.com and its subdomains, over https), localhost for development,
 * and paths on this site are allowed, so a link can't use accounts.hsfinest.com to bounce people
 * to someone else's site.
 */
export function safeNext(raw: string | null | undefined, fallback = "/"): string {
  if (!raw) return fallback;
  if (raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\")) return raw;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (u.protocol === "https:" && (host === "hsfinest.com" || host.endsWith(".hsfinest.com"))) return u.toString();
    if (u.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) return u.toString();
  } catch {}
  return fallback;
}

export function nextFromLocation(fallback = "/"): string {
  return safeNext(new URLSearchParams(location.search).get("next"), fallback);
}

/** Leave this site (full page load) or move within it. */
export function go(to: string) {
  location.assign(to);
}

export function loginUrl(next: string): string {
  return `/login/?next=${encodeURIComponent(next)}`;
}
