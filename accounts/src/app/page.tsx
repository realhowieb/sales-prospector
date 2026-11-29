"use client";

import { useEffect, useState } from "react";
import { authConfigured } from "@/lib/supabase";
import { go, loginUrl, nextFromLocation } from "@/lib/next";
import { useSession } from "@/lib/useSession";

const APPS = [
  { name: "Stock Scanner", href: "https://app.hsfinest.com/today", note: "Scan the market" },
  { name: "FirstKnock", href: "https://firstknock.hsfinest.com", note: "Find new customers" },
  { name: "TollGuard", href: "/tollguard/", note: "Connect TollGuard" },
];

export default function Home() {
  const session = useSession();
  const [linkNote, setLinkNote] = useState("");

  useEffect(() => {
    // Back from an email link (sign-up confirmation). Supabase puts errors in the URL.
    const q = new URLSearchParams(`${location.search.replace(/^\?/, "")}&${location.hash.replace(/^#/, "")}`);
    if (q.get("error_code") === "otp_expired") setLinkNote("That link has expired or was already used. Sign in, or ask for a new one.");
    else if (q.get("error_description")) setLinkNote(q.get("error_description")!.replace(/\+/g, " "));
    else if (q.has("code")) setLinkNote("Your email is confirmed. Sign in to continue.");
  }, []);

  useEffect(() => {
    if (session === undefined) return;
    const next = nextFromLocation("");
    if (session && next) go(next);
    else if (!session && !linkNote) go(loginUrl(next || "/"));
  }, [session, linkNote]);

  if (!authConfigured) return <div className="notice error">Sign-in isn&apos;t configured for this site yet.</div>;
  if (session === undefined) return <p className="muted">Loading…</p>;
  if (!session) {
    return (
      <>
        <h1>HS Finest account</h1>
        {linkNote && <div className="notice ok">{linkNote}</div>}
        <p style={{ marginTop: 16 }}><a className="button" href={loginUrl(nextFromLocation("/"))}>Sign in</a></p>
      </>
    );
  }
  return (
    <>
      <h1>Your HS Finest account</h1>
      <p className="muted">Signed in as <b>{session.user.email}</b></p>
      <div className="panel">
        <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Your apps</h2>
        <p className="muted" style={{ margin: 0 }}>One sign-in works for each of them.</p>
        <ul className="apps">
          {APPS.map((a) => (
            <li key={a.name}>
              {a.href ? (
                <a href={a.href}><b>{a.name}</b><span className="muted">{a.note}</span></a>
              ) : (
                <div className="app-static"><b>{a.name}</b><span className="muted">{a.note}</span></div>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="panel">
        <div className="row">
          <a className="button ghost" href="/reset/">Change password</a>
          <a className="button ghost" href="/logout/">Sign out everywhere</a>
        </div>
      </div>
    </>
  );
}
