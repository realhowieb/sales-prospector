"use client";

import { useEffect, useState } from "react";
import { api, money, ruleTotal, splitsCommission, STATUS_LABEL, today, type PayoutRule, type SaleInput, type Status } from "@/lib/api";

// Rules load once per page and are shared by every sale form on it.
let rulesOnce: Promise<PayoutRule[]> | null = null;
const loadRules = () => (rulesOnce ??= api<{ rules: PayoutRule[] }>("/v1/payday/rules").then((r) => r.rules).catch(() => []));

export const blankSale = (): SaleInput => ({
  sold_on: today(),
  customer: "",
  product: "",
  sale_amount: 0,
  commission: 0,
  status: "pending",
  expected_pay_date: null,
  paid_on: null,
  note: "",
  deal_ref: "",
  rule_id: null,
  clawback_days: null,
  installed_on: null,
});

type Props = {
  initial?: SaleInput;
  submitLabel?: string;
  onSave: (sale: SaleInput) => Promise<void>;
  onCancel?: () => void;
};

export default function SaleForm({ initial, submitLabel = "Save sale", onSave, onCancel }: Props) {
  const [sale, setSale] = useState<SaleInput>(initial ?? blankSale());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof SaleInput>(k: K, v: SaleInput[K]) => setSale((s) => ({ ...s, [k]: v }));
  const num = (v: string) => (v === "" ? 0 : Math.max(0, Number(v)));
  const [rules, setRules] = useState<PayoutRule[]>([]);
  useEffect(() => {
    loadRules().then((r) => {
      setRules(r);
      // A new sale starts on the rep's default rule.
      if (!initial) { const d = r.find((x) => x.is_default); if (d) setSale((s) => (s.rule_id === null ? { ...s, rule_id: d.id ?? null } : s)); }
    });
  }, [initial]);
  const rule = rules.find((r) => r.id === sale.rule_id);

  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await onSave(sale);
          if (!initial) setSale(blankSale());
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>Customer
        <input value={sale.customer} onChange={(e) => set("customer", e.target.value)} placeholder="e.g. Maria Lopez" required maxLength={200} />
      </label>
      <label>What you sold
        <input value={sale.product} onChange={(e) => set("product", e.target.value)} placeholder="e.g. Solar, pest control" maxLength={200} />
      </label>
      <label>Sale date
        <input type="date" value={sale.sold_on} onChange={(e) => set("sold_on", e.target.value)} required />
      </label>
      <label>Sale amount ($)
        <input type="number" min="0" step="0.01" inputMode="decimal" value={sale.sale_amount || ""} onChange={(e) => set("sale_amount", num(e.target.value))} />
      </label>
      {rules.length > 0 && (
        <label>Payout rule
          <select value={sale.rule_id ?? ""} onChange={(e) => set("rule_id", e.target.value ? Number(e.target.value) : null)}>
            <option value="">None: I&apos;ll enter the commission</option>
            {rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
      )}
      {rule && splitsCommission(rule) ? (
        <>
          <label>Your commission ($)
            <input type="number" min="0" step="0.01" inputMode="decimal" value={sale.commission || ""} onChange={(e) => set("commission", num(e.target.value))} required />
          </label>
          {sale.commission > 0 && (
            <div className="rule-calc">
              <span className="muted">Paid as</span>
              <small>{rule.parts.map((p) => `${money((sale.commission * p.amount) / 100)} ${p.when === "signing" ? "at signing" : p.when === "next_payday" ? "next payday" : `on day ${p.days}`}`).join(" · ")}</small>
            </div>
          )}
        </>
      ) : rule ? (
        <div className="rule-calc">
          <span className="muted">Your commission</span>
          <b>{money(ruleTotal(rule, sale.sale_amount))}</b>
          <small className="muted">{rule.description}</small>
        </div>
      ) : (
        <label>Your commission ($)
          <input type="number" min="0" step="0.01" inputMode="decimal" value={sale.commission || ""} onChange={(e) => set("commission", num(e.target.value))} required />
        </label>
      )}
      <label>Status
        <select value={sale.status} onChange={(e) => set("status", e.target.value as Status)}>
          {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
      </label>
      <label>Deal / contract # <span className="muted">(optional)</span>
        <input value={sale.deal_ref ?? ""} onChange={(e) => set("deal_ref", e.target.value)} placeholder="For paycheck audits" maxLength={80} />
      </label>
      {!rule && (
        <label>Clawback window (days)
          <input type="number" min="0" max="365" value={sale.clawback_days || ""} placeholder="0 = none"
            onChange={(e) => set("clawback_days", Math.max(0, Math.min(365, Number(e.target.value || 0))) || null)} />
        </label>
      )}
      {sale.status === "pending" && !rule && (
        <label>Expected pay date
          <input type="date" value={sale.expected_pay_date ?? ""} onChange={(e) => set("expected_pay_date", e.target.value || null)} />
        </label>
      )}
      {(sale.status === "paid" || sale.status === "clawed_back") && (
        <label>Paid on
          <input type="date" value={sale.paid_on ?? ""} onChange={(e) => set("paid_on", e.target.value || null)} />
        </label>
      )}
      <label className="wide">Note
        <textarea value={sale.note} onChange={(e) => set("note", e.target.value)} maxLength={4000} placeholder="Contract #, install date, anything you'll need later" />
      </label>
      <div className="row wide">
        <button type="submit" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancel</button>}
        {error && <span className="notice error">{error}{/Upgrade/.test(error) && <> <a href="/plan/">See plans</a></>}</span>}
      </div>
    </form>
  );
}
