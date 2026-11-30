"use client";

import { useEffect } from "react";
import { Loading } from "@/lib/logo";
import { go, loginUrl } from "@/lib/next";
import { useSession } from "@/lib/useSession";

// TollGuard's dashboard runs on the person's own computer (tollguard.py DASHBOARD_PORT).
// ?connect=hsf makes it show the "Connect your HSF account" box at the top.
const DASHBOARD = "http://localhost:8517/?connect=hsf";

/**
 * TollGuard is a desktop app, so a website can't sign it in: the sign-in has to start in TollGuard
 * (it holds the PKCE secret). This page opens TollGuard's dashboard, which starts it.
 */
export default function TollGuard() {
  const session = useSession();

  useEffect(() => {
    if (session === null) go(loginUrl("/tollguard/"));
  }, [session]);

  if (!session) return <Loading label="Loading" />;
  return (
    <>
      <h1>Connect TollGuard</h1>
      <p className="muted">TollGuard runs on your computer, so you connect it from there.</p>
      <div className="panel">
        <a className="button" href={DASHBOARD} target="_blank" rel="noopener">Open TollGuard</a>
        <p style={{ margin: 0 }}>
          In TollGuard, click <b>Sign in with HS Finest</b>. Your browser comes back here to confirm, and
          TollGuard is connected to <b>{session.user.email}</b>.
        </p>
      </div>
      <div className="panel">
        <h2 style={{ margin: 0, fontSize: "1.05rem" }}>TollGuard didn&apos;t open?</h2>
        <p style={{ margin: 0 }}>It only opens on the computer where TollGuard is installed, and TollGuard has to be running. Start it, then click Open TollGuard again:</p>
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          <li>Mac: open <b>TollGuard</b> from Launchpad or Spotlight.</li>
          <li>Any computer: in the TollGuard folder, run <code>python tollguard.py --dashboard</code></li>
        </ul>
        <p style={{ margin: 0 }}>
          Or skip the dashboard: run <code>python tollguard.py --login</code>.
        </p>
      </div>
      <p><a href="/">Back to your account</a></p>
    </>
  );
}
