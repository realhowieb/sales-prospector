"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** FirstKnock opens on Today: the feed of businesses opening, moving and building out. Trigger Leads is at /leads/. */
export default function Home() {
  const router = useRouter();
  useEffect(() => {
    router.replace(`/today/${location.search}${location.hash}`);
  }, [router]);
  return <p className="muted" style={{ padding: 24 }}>Opening Today…</p>;
}
