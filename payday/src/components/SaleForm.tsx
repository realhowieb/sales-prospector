"use client";

import { useState } from "react";
import { STATUS_LABEL, today, type SaleInput, type Status } from "@/lib/api";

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
      <label>Your commission ($)
        <input type="number" min="0" step="0.01" inputMode="decimal" value={sale.commission || ""} onChange={(e) => set("commission", num(e.target.value))} required />
      </label>
      <label>Status
        <select value={sale.status} onChange={(e) => set("status", e.target.value as Status)}>
          {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
      </label>
      {sale.status === "pending" && (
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
