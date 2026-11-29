"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { TERRITORIES, TERRITORY_NAMES } from "@/lib/territories";
import { saveTrade, TRADES, useTrade } from "@/lib/trades";

/**
 * A new rep's first minute: what do you sell, where do you knock, then straight to leads.
 * Shown once (until the account is marked onboarded); existing reps never see it.
 */
export default function FirstRun({ onDone }: { onDone: (territory: string) => void }) {
  const current = useTrade();
  const [trade, setTrade] = useState(current.id);
  const [territory, setTerritory] = useState(TERRITORY_NAMES[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const finish = async () => {
    setBusy(true);
    setError("");
    try {
      if (trade !== current.id) await saveTrade(trade);
      await supabase.auth.updateUser({ data: { onboarded: true } });
      onDone(territory);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="panel first-run" aria-labelledby="first-run-h">
      <h2 id="first-run-h">Welcome to FirstKnock 👋 Two quick questions</h2>
      <p className="muted" style={{ marginTop: 0 }}>We&apos;ll rank every lead for what you sell, in the cities you cover.</p>
      <p className="step"><b>1.</b> What do you sell?</p>
      <div className="chips">
        {TRADES.map((t) => (
          <button key={t.id} type="button" className={`chip ${trade === t.id ? "on" : ""}`} onClick={() => setTrade(t.id)}>
            {t.emoji} {t.label}
          </button>
        ))}
      </div>
      <p className="step"><b>2.</b> Where do you knock?</p>
      <select value={territory} onChange={(e) => setTerritory(e.target.value)} aria-label="Your territory">
        {TERRITORY_NAMES.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      <div className="cities">{(TERRITORIES[territory] ?? []).join(", ")}</div>
      <div className="row" style={{ marginTop: 14 }}>
        <button onClick={finish} disabled={busy}>{busy ? "Setting up…" : "Show my leads →"}</button>
        <span className="muted" style={{ fontSize: "0.85rem" }}>You can change both any time.</span>
      </div>
      {error && <div className="notice error">{error}</div>}
    </section>
  );
}
