"use client";

import type { Session } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { supabase } from "./supabase";

/** undefined while loading, then the session or null. Never hangs: gives up after 8 seconds. */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    let settled = false;
    const finish = (s: Session | null) => {
      settled = true;
      setSession(s);
    };
    supabase.auth.getSession().then(({ data }) => finish(data.session)).catch(() => finish(null));
    const timer = setTimeout(() => !settled && finish(null), 8000);
    const { data } = supabase.auth.onAuthStateChange((_event, s) => finish(s));
    return () => {
      clearTimeout(timer);
      data.subscription.unsubscribe();
    };
  }, []);
  return session;
}
