"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/AuthGate";
import { api } from "./api";

export const PLAN_NAME = "HS Finest Sales Pro";
export const PRICES = { month: 29, year: 290 };
export const FREE_SALES = 15;

export type Me = { plan: "pro" | "free"; plan_source: "personal" | "team" | null; trial_days?: number; limits: { payday_sales_per_month?: number } | null };

/** The signed-in person's plan, from the server (it knows about team plans as well as personal ones). */
export function usePlan() {
  const session = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const uid = session?.user.id;
  useEffect(() => {
    if (!uid) return;
    let live = true;
    api<Me>("/v1/me").then((m) => live && setMe(m)).catch(() => {});
    return () => { live = false; };
  }, [uid]);
  return { me, pro: me?.plan === "pro", team: me?.plan_source === "team", trialDays: me?.trial_days ?? 0, loaded: me !== null };
}
