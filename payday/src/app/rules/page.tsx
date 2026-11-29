"use client";

import { useEffect, useState } from "react";
import { api, today, type PayoutPart, type PayoutRule, type PaySchedule } from "@/lib/api";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const blankPart = (): PayoutPart => ({ label: "At signing", kind: "share", amount: 50, when: "signing", days: 0 });
const blankRule = (): PayoutRule => ({ name: "", parts: [blankPart()], schedule: null, clawback_days: 0 });

/** The next date (from today) that falls on `weekday` (0 = Monday). */
function nextWeekday(weekday: number): string {
  const d = new Date();
  const js = (weekday + 1) % 7; // JS: 0 = Sunday
  d.setDate(d.getDate() + ((js - d.getDay() + 7) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const weekdayOf = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return (new Date(y, m - 1, d).getDay() + 6) % 7; };

function describe(rule: PayoutRule): string {
  const bits = rule.parts.map((p) => {
    const amt = p.kind === "percent" ? `${p.amount}%` : p.kind === "share" ? `${p.amount}% of your commission` : `$${p.amount.toLocaleString()} flat`;
    const when = p.when === "signing" ? "at signing" : p.when === "next_payday" ? "on the next payday" : `${p.days} days after the sale`;
    return `${amt} ${when}`;
  });
  let text = bits.join(", then ") || "No payments";
  const s = rule.schedule;
  if (s) {
    text += s.every === "weekly" ? `, paid every ${WEEKDAYS[weekdayOf(s.anchor)]}` : s.every === "biweekly" ? `, paid every other ${WEEKDAYS[weekdayOf(s.anchor)]}`
      : s.every === "semimonthly" ? ", paid on the 1st and 15th" : ", paid monthly";
  }
  if (rule.clawback_days) text += `. Clawback window: ${rule.clawback_days} days.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Builder({ initial, onSaved, onCancel }: { initial: PayoutRule; onSaved: () => void; onCancel?: () => void }) {
  const [rule, setRule] = useState<PayoutRule>(initial);
  const [words, setWords] = useState("");
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const setPart = (i: number, p: Partial<PayoutPart>) => setRule((r) => ({ ...r, parts: r.parts.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
  const setSchedule = (s: PaySchedule) => setRule((r) => ({ ...r, schedule: s }));

  const read = async () => {
    setReading(true);
    setNote(null);
    try {
      const out = await api<{ rule: PayoutRule; description: string; source: "reader" | "ai" }>("/v1/payday/rules/parse", {
        method: "POST", body: { text: words, today: today() },
      });
      setRule((r) => ({ ...out.rule, name: r.name, id: r.id })); // keep the name blank for the rep to fill in, not their whole sentence
      setNote({ kind: "info", text: `Filled in below${out.source === "ai" ? " (read with AI)" : ""}. Check it, then save.` });
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const body = { ...rule, name: rule.name.trim() || "My payout rule" };
      await api(rule.id ? `/v1/payday/rules/${rule.id}` : "/v1/payday/rules", { method: rule.id ? "PUT" : "POST", body });
      onSaved();
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
      setBusy(false);
    }
  };

  const s = rule.schedule;
  const splitTotal = rule.parts.some((p) => p.kind === "share") ? Math.round(rule.parts.reduce((t, p) => t + p.amount, 0) * 100) / 100 : null;
  return (
    <div className="panel rule-builder">
      <label className="wide">Describe it in your own words (optional)
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input value={words} onChange={(e) => setWords(e.target.value)} maxLength={1000} style={{ flex: 1 }}
            placeholder={'e.g. "10% at signing, 10% when installed 30 days later, paid every other Friday"'} />
          <button type="button" className="ghost" disabled={words.trim().length < 3 || reading} onClick={read}>{reading ? "Reading…" : "Fill in"}</button>
        </div>
      </label>
      {note && <div className={`notice ${note.kind}`}>{note.text}</div>}

      <label>Rule name
        <input value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} placeholder="e.g. Solar residential" maxLength={80} />
      </label>

      <h3>Payments</h3>
      {rule.parts.map((p, i) => (
        <div key={i} className="part-row">
          <select value={p.kind} aria-label="Percent or flat"
            onChange={(e) => {
              const kind = e.target.value as PayoutPart["kind"];
              // Commission splits can't be mixed with % of sale or flat amounts: switch every payment together.
              if (kind === "share" || p.kind === "share") setRule((r) => ({ ...r, parts: r.parts.map((x) => ({ ...x, kind })) }));
              else setPart(i, { kind });
            }}>
            <option value="share">% of commission</option>
            <option value="percent">% of sale</option>
            <option value="flat">$ flat</option>
          </select>
          <input type="number" min="0" step="0.01" inputMode="decimal" value={p.amount || ""} aria-label="Amount"
            onChange={(e) => setPart(i, { amount: Math.max(0, Number(e.target.value || 0)) })} />
          <select value={p.when} aria-label="When it pays"
            onChange={(e) => { const when = e.target.value as PayoutPart["when"]; setPart(i, { when, days: when === "days_after" ? p.days || 30 : 0, label: when === "signing" ? "At signing" : when === "next_payday" ? "Next payday" : p.label === "At signing" ? "At install" : p.label }); }}>
            <option value="signing">at signing</option>
            <option value="days_after">days after the sale</option>
            <option value="next_payday">on the next payday</option>
          </select>
          {p.when === "days_after" && (
            <input type="number" min="0" max="365" value={p.days} aria-label="Days after the sale" className="days"
              onChange={(e) => setPart(i, { days: Math.max(0, Math.min(365, Number(e.target.value || 0))) })} />
          )}
          <input value={p.label} onChange={(e) => setPart(i, { label: e.target.value })} aria-label="Name of this payment" placeholder="Name, e.g. At install" maxLength={60} />
          {rule.parts.length > 1 && <button type="button" className="small ghost" onClick={() => setRule({ ...rule, parts: rule.parts.filter((_, j) => j !== i) })} aria-label="Remove payment">✕</button>}
        </div>
      ))}
      {rule.parts.length < 6 && (
        <button type="button" className="small ghost" onClick={() => setRule({ ...rule, parts: [...rule.parts, { ...blankPart(), kind: rule.parts[0]?.kind ?? "share", label: "At install", when: "days_after", days: 30,
                amount: rule.parts[0]?.kind === "share" ? Math.max(0, 100 - rule.parts.reduce((t, p) => t + p.amount, 0)) || 10 : 10 }] })}>
          + Add a payment
        </button>
      )}

      <h3>When paychecks come</h3>
      <div className="row">
        <select value={s?.every ?? "none"} aria-label="Pay schedule"
          onChange={(e) => {
            const every = e.target.value;
            if (every === "none") return setSchedule(null);
            setSchedule({ every: every as NonNullable<PaySchedule>["every"], anchor: every === "weekly" || every === "biweekly" ? nextWeekday(4) : today().slice(0, 8) + "01" });
          }}>
          <option value="none">Paid on the due date</option>
          <option value="weekly">Every week</option>
          <option value="biweekly">Every other week</option>
          <option value="semimonthly">1st and 15th</option>
          <option value="monthly">Monthly</option>
        </select>
        {s && (s.every === "weekly" || s.every === "biweekly") && (
          <>
            <select value={weekdayOf(s.anchor)} onChange={(e) => setSchedule({ ...s, anchor: nextWeekday(Number(e.target.value)) })} aria-label="Pay day">
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>on {d}</option>)}
            </select>
            {s.every === "biweekly" && (
              <label className="inline">next payday
                <input type="date" value={s.anchor} onChange={(e) => e.target.value && setSchedule({ ...s, anchor: e.target.value })} />
              </label>
            )}
          </>
        )}
      </div>

      <label style={{ maxWidth: 260 }}>Clawback window (days a sale can still cancel)
        <input type="number" min="0" max="365" value={rule.clawback_days || ""} placeholder="0 = none"
          onChange={(e) => setRule({ ...rule, clawback_days: Math.max(0, Math.min(365, Number(e.target.value || 0))) })} />
      </label>

      {splitTotal !== null && Math.abs(splitTotal - 100) > 0.01 && (
        <div className="notice error">Your commission splits add up to {splitTotal}%. They should add up to 100%.</div>
      )}
      <p className="rule-preview"><b>In plain English:</b> {describe(rule)}</p>
      <div className="row">
        <button type="button" onClick={save} disabled={busy}>{busy ? "Saving…" : rule.id ? "Save changes" : "Save rule"}</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

export default function Rules() {
  const [rules, setRules] = useState<PayoutRule[] | null>(null);
  const [editing, setEditing] = useState<PayoutRule | null>(null);
  const [error, setError] = useState("");

  const load = () => api<{ rules: PayoutRule[] }>("/v1/payday/rules").then((r) => { setRules(r.rules); if (!r.rules.length) setEditing(blankRule()); })
    .catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, []);

  const makeDefault = async (r: PayoutRule) => {
    try { await api(`/v1/payday/rules/${r.id}`, { method: "PUT", body: { ...r, is_default: true } }); load(); } catch (e) { setError((e as Error).message); }
  };
  const remove = async (r: PayoutRule) => {
    if (!confirm(`Delete "${r.name}"? Sales already logged keep their payments.`)) return;
    try { await api(`/v1/payday/rules/${r.id}`, { method: "DELETE" }); load(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <h1>Payout rules</h1>
      <p className="lede">How your company pays you, set up once. Payday splits every sale into payments with the exact day each one should land.</p>
      {error && <div className="notice error">{error}</div>}
      {rules === null ? <p className="muted">Loading…</p> : (
        <>
          {rules.length > 0 && (
            <ul className="list" style={{ marginBottom: 14 }}>
              {rules.map((r) => (
                <li key={r.id}>
                  <span>
                    <b>{r.name}</b> {r.is_default && <span className="status-tag paid">Used for new sales</span>}
                    <div className="muted" style={{ fontSize: "0.88rem" }}>{r.description ?? describe(r)}</div>
                  </span>
                  <span className="actions">
                    {!r.is_default && <button className="small ghost" onClick={() => makeDefault(r)}>Use for new sales</button>}
                    <button className="small ghost" onClick={() => setEditing(r)}>Edit</button>
                    <button className="small ghost" onClick={() => remove(r)} aria-label={`Delete ${r.name}`}>✕</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {editing ? (
            <Builder key={editing.id ?? "new"} initial={editing} onSaved={() => { setEditing(null); load(); }}
              onCancel={rules.length ? () => setEditing(null) : undefined} />
          ) : (
            <button onClick={() => setEditing(blankRule())}>+ New payout rule</button>
          )}
        </>
      )}
    </div>
  );
}
