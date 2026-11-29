"use client";

import { useState } from "react";
import Onboard from "@/components/Onboard";
import PlanPanel from "@/components/PlanPanel";
import { api, day, type CrewView, type Member, type TeamView } from "@/lib/api";
import { useCrew } from "@/lib/useCrew";

function MemberRow({ m, view, onChange }: { m: Member; view: TeamView; onChange: (v: CrewView) => void }) {
  const manager = view.me.role === "manager";
  const self = m.user_id === view.me.user_id;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(m.display_name);
  const [territory, setTerritory] = useState(m.territory);
  const [error, setError] = useState("");
  const save = async () => {
    try {
      onChange(await api<CrewView>(`/v1/crew/members/${m.user_id}`, { method: "PUT", body: { display_name: name, ...(manager ? { territory } : {}) } }));
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!confirm(`Remove ${m.display_name} from the team? Their FirstKnock and Payday data stays theirs.`)) return;
    try {
      onChange(await api<CrewView>(`/v1/crew/members/${m.user_id}`, { method: "DELETE" }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (editing) {
    return (
      <li>
        <form className="form" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
          {manager && <label>Territory<input value={territory} onChange={(e) => setTerritory(e.target.value)} maxLength={200} placeholder="e.g. Palo Alto, north of El Camino" /></label>}
          <div className="actions"><button className="small">Save</button><button type="button" className="small ghost" onClick={() => setEditing(false)}>Cancel</button></div>
          {error && <span className="notice error wide">{error}</span>}
        </form>
      </li>
    );
  }
  return (
    <li>
      <span>
        <b>{m.display_name}</b>{self && " (you)"} {m.role === "manager" && <span className="pill manager">Manager</span>}
        <div className="muted" style={{ fontSize: "0.85rem" }}>
          {m.territory ? `📍 ${m.territory}` : manager ? "No territory yet" : ""}{m.email && ` · ${m.email}`} · joined {day(m.joined_at)}
        </div>
        {error && <span className="notice error">{error}</span>}
      </span>
      <span className="actions">
        {(manager || self) && <button className="small ghost" onClick={() => setEditing(true)}>Edit</button>}
        {manager && !self && <button className="small danger" onClick={remove}>Remove</button>}
      </span>
    </li>
  );
}

export default function Team() {
  const { view, setView, error, reload } = useCrew();
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [teamName, setTeamName] = useState<string | null>(null);

  if (error) return <div className="page"><div className="notice error">{error}</div></div>;
  if (!view) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!view.team) return <Onboard onDone={setView} />;

  const manager = view.me.role === "manager";
  const code = view.team.join_code;
  const link = code && typeof location !== "undefined" ? `${location.origin}/join/?code=${code}` : "";
  const act = async (fn: () => Promise<CrewView>, done?: string) => {
    setErr("");
    try {
      setView(await fn());
      if (done) setNote(done);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <h1>{view.team.name}</h1>
      <p className="lede">{manager ? "Invite reps, assign territories and manage the team." : "Your teammates. Your manager assigns territories."}</p>
      {note && <div className="notice ok">{note}</div>}
      {err && <div className="notice error">{err}</div>}

      {manager && code && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <h2>Invite your reps</h2>
          <p className="muted" style={{ marginTop: 0 }}>Send them this link, or have them enter the code in Crew. They sign in with their HS Finest account.</p>
          <p className="code" aria-label="Join code">{code}</p>
          <div className="invite">
            <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
            <button className="small" onClick={async () => {
              try { await navigator.clipboard.writeText(link); setNote("Invite link copied."); } catch { setNote("Copy the link from the box."); }
            }}>Copy link</button>
            <button className="small ghost" onClick={() => {
              if (confirm("Make a new join code? The old code and link stop working; people already on the team stay."))
                act(() => api<CrewView>("/v1/crew/code", { method: "POST" }), "New join code made.");
            }}>New code</button>
          </div>
        </section>
      )}

      <PlanPanel view={view} onRefresh={reload} />

      <section className="panel" style={{ marginBottom: 14 }}>
        <h2>Members ({view.members.length})</h2>
        <ul className="list">
          {view.members.map((m) => <MemberRow key={m.user_id} m={m} view={view} onChange={setView} />)}
        </ul>
      </section>

      <section className="panel">
        <h2>{manager ? "Team settings" : "Leave the team"}</h2>
        {manager ? (
          <>
            <form className="form" onSubmit={(e) => { e.preventDefault(); act(() => api<CrewView>("/v1/crew", { method: "PUT", body: { name: teamName ?? view.team!.name } }), "Team renamed."); }}>
              <label>Team name<input value={teamName ?? view.team.name} onChange={(e) => setTeamName(e.target.value)} required maxLength={80} /></label>
              <div><button className="small">Rename</button></div>
            </form>
            <p className="muted" style={{ marginBottom: 6 }}>Deleting the team removes it and its contests for everyone. Reps keep all their FirstKnock and Payday data.</p>
            <button className="small danger" onClick={() => {
              if (confirm(`Delete ${view.team!.name} for everyone? This can't be undone.`)) act(() => api<CrewView>("/v1/crew", { method: "DELETE" }));
            }}>Delete team</button>
          </>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>Your stats stop showing on this team. Your FirstKnock and Payday data stays yours.</p>
            <button className="small danger" onClick={() => {
              if (confirm(`Leave ${view.team!.name}?`)) act(() => api<CrewView>("/v1/crew/leave", { method: "POST" }));
            }}>Leave team</button>
          </>
        )}
      </section>
    </div>
  );
}
