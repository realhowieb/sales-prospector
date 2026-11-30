"use client";

import type { Session } from "@supabase/supabase-js";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { accountsLoginUrl, authConfigured, ssoEnabled, supabase } from "@/lib/supabase";

const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext);

const PUBLIC_PATHS = ["/welcome/", "/r/"];  // /r/: the page a customer's friend fills in

/** Referrals signs in only through HS Finest accounts (accounts.hsfinest.com); the session cookie is shared. */
export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p) || `${pathname}/` === p);

  useEffect(() => {
    let settled = false;
    const finish = (s: Session | null) => {
      if (settled) return;
      settled = true;
      setSession(s);
      setReady(true);
    };
    // Never stay on "Loading…": an unreadable or expired session falls through to sign-in.
    const timer = setTimeout(() => finish(null), 8000);
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "INITIAL_SESSION" || event === "SIGNED_IN") finish(s);
    });
    supabase.auth.getSession().then(({ data: d, error }) => finish(error ? null : d.session)).catch(() => finish(null));
    return () => {
      clearTimeout(timer);
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!ready || session || isPublic) return;
    if (pathname === "/") router.replace("/welcome/");
    else if (ssoEnabled) location.assign(accountsLoginUrl(location.href));
    else router.replace("/welcome/");
  }, [ready, session, isPublic, router, pathname]);

  if (isPublic) return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
  if (!authConfigured || !ssoEnabled) {
    return <div className="page"><div className="notice error">Sign-in isn&apos;t configured for this site yet.</div></div>;
  }
  if (!ready || !session) return <div className="page"><p className="muted">Loading…</p></div>;
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
