"use client";

import { useRef, useState } from "react";
import { api, CATEGORIES, shrinkPhoto, today, type ExpenseInput, type TripInput } from "@/lib/api";

export const blankTrip = (): TripInput => ({ trip_date: today(), miles: 0, purpose: "", from_label: "", to_label: "", source: "manual", source_ref: null });
export const blankExpense = (): ExpenseInput => ({ spent_on: today(), amount: 0, category: "gas", vendor: "", note: "" });

const num = (v: string) => (v === "" ? 0 : Math.max(0, Number(v)));

export function TripForm({ initial, submitLabel = "Log trip", onSave, onCancel }: {
  initial?: TripInput; submitLabel?: string; onSave: (t: TripInput) => Promise<void>; onCancel?: () => void;
}) {
  const [t, setT] = useState<TripInput>(initial ?? blankTrip());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof TripInput>(k: K, v: TripInput[K]) => setT((x) => ({ ...x, [k]: v }));
  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      try {
        await onSave(t);
        if (!initial) setT(blankTrip());
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <label>Date<input type="date" value={t.trip_date} max={today()} onChange={(e) => set("trip_date", e.target.value)} required /></label>
      <label>Miles<input type="number" min="0.1" step="0.1" inputMode="decimal" value={t.miles || ""} onChange={(e) => set("miles", num(e.target.value))} required placeholder="e.g. 42.5" /></label>
      <label className="wide">Business purpose
        <input value={t.purpose} onChange={(e) => set("purpose", e.target.value)} required maxLength={200} placeholder="e.g. Knocking doors in Redwood City" />
      </label>
      <label>From <span className="muted">(optional)</span><input value={t.from_label ?? ""} onChange={(e) => set("from_label", e.target.value)} maxLength={120} placeholder="Home" /></label>
      <label>To <span className="muted">(optional)</span><input value={t.to_label ?? ""} onChange={(e) => set("to_label", e.target.value)} maxLength={120} placeholder="Downtown San Mateo" /></label>
      {error && <div className="notice error wide">{error}</div>}
      <div className="row wide">
        <button type="submit" disabled={busy || !t.miles || !t.purpose.trim()}>{busy ? "Saving…" : submitLabel}</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export function ExpenseForm({ initial, submitLabel = "Add expense", pro, onSave, onCancel }: {
  initial?: ExpenseInput; submitLabel?: string; pro: boolean; onSave: (x: ExpenseInput) => Promise<void>; onCancel?: () => void;
}) {
  const [x, setX] = useState<ExpenseInput>(initial ?? blankExpense());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const set = <K extends keyof ExpenseInput>(k: K, v: ExpenseInput[K]) => setX((e) => ({ ...e, [k]: v }));

  async function read(file: File) {
    setBusy("read");
    setMsg({ kind: "info", text: "Reading the receipt…" });
    try {
      const image = await shrinkPhoto(file);
      const r = await api<{ vendor: string; amount: number | null; spent_on: string | null; category: string }>("/v1/miles-read-receipt", {
        method: "POST", body: { image, media_type: "image/jpeg" },
      });
      setX((e) => ({ ...e, vendor: r.vendor || e.vendor, amount: r.amount ?? e.amount, spent_on: r.spent_on && r.spent_on <= today() ? r.spent_on : e.spent_on, category: r.category || e.category }));
      setMsg({ kind: "ok", text: "Filled in from the receipt. Check the amount, then save. (The photo isn't kept.)" });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy("");
      if (photo.current) photo.current.value = "";
    }
  }

  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault();
      setBusy("save");
      setMsg(null);
      try {
        await onSave(x);
        if (!initial) setX(blankExpense());
      } catch (err) {
        setMsg({ kind: "error", text: (err as Error).message });
      } finally {
        setBusy("");
      }
    }}>
      <div className="wide receipt-row">
        <button type="button" className="ghost small" disabled={busy === "read" || !pro} onClick={() => photo.current?.click()}
          title={pro ? "Snap a receipt and the details fill in" : "Receipt reading is part of HS Finest Sales Pro"}>
          {busy === "read" ? "Reading…" : "📷 Read a receipt"}
        </button>
        <input ref={photo} type="file" accept="image/*" capture="environment" hidden aria-label="Photo of the receipt"
          onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
        <span className="muted">{pro ? "Snap it and the amount, store and date fill in." : <>Receipt reading is part of <a href="/plan/">Sales Pro</a>. Type it below.</>}</span>
      </div>
      <label>Date<input type="date" value={x.spent_on} max={today()} onChange={(e) => set("spent_on", e.target.value)} required /></label>
      <label>Amount ($)<input type="number" min="0.01" step="0.01" inputMode="decimal" value={x.amount || ""} onChange={(e) => set("amount", num(e.target.value))} required /></label>
      <label>Category
        <select value={x.category} onChange={(e) => set("category", e.target.value)}>
          {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label>Store / vendor<input value={x.vendor ?? ""} onChange={(e) => set("vendor", e.target.value)} maxLength={120} placeholder="e.g. Shell" /></label>
      <label className="wide">Note <span className="muted">(optional)</span><input value={x.note ?? ""} onChange={(e) => set("note", e.target.value)} maxLength={300} placeholder="e.g. Lunch with a prospect" /></label>
      {msg && <div className={`notice ${msg.kind} wide`}>{msg.text}</div>}
      <div className="row wide">
        <button type="submit" disabled={busy === "save" || !x.amount}>{busy === "save" ? "Saving…" : submitLabel}</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
