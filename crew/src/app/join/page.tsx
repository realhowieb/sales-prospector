"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useSession } from "@/components/AuthGate";
import Onboard from "@/components/Onboard";
import { useCrew } from "@/lib/useCrew";
import { accountsLoginUrl, ssoEnabled } from "@/lib/supabase";

function Joining({ code }: { code: string }) {
  const router = useRouter();
  const { view, error } = useCrew();
  useEffect(() => { if (view?.team) router.replace("/"); }, [view, router]);
  if (error) return <div className="page"><div className="notice error">{error}</div></div>;
  if (!view) return <div className="page"><p className="muted">Loading…</p></div>;
  if (view.team) return <div className="page"><p className="muted">You&apos;re already on {view.team.name}. Opening your leaderboard…</p></div>;
  return <Onboard initialCode={code} onDone={() => router.replace("/")} />;
}

/** Invite link: crew.hsfinest.com/join/?code=XXXXXXXX */
export default function Join() {
  const session = useSession();
  const [code, setCode] = useState("");
  useEffect(() => { setCode(new URLSearchParams(location.search).get("code") ?? ""); }, []);
  if (session) return <Joining code={code} />;
  return (
    <div className="auth">
      <div className="panel" style={{ textAlign: "center" }}>
        <h1>🏆 You&apos;re invited to a Crew</h1>
        <p className="muted">Sign in or create your free HS Finest account to join your team&apos;s leaderboard.</p>
        {code && <p className="code">{code}</p>}
        <button disabled={!ssoEnabled} onClick={() => location.assign(accountsLoginUrl(location.href, { signup: "1" }))}>Sign in to join</button>
      </div>
    </div>
  );
}
