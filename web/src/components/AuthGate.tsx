"use client";

import type { Session } from "@supabase/supabase-js";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { accountsLoginUrl, adoptLegacySession, authConfigured, ssoEnabled, supabase } from "@/lib/supabase";

const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext);

const MARKETING_PATHS = ["/welcome/", "/for/"];
const PUBLIC_PATHS = ["/login/", "/reset/", "/r/", ...MARKETING_PATHS];  // /r/: the page a customer's friend fills in

export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  // No signal and the saved sign-in couldn't be refreshed: open the app anyway (saved routes work offline).
  const [offline, setOffline] = useState(false);
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const matches = (p: string) => pathname.startsWith(p) || `${pathname}/` === p;
  const isPublic = PUBLIC_PATHS.some(matches);
  const isMarketing = MARKETING_PATHS.some(matches);

  useEffect(() => {
    // Never leave the app on "Loading…": if the saved session can't be read or refreshed (stale token,
    // network hiccup), drop it locally and fall through to sign-in.
    let settled = false;
    const finish = (s: Session | null) => {
      if (settled) return;
      settled = true;
      setSession(s);
      setReady(true);
    };
    const giveUp = () => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setOffline(true); // keep the saved sign-in; it refreshes when signal returns
        return finish(null);
      }
      // On /reset/ the page handles the link itself, so don't wipe what it may be setting up.
      if (!location.pathname.startsWith("/reset")) supabase.auth.signOut({ scope: "local" }).catch(() => {});
      finish(null);
    };
    const timer = setTimeout(() => !settled && giveUp(), 8000);
    let unsubscribe = () => {};
    let cancelled = false;
    // Move a pre-SSO session over first, so nothing decides "signed out" while that's happening.
    adoptLegacySession()
      .catch(() => {})
      .then(() => {
        if (cancelled) return;
        const { data } = supabase.auth.onAuthStateChange((event, s) => {
          setSession(s);
          if (event === "INITIAL_SESSION" || event === "SIGNED_IN") finish(s);
          if (event === "PASSWORD_RECOVERY") router.replace("/reset/");
        });
        unsubscribe = () => data.subscription.unsubscribe();
        return supabase.auth.getSession().then(({ data: d, error }) => (error ? giveUp() : finish(d.session)));
      })
      .catch(giveUp);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [router]);

  useEffect(() => {
    if (!ready || session || isPublic || offline) return;
    if (pathname === "/") router.replace("/welcome/");
    else if (ssoEnabled) location.assign(accountsLoginUrl(location.href)); // sign in at accounts.hsfinest.com, come back here
    else router.replace("/login/");
  }, [ready, session, isPublic, offline, router, pathname]);

  // Marketing pages render straight away (and into the static HTML, so search engines see them).
  // Sign-in and reset still wait: a reset link has to be checked before the page knows who you are.
  if (isMarketing) return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
  if (!authConfigured) {
    return <div className="page"><div className="notice error">Sign-in isn&apos;t configured for this site yet.</div></div>;
  }
  if (ready && !session && offline) {
    return (
      <SessionContext.Provider value={null}>
        <div className="notice info" style={{ margin: 0, borderRadius: 0 }}>You&apos;re offline. Saved routes still work; door visits sync when you&apos;re back online.</div>
        {children}
      </SessionContext.Provider>
    );
  }
  if (!ready || (!session && !isPublic)) {
    const waiting = pathname.startsWith("/reset") ? "Checking your reset link…" : "Loading…";
    return <div className="page"><p className="muted">{waiting}</p></div>;
  }
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
