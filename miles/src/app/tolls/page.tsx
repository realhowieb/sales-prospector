"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, day, downloadCsv, money, shrinkPhoto, today, type Toll, type TollInput, type TollOverview, TOLL_KINDS } from "@/lib/api";
import { usePlan } from "@/lib/plan";

const blank = (): TollInput => ({ kind: "toll", occurred_on: today(), agency: "", plate: "", notice_no: "", amount: 0, penalty: 0,
  due_on: "", status: "unpaid", paid_on: null, business: true, note: "" });
const num = (v: string) => (v === "" ? 0 : Number(v));
const daysUntil = (d: string) => Math.round((new Date(`${d}T12:00:00`).getTime() - new Date(`${today()}T12:00:00`).getTime()) / 86_400_000);

function dueLabel(t: Toll): { text: string; cls: string } | null {
  if (t.status !== "unpaid" || !t.due_on) return null;
  const n = daysUntil(t.due_on);
  if (n < 0) return { text: `Overdue ${-n} day${n === -1 ? "" : "s"}`, cls: "overdue" };
  if (n === 0) return { text: "Due today", cls: "overdue" };
  if (n <= 3) return { text: `Due in ${n} day${n === 1 ? "" : "s"}`, cls: "soon" };
  return { text: `Due ${day(t.due_on)}`, cls: "" };
}

