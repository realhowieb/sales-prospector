"use client";

import { useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { go, loginUrl, nextFromLocation } from "@/lib/next";
import { Loading } from "@/lib/logo";

/**
 * Sign out of every HS Finest app. By default this also ends sessions on other devices;
 * ?scope=local only signs out this browser (used by "Use a different account").
 */
export default function Logout() {
  useEffect(() => {
    const next = nextFromLocation("");
    const scope = new URLSearchParams(location.search).get("scope") === "local" ? "local" : "global";
    supabase.auth
      .signOut({ scope })
      .catch(() => supabase.auth.signOut({ scope: "local" }))
      .finally(() => go(next || loginUrl("/")));
  }, []);
  return <Loading label="Signing you out" />;
}
