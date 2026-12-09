"use client";

import { useState } from "react";
import { api, type CrewView } from "@/lib/api";
import { useSession } from "./AuthGate";

/** Shown when the signed-in person isn't on a team: start one, or join with a code. */
export default function Onboard({ onDone, initialCode = "" }: { onDone: (v: CrewView) => void; initialCode?: string }) {
  const session = useSession();
  const guess = (session?.user.email ?? "").split("@")[0];
  const [name, setName] = useState(guess);
  const [team, setTeam] = useState("");
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const run = async (kind: "create" | "join") => {
    setBusy(kind);
    setError("");
    try {
      onDone(kind === "create"
        ? await api<CrewView>("/v1/crew", { method: "POST", body: { name: team, display_name: name } })
        : await api<CrewView>("/v1/crew/join", { method: "POST", body: { code, display_name: name } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="page onboard">
      <h1>Get your crew together</h1>
      <p className="lede">Managers start a team and share a join code. Reps join with the code and show up on the leaderboard.</p>
      <label style={{ maxWidth: 320 }}>Your name on the leaderboard
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      </label>
      {error && <div className="notice error">{error}</div>}
      <div className="grid2">
        <form className="panel form" onSubmit={(e) => { e.preventDefault(); run("join"); }}>
          <h2 className="wide" style={{ margin: 0 }}>I&apos;m a rep: join a team</h2>
          <label className="wide">Join code from your manager
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. K7MP2QXR" required maxLength={20}
              autoCapitalize="characters" spellCheck={false} />
          </label>
          <p className="muted wide" style={{ margin: 0, fontSize: "0.85rem" }}>
            Your team will see your doors knocked, leads added, leads worked and closes from FirstKnock and Payday. Your manager also sees your commission totals, and the jobs you track in Payday (stage and what&apos;s wrong, not your customers&apos; contact details).
          </p>
          <button className="wide" disabled={!!busy}>{busy === "join" ? "Joining…" : "Join team"}</button>
        </form>
        <form className="panel form" onSubmit={(e) => { e.preventDefault(); run("create"); }}>
          <h2 className="wide" style={{ margin: 0 }}>I&apos;m a manager: start a team</h2>
          <label className="wide">Team name
            <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="e.g. Bay Area Solar Crew" required maxLength={80} />
          </label>
          <p className="muted wide" style={{ margin: 0, fontSize: "0.85rem" }}>You&apos;ll get a join code to send your reps.</p>
          <button className="wide" disabled={!!busy}>{busy === "create" ? "Creating…" : "Start team"}</button>
        </form>
      </div>
    </div>
  );
}