function TollForm({ pro, onSaved }: { pro: boolean; onSaved: () => void }) {
  const [x, setX] = useState<TollInput>(blank);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const set = <K extends keyof TollInput>(k: K, v: TollInput[K]) => setX((e) => ({ ...e, [k]: v }));
  const finePart = x.kind === "ticket" ? "The fine" : "Penalty or late fee";

  async function read(file: File) {
    setBusy("read");
    setMsg({ kind: "info", text: "Reading the notice…" });
    try {
      const r = await api<Partial<TollInput>>("/v1/miles-read-toll", { method: "POST", body: { image: await shrinkPhoto(file), media_type: "image/jpeg" } });
      setX((e) => ({ ...e, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== "")) }));
      setMsg({ kind: "ok", text: "Filled in from the photo. Check the amount and due date, then save. (The photo isn't kept.)" });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy("");
      if (photo.current) photo.current.value = "";
    }
  }

  return (
    <form className="form panel" onSubmit={async (e) => {
      e.preventDefault();
      setBusy("save");
      setMsg(null);
      try {
        await api("/v1/miles/tolls", { method: "POST", body: { ...x, due_on: x.due_on || null, penalty: x.kind === "ticket" ? x.amount : x.penalty }, query: { today: today() } });
        setX(blank());
        setMsg({ kind: "ok", text: "Saved." });
        onSaved();
      } catch (err) {
        setMsg({ kind: "error", text: (err as Error).message });
      } finally {
        setBusy("");
      }
    }}>
      <div className="wide receipt-row">
        <button type="button" className="ghost small" disabled={busy === "read" || !pro} onClick={() => photo.current?.click()}
          title={pro ? "Snap a toll bill, violation notice or ticket and the details fill in" : "Reading notices is part of HS Finest Sales Pro"}>
          {busy === "read" ? "Reading…" : "📷 Read a notice"}
        </button>
        <input ref={photo} type="file" accept="image/*" capture="environment" hidden aria-label="Photo of the notice"
          onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
        <span className="muted">{pro ? "Snap a toll bill, violation notice or ticket and it fills in." : <>Reading notices is part of <a href="/plan/">Sales Pro</a>. Type it below.</>}</span>
      </div>
      <label>What
        <select value={x.kind} onChange={(e) => set("kind", e.target.value as TollInput["kind"])}>
          {Object.entries(TOLL_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label>Amount owed ($)<input type="number" min="0.01" step="0.01" inputMode="decimal" value={x.amount || ""} onChange={(e) => set("amount", num(e.target.value))} required /></label>
      {x.kind === "violation" && (
        <label>{finePart} ($) <span className="muted">(part of the amount)</span>
          <input type="number" min="0" step="0.01" inputMode="decimal" value={x.penalty || ""} onChange={(e) => set("penalty", num(e.target.value))} />
        </label>
      )}
      <label>Pay by<input type="date" value={x.due_on ?? ""} onChange={(e) => set("due_on", e.target.value)} /></label>
      <label>Date of the toll or ticket<input type="date" value={x.occurred_on} max={today()} onChange={(e) => set("occurred_on", e.target.value)} required /></label>
      <label>Agency or city<input value={x.agency ?? ""} onChange={(e) => set("agency", e.target.value)} maxLength={120} placeholder="FasTrak, Golden Gate Bridge…" /></label>
      <label>Notice or citation #<input value={x.notice_no ?? ""} onChange={(e) => set("notice_no", e.target.value)} maxLength={60} /></label>
      <label>Plate<input value={x.plate ?? ""} onChange={(e) => set("plate", e.target.value)} maxLength={20} /></label>
      <label className="check-label"><input type="checkbox" checked={x.status === "paid"} onChange={(e) => set("status", e.target.checked ? "paid" : "unpaid")} /> Already paid</label>
      <label className="check-label"><input type="checkbox" checked={x.business} onChange={(e) => set("business", e.target.checked)} /> Business driving</label>
      {msg && <div className={`notice ${msg.kind} wide`}>{msg.text}</div>}
      <div className="row wide">
        <button type="submit" disabled={busy === "save" || !x.amount}>{busy === "save" ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

export default function Tolls() {
  const { pro } = usePlan();
  const [rows, setRows] = useState<Toll[] | null>(null);
  const [o, setO] = useState<TollOverview | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await api<{ tolls: Toll[]; overview: TollOverview }>("/v1/miles/tolls", { query: { today: today() } });
      setRows(r.tolls);
      setO(r.overview);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function setStatus(t: Toll, status: Toll["status"]) {
    setBusy(t.id);
    try {
      await api(`/v1/miles/tolls/${t.id}`, { method: "PUT", body: { ...t, status, paid_on: status === "paid" ? today() : null }, query: { today: today() } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(0);
    }
  }
  async function remove(t: Toll) {
    if (!confirm(`Delete ${money(t.amount)}${t.agency ? ` (${t.agency})` : ""}?`)) return;
    await api(`/v1/miles/tolls/${t.id}`, { method: "DELETE" }).catch((e) => setError((e as Error).message));
    await load();
  }

  const open = (rows ?? []).filter((t) => t.status === "unpaid").sort((a, b) => (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999"));
  const done = (rows ?? []).filter((t) => t.status !== "unpaid");
  const line = (t: Toll) => (
    <li key={t.id} className={t.status}>
      <span>
        <b>{money(t.amount)}</b> · {TOLL_KINDS[t.kind]}{t.agency ? ` · ${t.agency}` : ""}
        <div className="muted" style={{ fontSize: "0.82rem" }}>
          {day(t.occurred_on)}{t.notice_no ? ` · #${t.notice_no}` : ""}{t.plate ? ` · ${t.plate}` : ""}{t.penalty > 0 && t.kind !== "ticket" ? ` · includes ${money(t.penalty)} penalty` : ""}
          {t.status === "paid" && t.paid_on ? ` · paid ${day(t.paid_on)}` : ""}{t.status === "disputed" ? " · disputed" : ""}{t.status === "dismissed" ? " · dismissed" : ""}
          {!t.business ? " · personal" : ""}
        </div>
      </span>
      <span className="row" style={{ gap: 6 }}>
        {(() => { const d = dueLabel(t); return d ? <span className={`tag due ${d.cls}`}>{d.text}</span> : null; })()}
        {t.status === "unpaid" ? (
          <>
            <button className="small" disabled={busy === t.id} onClick={() => setStatus(t, "paid")}>Mark paid</button>
            <button className="small ghost" disabled={busy === t.id} onClick={() => setStatus(t, "disputed")}>Disputing</button>
          </>
        ) : t.status === "disputed" ? (
          <>
            <button className="small ghost" disabled={busy === t.id} onClick={() => setStatus(t, "dismissed")}>Dismissed</button>
            <button className="small ghost" disabled={busy === t.id} onClick={() => setStatus(t, "paid")}>Paid</button>
          </>
        ) : (
          <button className="small ghost" disabled={busy === t.id} onClick={() => setStatus(t, "unpaid")}>Not paid</button>
        )}
        <button className="small ghost" aria-label="Delete" onClick={() => remove(t)}>✕</button>
      </span>
    </li>
  );

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>Tolls</h1>
        <button onClick={() => setAdding((a) => !a)}>{adding ? "Close" : "+ Add a toll or ticket"}</button>
      </div>
      <p className="lede">Toll bills, violation notices, parking and tickets in one list, with pay-by dates. You get an email 3 days before something&apos;s due and again if it&apos;s late, so a $7 toll doesn&apos;t become a $100 penalty. Paid business tolls and parking count toward your write-off.</p>
      {error && <div className="notice error">{error}</div>}
      {adding && <TollForm pro={pro} onSaved={() => { setAdding(false); load(); }} />}
      {o && (
        <div className="stats">
          <div className={`stat${o.overdue ? " warn" : ""}`}><b>{o.overdue}</b><span>Overdue</span></div>
          <div className={`stat${o.due_soon ? " warn" : ""}`}><b>{o.due_soon}</b><span>Due in 3 days</span></div>
          <div className="stat"><b>{money(o.unpaid)}</b><span>Still to pay</span><small>{o.unpaid_count} open</small></div>
          <div className="stat good"><b>{money(o.deductible)}</b><span>Counts toward write-off</span><small>paid this year{o.fines ? ` · ${money(o.fines)} in fines doesn't count` : ""}</small></div>
        </div>
      )}
      {rows === null ? !error && <p className="muted">Loading…</p> : !rows.length ? (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Nothing owed</h2>
          <p style={{ marginBottom: 0 }}>Got a toll bill or a ticket? Add it with its pay-by date and Miles will remind you before it&apos;s late. Everyday tolls you already paid can go in <Link href="/expenses/">Expenses</Link> too.</p>
        </div>
      ) : (
        <>
          <section className="panel">
            <h2 style={{ marginTop: 0 }}>To pay</h2>
            {open.length ? <ul className="toll-list">{open.map(line)}</ul> : <p className="muted" style={{ margin: 0 }}>All paid up.</p>}
          </section>
          {done.length > 0 && (
            <section className="panel" style={{ marginTop: 14 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2 style={{ margin: 0 }}>Paid and closed</h2>
                <button className="ghost small" onClick={() => downloadCsv("miles-tolls.csv", ["date", "kind", "agency", "notice", "plate", "amount", "penalty", "status", "paid_on", "business"],
                  (rows ?? []).map((t) => [t.occurred_on, TOLL_KINDS[t.kind], t.agency, t.notice_no, t.plate, Number(t.amount).toFixed(2), Number(t.penalty).toFixed(2), t.status, t.paid_on, t.business ? "yes" : "no"]))}>
                  Download CSV
                </button>
              </div>
              <ul className="toll-list" style={{ marginTop: 10 }}>{done.map(line)}</ul>
            </section>
          )}
        </>
      )}
      <p className="muted" style={{ fontSize: "0.82rem" }}>Driving for a fleet? The TollGuard desktop app also tracks rental-car tolls and many plates.</p>
    </div>
  );
}
