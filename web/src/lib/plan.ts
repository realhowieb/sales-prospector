"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/AuthGate";
import { api } from "./api";
import { FREE_LIMITS, PLAN_NAME, PRICES } from "./planData";

export { FREE_LIMITS, PLAN_NAME, PRICES };

type Me = { plan: string; plan_source: "personal" | "team" | null; trial_days?: number };

/**
 * HS Finest Sales Pro if the account's app_metadata says so (set by the Stripe webhook), or if the
 * server says the person is on a paid Crew team (that isn't in app_metadata, so ask /v1/me once).
 */
export function usePlan() {
  const session = useSession();
  const meta = (session?.user.app_metadata ?? {}) as { plan?: string; plan_status?: string };
  const personal = (meta.plan === "pro" || meta.plan === "admin") && ["active", "trialing", "past_due", undefined].includes(meta.plan_status);
  const [server, setServer] = useState<Me | null>(null);
  const uid = session?.user.id;
  useEffect(() => {
    if (!uid || personal) return;
    const g = globalThis as typeof globalThis & { __fkMe?: { uid: string; p: Promise<Me | null> } };
    if (g.__fkMe?.uid !== uid) g.__fkMe = { uid, p: api<Me>("/v1/me").catch(() => null) };
    let live = true;
    g.__fkMe.p.then((m) => live && setServer(m));
    return () => { live = false; };
  }, [uid, personal]);
  const team = !personal && server?.plan === "pro" && server.plan_source === "team";
  // A free trial is offered only to someone who has never subscribed (the server decides).
  const trialDays = !personal && !team ? server?.trial_days ?? 0 : 0;
  return { pro: personal || team, team, trialDays, status: meta.plan_status ?? (personal || team ? "active" : "free") };
}
