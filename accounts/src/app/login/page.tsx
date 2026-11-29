"use client";

import { useEffect, useState } from "react";
import { authConfigured, supabase } from "@/lib/supabase";
import { go, nextFromLocation } from "@/lib/next";
import { useSession } from "@/lib/useSession";

type Mode = "signin" | "signup" | "reset";

// Which app sent the person here, for the heading only (?app=firstknock).
const APP_NAMES: Record<string, string> = { firstknock: "FirstKnock", payday: "Payday", crew: "Crew", tollguard: "TollGuard", scanner: "Stock Scanner" };

export default function Login() {
  const session = useSession();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [next, setNext] = useState("/");
  const [appName, setAppName] = useState("");
  // App-specific sign-up details passed through from the app's own link (FirstKnock: ?trade=solar).
  const [signupData, setSignupData] = useState<Record<string, string>>({});

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    setNext(nextFromLocation("/"));
    if (q.has("signup")) setMode("signup");
    setAppName(APP_NAMES[q.get("app") ?? ""] ?? "");
    const trade = q.get("trade");
    if (trade && /^[a-z_]{1,32}$/.test(trade)) setSignupData({ trade });
  }, []);

  // Already signed in (here or in another HS Finest app): straight back.
  useEffect(() => {
    if (session) go(next);
  }, [session, next]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        // The session listener sends them on.
      } else if (mode === "signup") {
        if (password.length < 8) throw new Error("Use at least 8 characters for your password.");
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: `${location.origin}/?next=${encodeURIComponent(next)}`, data: signupData },
        });
        if (error) throw error;
        if (!data.session) setMsg({ kind: "ok", text: "Account created. Check your email to confirm it, then sign in." });
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${location.origin}/reset/?next=${encodeURIComponent(next)}`,
        });
        if (error) throw error;
        setMsg({ kind: "ok", text: "If that email has an account, a reset link is on its way." });
      }
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!authConfigured) return <div className="notice error">Sign-in isn&apos;t configured for this site yet.</div>;
  if (session === undefined || session) return <p className="muted">Loading…</p>;

  return (
    <>
      <h1>{mode === "signup" ? "Create your HS Finest account" : "Sign in to HS Finest"}</h1>
      <p className="muted">
        {appName ? `to continue to ${appName}. ` : ""}One account for Stock Scanner, FirstKnock and TollGuard.
      </p>
      <form className="panel" onSubmit={submit}>
        <div className="switch" role="group" aria-label="What do you want to do?">
          {(["signin", "signup", "reset"] as Mode[]).map((m) => (
            <button type="button" key={m} className={mode === m ? "" : "ghost"} aria-pressed={mode === m}
              onClick={() => { setMode(m); setMsg(null); }}>
              {m === "signin" ? "Sign in" : m === "signup" ? "Sign up" : "Forgot?"}
            </button>
          ))}
        </div>
        <label>
          Email
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode !== "reset" && (
          <label>
            Password
            <input type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} required
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <button type="submit" disabled={busy}>
          {busy ? "Working…" : mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Send reset link"}
        </button>
        {msg && <div className={`notice ${msg.kind}`} role="status">{msg.text}</div>}
      </form>
    </>
  );
}
