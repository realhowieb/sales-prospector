"use client";

import type { OAuthGrant } from "@supabase/supabase-js";
import { useCallback, useEffect, useState } from "react";
import { authConfigured, supabase } from "@/lib/supabase";
import { go, loginUrl, nextFromLocation } from "@/lib/next";
import { useSession } from "@/lib/useSession";
import YourData from "./YourData";

type App = {
  key: "scanner" | "firstknock" | "payday" | "crew" | "tollguard";
  name: string;
  /** The OAuth client's name in Supabase, for apps that connect through the OAuth server. */
  client?: string;
  pitch: string;
  href: string;
  action: string;
};

const APPS: App[] = [
  { key: "scanner", name: "Stock Scanner", client: "Stock Scanner", pitch: "Daily ranked scans, custom scans, watchlists and alerts.",
    href: "https://app.hsfinest.com/today", action: "Open Stock Scanner" },
  { key: "firstknock", name: "FirstKnock", pitch: "Find new business customers and keep them in your pipeline.",
    href: "https://firstknock.hsfinest.com", action: "Open FirstKnock" },
  { key: "payday", name: "Payday", pitch: "Track every commission from close to check, your goal and your tax money.",
    href: "https://payday.hsfinest.com", action: "Open Payday" },
  { key: "crew", name: "Crew", pitch: "Team leaderboards, contests and territories for sales managers and their reps.",
    href: "https://crew.hsfinest.com", action: "Open Crew" },
  { key: "tollguard", name: "TollGuard", client: "TollGuard", pitch: "Keep tolls, tickets and rental charges from turning into penalties.",
    href: "/tollguard/", action: "Connect TollGuard" },
];

function AppIcon({ app }: { app: App["key"] }) {
  const path = {
    scanner: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
    firstknock: <><path d="M3 21h18" /><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17" /><path d="M14 12h.01" /></>,
    crew: <><path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0V4z" /><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4" /></>,
    payday: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>,
    tollguard: <><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></>,
  }[app];
  return (
    <span className={`app-icon ${app}`} aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{path}</svg>
    </span>
  );
}

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
const month = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "");

export default function Home() {
  const session = useSession();
  const [linkNote, setLinkNote] = useState("");
  const [grants, setGrants] = useState<OAuthGrant[] | null>(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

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

  const loadGrants = useCallback(() => {
    supabase.auth.oauth.listGrants().then(({ data }) => setGrants(data ?? [])).catch(() => setGrants([]));
  }, []);
  useEffect(() => {
    if (session) loadGrants();
  }, [session, loadGrants]);

  async function disconnect(grant: OAuthGrant) {
    if (!confirm(`Disconnect ${grant.client.name}? It will be signed out and ask you to approve it again next time.`)) return;
    setBusy(grant.client.id);
    setNote(null);
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId: grant.client.id });
    setBusy("");
    setNote(error ? { kind: "error", text: error.message } : { kind: "ok", text: `${grant.client.name} is disconnected.` });
    loadGrants();
  }

  if (!authConfigured) return <div className="notice error">Sign-in isn&apos;t configured for this site yet.</div>;
  if (session === undefined) return <p className="muted">Loading…</p>;
  if (!session) {
    return (
      <div>
        <h1>HS Finest account</h1>
        {linkNote && <div className="notice ok">{linkNote}</div>}
        <p style={{ marginTop: 16 }}><a className="button" href={loginUrl(nextFromLocation("/"))}>Sign in</a></p>
      </div>
    );
  }

  const email = session.user.email ?? "";
  const grantFor = (app: App) => grants?.find((g) => g.client.name.toLowerCase() === app.client?.toLowerCase());

  return (
    <div className="account">
      <section className="profile" aria-label="Your account">
        <span className="avatar" aria-hidden="true">{(email[0] || "?").toUpperCase()}</span>
        <div>
          <h1>Your HS Finest account</h1>
          <p className="muted" style={{ margin: 0 }}>
            <b className="email">{email}</b>
            {session.user.created_at && <> · Member since {month(session.user.created_at)}</>}
          </p>
        </div>
      </section>

      <section aria-labelledby="apps-h">
        <div className="section-head">
          <h2 id="apps-h">Your apps</h2>
          <p className="muted">One account for all of them.</p>
        </div>
        <ul className="app-grid">
          {APPS.map((app) => {
            const grant = grantFor(app);
            const status = app.key === "firstknock" || app.key === "payday" || app.key === "crew"
              ? { on: true, text: "Uses this sign-in" }
              : grant ? { on: true, text: `Connected ${day(grant.granted_at)}` }
              : grants === null ? { on: false, text: "Checking…" }
              : { on: false, text: "Not connected yet" };
            const label = app.key === "tollguard" && grant ? "TollGuard help" : app.action;
            return (
              <li key={app.key} className={`app-card ${app.key}`}>
                <AppIcon app={app.key} />
                <div className="app-body">
                  <h3>{app.name}</h3>
                  <p className="muted">{app.pitch}</p>
                </div>
                <p className={`status${status.on ? " on" : ""}`}><span className="dot" aria-hidden="true" />{status.text}</p>
                <a className={`button${app.key === "tollguard" && grant ? " ghost" : ""}`} href={app.href}>{label}</a>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel security" aria-labelledby="sec-h">
        <h2 id="sec-h">Security</h2>
        <div className="sec-row">
          <div>
            <h3>Password</h3>
            <p className="muted">The password for every HS Finest app.</p>
          </div>
          <a className="button ghost" href="/reset/">Change password</a>
        </div>
        <div className="sec-row">
          <div className="grow">
            <h3>Connected apps</h3>
            <p className="muted">Apps you&apos;ve approved to sign in with this account.</p>
            {grants && grants.length > 0 && (
              <ul className="grants">
                {grants.map((g) => (
                  <li key={g.client.id}>
                    <span><b>{g.client.name}</b> <span className="muted">· since {day(g.granted_at)}</span></span>
                    <button type="button" className="ghost small" disabled={busy === g.client.id} onClick={() => disconnect(g)}>
                      {busy === g.client.id ? "Disconnecting…" : "Disconnect"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {grants && grants.length === 0 && <p className="muted none">None yet.</p>}
          </div>
        </div>
        <div className="sec-row">
          <div>
            <h3>Sign out everywhere</h3>
            <p className="muted">Signs this account out of HS Finest and FirstKnock on every device. Stock Scanner and TollGuard stay
              signed in until you sign out there, or disconnect them above.</p>
          </div>
          <a className="button danger" href="/logout/">Sign out everywhere</a>
        </div>
        {note && <div className={`notice ${note.kind}`} role="status">{note.text}</div>}
      </section>

      <YourData />
    </div>
  );
}
