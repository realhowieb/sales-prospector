"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";

// The FirstKnock API holds the data for FirstKnock, Payday and Crew.
const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "https://api.firstknock.hsfinest.com").replace(/\/$/, "");

async function call(path: string, init: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
  } catch {
    throw new Error("Couldn't reach HS Finest. Check your connection and try again.");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.detail === "string" ? body.detail : `Something went wrong (${res.status}). Try again.`);
  return body;
}

/** Download everything, or delete the account. */
export default function YourData() {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");

  const download = async () => {
    setBusy("export");
    setNote(null);
    try {
      const data = await call("/v1/account/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `hs-finest-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNote({ kind: "ok", text: "Downloaded. The file has everything from FirstKnock, Payday and Crew." });
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  const remove = async () => {
    setBusy("delete");
    setNote(null);
    try {
      const out = await call("/v1/account", { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      setConfirming(false);
      setNote({ kind: "ok", text: `Your HS Finest account and its data are deleted${out.subscription_cancelled ? ", and your subscription is cancelled" : ""}. Sorry to see you go.` });
      setTimeout(() => location.assign("/login/"), 4000);
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
      setBusy("");
    }
  };

  return (
    <section className="panel security" aria-labelledby="data-h">
      <h2 id="data-h">Your data</h2>
      <div className="sec-row">
        <div>
          <h3>Download your data</h3>
          <p className="muted">Everything you&apos;ve saved in FirstKnock, Payday and Crew, in one file.</p>
        </div>
        <button type="button" className="button ghost" disabled={!!busy} onClick={download}>{busy === "export" ? "Preparing…" : "Download"}</button>
      </div>
      <div className="sec-row">
        <div className="grow">
          <h3>Delete your account</h3>
          <p className="muted">
            Deletes this HS Finest account and your FirstKnock, Payday, Crew and LittleSpark data for good, and cancels your plan. Stock Scanner and
            TollGuard keep their own data, but you won&apos;t be able to sign in to them with this account.
          </p>
          {confirming && (
            <form className="delete-confirm" onSubmit={(e) => { e.preventDefault(); if (typed === "DELETE") remove(); }}>
              <label><span>Type <b>DELETE</b> to confirm</span>
                <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
              </label>
              <div className="row">
                <button type="submit" className="button danger" disabled={typed !== "DELETE" || !!busy}>{busy === "delete" ? "Deleting…" : "Delete my account"}</button>
                <button type="button" className="button ghost" onClick={() => { setConfirming(false); setTyped(""); }}>Cancel</button>
              </div>
            </form>
          )}
        </div>
        {!confirming && <button type="button" className="button danger" disabled={!!busy} onClick={() => setConfirming(true)}>Delete account…</button>}
      </div>
      {note && <div className={`notice ${note.kind}`} role="status">{note.text}</div>}
    </section>
  );
}
