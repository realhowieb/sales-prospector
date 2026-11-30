"use client";

import type { OAuthAuthorizationDetails } from "@supabase/supabase-js";
import { Loading } from "@/lib/logo";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { go, loginUrl } from "@/lib/next";
import { useSession } from "@/lib/useSession";

/**
 * Supabase Auth's OAuth 2.1 server sends apps that sign in with HS Finest (TollGuard, later Stock
 * Scanner) here as /oauth/consent/?authorization_id=… . Set this page as the "Authorization path"
 * in the Supabase dashboard; the project's Site URL must be https://accounts.hsfinest.com.
 */
const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm who you are",
  email: "See your email address",
  profile: "See your name and profile picture",
  phone: "See your phone number",
};

export default function Consent() {
  const session = useSession();
  const [details, setDetails] = useState<OAuthAuthorizationDetails | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session === undefined) return;
    const id = new URLSearchParams(location.search).get("authorization_id");
    if (!id) return setError("This sign-in link is incomplete. Start again from the app.");
    if (!session) return go(loginUrl(`${location.pathname}${location.search}`));
    supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error: err }) => {
      if (err || !data) return setError(err?.message || "This sign-in request has expired. Start again from the app.");
      if ("redirect_url" in data) return go(data.redirect_url); // already approved before
      setDetails(data);
    });
  }, [session]);

  async function decide(approve: boolean) {
    if (!details) return;
    setBusy(true);
    const { data, error: err } = approve
      ? await supabase.auth.oauth.approveAuthorization(details.authorization_id, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(details.authorization_id, { skipBrowserRedirect: true });
    if (err || !data) {
      setBusy(false);
      return setError(err?.message || "Something went wrong. Start again from the app.");
    }
    go(data.redirect_url);
  }

  if (error) {
    return (
      <>
        <h1>Sign-in didn&apos;t work</h1>
        <div className="panel"><div className="notice error">{error}</div></div>
      </>
    );
  }
  if (!details) return <Loading label="Loading" />;

  const scopes = details.scope.split(/\s+/).filter(Boolean);
  const local = details.redirect_uri.startsWith("http://127.0.0.1") || details.redirect_uri.startsWith("http://localhost");
  return (
    <>
      <div className="client">
        {details.client.logo_uri && <img src={details.client.logo_uri} alt="" />}
        <h1 style={{ margin: 0 }}>Sign in to {details.client.name}</h1>
      </div>
      <p className="muted" style={{ marginTop: 8 }}>as <b>{details.user.email}</b></p>
      <div className="panel">
        <p style={{ margin: 0 }}><b>{details.client.name}</b> will be able to:</p>
        <ul className="scopes">
          {scopes.map((s) => <li key={s}>{SCOPE_TEXT[s] ?? s}</li>)}
        </ul>
        <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
          {local ? "This sends you back to the app on this computer." : `This sends you back to ${new URL(details.redirect_uri).host}.`}
        </p>
        <div className="row">
          <button type="button" className="ghost" disabled={busy} onClick={() => decide(false)}>Cancel</button>
          <button type="button" disabled={busy} onClick={() => decide(true)}>{busy ? "Working…" : "Continue"}</button>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
          Not you? <a href={`/logout/?scope=local&next=${encodeURIComponent(`${typeof location !== "undefined" ? location.pathname + location.search : ""}`)}`}>Use a different account</a>
        </p>
      </div>
    </>
  );
}
