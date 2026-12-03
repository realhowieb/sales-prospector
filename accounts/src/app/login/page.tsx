"use client";

import { useEffect, useRef, useState } from "react";
import { Loading } from "@/lib/logo";
import { AppIcon, APPS, type App } from "@/lib/apps";
import { pickPromo, PromoCard } from "@/lib/promos";
import { Mark } from "@/lib/logo";
import { authConfigured, supabase } from "@/lib/supabase";
import { go, nextFromLocation } from "@/lib/next";
import { useSession } from "@/lib/useSession";

type Mode = "signin" | "signup" | "reset" | "link";

// Which app sent the person here (?app=firstknock), to show it on the left.
const APP_KEYS: Record<string, App["key"]> = { firstknock: "firstknock", payday: "payday", crew: "crew", miles: "miles", referrals: "firstknock", booked: "firstknock", closer: "closer", tollguard: "tollguard", scanner: "scanner", littlespark: "littlespark" };

/** Supabase's error messages, in plain words, with what to do next. */
function friendly(message: string, mode: Mode): { text: string; switchTo?: Mode } {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return { text: "That email and password don't match. Check them, or reset your password." };
  if (m.includes("already registered") || m.includes("already been registered")) return { text: "That email already has an HS Finest account.", switchTo: "signin" };
  if (m.includes("email not confirmed")) return { text: "Confirm your email first: open the link we sent when you signed up. Or get a sign-in link below." };
  if (m.includes("rate limit") || m.includes("security purposes")) return { text: "Too many tries for now. Wait a minute, then try again." };
  if (m.includes("password should be")) return { text: "Use a longer password: at least 8 characters." };
  if (m.includes("signups not allowed") && mode === "link") return { text: "No account with that email yet.", switchTo: "signup" };
  return { text: message };
}

