"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { go, nextFromLocation } from "@/lib/next";
import { useSession } from "@/lib/useSession";

/**
 * Set a new password. Reached from the reset email (the link signs you in first; supabase-js reads
 * the one-time code from the URL) or from "Change password" while signed in.
 */
export default function Reset() {
  const session = useSession();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [linkProblem, setLinkProblem] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(`${location.search.replace(/^\?/, "")}&${location.hash.replace(/^#/, "")}`);
    const code = q.get("error_code") || q.get("error");
    if (code) {
      setLinkProblem(code === "otp_expired"
        ? "That reset link has expired or was already used. Each new reset email replaces the last one, and links last an hour."
        : q.get("error_description")?.replace(/\+/g, " ") || "That reset link didn't work.");
    }
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) return setError(err.message);
    setDone(true);
    setTimeout(() => go(nextFromLocation("/")), 1200);
  }

  if (session === undefined) return <p className="muted">Checking your reset link…</p>;
  if (!session) {
    return (
      <>
        <h1>Set a new password</h1>
        <div className="panel">
          {linkProblem
            ? <div className="notice error">{linkProblem}</div>
            : <p style={{ margin: 0 }}>Open this page from the reset link in your email, on the same device and browser where you asked for it.</p>}
          <a className="button" href="/login/">Send a new reset link</a>
        </div>
      </>
    );
  }
  return (
    <>
      <h1>Set a new password</h1>
      <p className="muted">For {session.user.email}</p>
      <form className="panel" onSubmit={submit}>
        <label>
          New password
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label>
          Confirm new password
          <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || done}>{busy ? "Saving…" : done ? "Saved" : "Set new password"}</button>
        {error && <div className="notice error">{error}</div>}
        {done && <div className="notice ok" role="status">Password changed.</div>}
      </form>
    </>
  );
}