export default function Login() {
  const session = useSession();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string; switchTo?: Mode } | null>(null);
  const [next, setNext] = useState("/");
  const [appKey, setAppKey] = useState<App["key"] | null>(null);
  // App-specific sign-up details passed through from the app's own link (FirstKnock: ?trade=solar).
  const [signupData, setSignupData] = useState<Record<string, string>>({});
  const emailBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    setNext(nextFromLocation("/"));
    if (q.has("signup")) setMode("signup");
    setAppKey(APP_KEYS[q.get("app") ?? ""] ?? null);
    const trade = q.get("trade");
    if (trade && /^[a-z_]{1,32}$/.test(trade)) setSignupData({ trade });
  }, []);

  // Already signed in (here or in another HS Finest app): straight back.
  useEffect(() => {
    if (session) go(next);
  }, [session, next]);

  function switchMode(m: Mode) {
    setMode(m);
    setMsg(null);
    setTimeout(() => emailBox.current?.focus(), 0);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const back = `${location.origin}/?next=${encodeURIComponent(next)}`;
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        // The session listener sends them on.
      } else if (mode === "signup") {
        if (password.length < 8) throw new Error("Password should be at least 8 characters.");
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(), password, options: { emailRedirectTo: back, data: signupData },
        });
        if (error) throw error;
        if (!data.session) setMsg({ kind: "ok", text: `Almost done: we sent a confirmation link to ${email.trim()}. Open it on this device to finish.` });
      } else if (mode === "link") {
        const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: back, shouldCreateUser: false } });
        if (error) throw error;
        setMsg({ kind: "ok", text: `Check ${email.trim()}: the sign-in link works once, for an hour.` });
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${location.origin}/reset/?next=${encodeURIComponent(next)}`,
        });
        if (error) throw error;
        setMsg({ kind: "ok", text: "If that email has an account, a reset link is on its way. It lasts an hour." });
      }
    } catch (err) {
      setMsg({ kind: "error", ...friendly((err as Error).message, mode) });
    } finally {
      setBusy(false);
    }
  }

  if (!authConfigured) return <div className="notice error">Sign-in isn&apos;t configured for this site yet.</div>;
  if (session === undefined || session) return <Loading label={session ? "Signing you in" : "Loading"} />;

  const app = APPS.find((a) => a.key === appKey);
  const promo = pickPromo(appKey, new Date().toLocaleDateString("en-CA"));
  const title = { signin: "Welcome back", signup: "Create your account", reset: "Reset your password", link: "Get a sign-in link" }[mode];
  const sub = {
    signin: app ? `Sign in to continue to ${app.name}.` : "Sign in to your HS Finest account.",
    signup: app ? `Free to start. You'll go straight to ${app.name}.` : "Free to start. No credit card.",
    reset: "We'll email you a link to set a new password.",
    link: "No password needed: we'll email you a link that signs you in.",
  }[mode];

  return (
    <div className="auth">
      <aside className="auth-side">
        {app ? (
          <div className="auth-app">
            <AppIcon app={app.key} />
            <div>
              <p className="eyebrow">Continue to</p>
              <h2>{app.name}</h2>
              <p className="muted">{app.pitch}</p>
            </div>
          </div>
        ) : (
          <div className="auth-app">
            <Mark size={56} />
            <div>
              <p className="eyebrow">HS Finest</p>
              <h2>One account, every app</h2>
              <p className="muted">Sign in once and you&apos;re signed in everywhere.</p>
            </div>
          </div>
        )}
        <ul className="auth-apps" aria-label="Apps your HS Finest account opens">
          {APPS.map((a) => (
            <li key={a.key} className={a.key === appKey ? "on" : ""}>
              <AppIcon app={a.key} />
              <span><b>{a.name}</b><small>{a.pitch}</small></span>
            </li>
          ))}
        </ul>
        {promo && <PromoCard promo={promo} />}
        <p className="auth-trust muted">🔒 Your data is yours: download it or delete your account any time.</p>
      </aside>

      <section className="auth-main">
        <h1>{title}</h1>
        <p className="muted">{sub}</p>

        <form className="panel auth-form" onSubmit={submit}>
          {(mode === "signin" || mode === "signup") && (
            <div className="seg" role="tablist" aria-label="Sign in or create an account">
              <button type="button" role="tab" aria-selected={mode === "signin"} className={mode === "signin" ? "on" : ""} onClick={() => switchMode("signin")}>Sign in</button>
              <button type="button" role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "on" : ""} onClick={() => switchMode("signup")}>Create account</button>
            </div>
          )}

          <label>
            Email
            <input ref={emailBox} type="email" autoComplete="email" inputMode="email" required autoFocus value={email}
              placeholder="you@company.com" onChange={(e) => setEmail(e.target.value)} />
          </label>

          {(mode === "signin" || mode === "signup") && (
            <label>
              <span className="label-row">
                Password
                {mode === "signin" && <button type="button" className="linkish" onClick={() => switchMode("reset")}>Forgot password?</button>}
              </span>
              <span className="pw">
                <input type={show ? "text" : "password"} autoComplete={mode === "signin" ? "current-password" : "new-password"} required
                  minLength={mode === "signup" ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === "signup" ? "At least 8 characters" : ""} />
                <button type="button" className="pw-toggle" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
                  {show ? "Hide" : "Show"}
                </button>
              </span>
              {mode === "signup" && password.length > 0 && password.length < 8 && (
                <small className="hint">{8 - password.length} more character{8 - password.length === 1 ? "" : "s"}</small>
              )}
            </label>
          )}

          <button type="submit" className="primary" disabled={busy}>
            {busy ? "One moment…" : { signin: "Sign in", signup: "Create account", reset: "Send reset link", link: "Email me a sign-in link" }[mode]}
          </button>

          {msg && (
            <div className={`notice ${msg.kind}`} role="status">
              {msg.text}
              {msg.switchTo && (
                <> <button type="button" className="linkish" onClick={() => switchMode(msg.switchTo!)}>
                  {msg.switchTo === "signin" ? "Sign in instead" : "Create an account"}
                </button></>
              )}
            </div>
          )}

          {mode === "signin" && (
            <>
              <div className="or"><span>or</span></div>
              <button type="button" className="ghost" onClick={() => switchMode("link")}>✉️ Email me a sign-in link instead</button>
            </>
          )}
          {(mode === "reset" || mode === "link") && (
            <button type="button" className="linkish back" onClick={() => switchMode("signin")}>← Back to sign in</button>
          )}
        </form>

      </section>
    </div>
  );
}
