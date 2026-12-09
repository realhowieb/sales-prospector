"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import SaleForm from "@/components/SaleForm";
import { api, day, moneyExact, STATUS_LABEL, today, type Job, type JobBoard, type Payout, type Sale, type SaleInput, type Status } from "@/lib/api";

type Filter = "all" | Status;

function csv(rows: Sale[]): string {
  const cols: (keyof Sale)[] = ["sold_on", "deal_ref", "customer", "product", "sale_amount", "commission", "status", "expected_pay_date", "paid_on", "note"];
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

export default function Sales() {
  const [sales, setSales] = useState<Sale[] | null>(null);
  const [payouts, setPayouts] = useState<Record<number, Payout[]>>({});
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [installing, setInstalling] = useState<{ id: number; on: string } | null>(null);
  const [jobBySale, setJobBySale] = useState<Record<number, Job> | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await api<{ sales: Sale[]; payouts?: Payout[] }>("/v1/payday/sales");
      const bySale: Record<number, Payout[]> = {};
      for (const p of r.payouts ?? []) (bySale[p.sale_id] ??= []).push(p);
      setPayouts(bySale);
      setSales(r.sales);
      // Which sales have a job on the Jobs tab (null before migration 038: no Track job buttons).
      api<JobBoard>("/v1/payday/jobs", { query: { today: today() } })
        .then((b) => setJobBySale(Object.fromEntries(b.jobs.filter((j) => j.payday_sale_id).map((j) => [j.payday_sale_id!, j]))))
        .catch(() => setJobBySale(null));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (sales ?? []).filter((s) => (filter === "all" || s.status === filter)
      && (!q || `${s.customer} ${s.product} ${s.note}`.toLowerCase().includes(q)));
  }, [sales, filter, search]);

  const save = async (id: number, body: SaleInput) => {
    await api(`/v1/payday/sales/${id}`, { method: "PUT", body });
    setEditing(null);
    await load();
  };

  const setStatus = async (sale: Sale, status: Status) => {
    try {
      await save(sale.id, { ...sale, status, paid_on: status === "paid" ? today() : sale.paid_on });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** One scheduled payment landed (or didn't). The server moves the sale's status along. */
  const setPayout = async (p: Payout, status: Status) => {
    try {
      await api(`/v1/payday/payouts/${p.id}`, { method: "PUT", body: { status, paid_on: status === "paid" ? today() : null } });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** Record the real install date: the install payment and the ones after it are re-dated from it. */
  const saveInstalled = async (saleId: number, on: string | null) => {
    try {
      await api(`/v1/payday/sales/${saleId}/installed`, { method: "POST", body: { installed_on: on } });
      setInstalling(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** Start tracking this sale on the Jobs tab (signed to installed). */
  const trackJob = async (sale: Sale) => {
    try {
      const j = await api<Job>("/v1/payday/jobs", { method: "POST", query: { today: today() }, body: { payday_sale_id: sale.id } });
      location.assign(`/jobs/?job=${j.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (sale: Sale) => {
    if (!confirm(`Delete the sale to ${sale.customer || "this customer"}? This can't be undone.`)) return;
    try {
      await api(`/v1/payday/sales/${sale.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const total = shown.reduce((n, s) => n + (s.status === "pending" || s.status === "paid" ? Number(s.commission) : 0), 0);

  return (
    <div className="page">
      <h1>Sales</h1>
      <p className="lede">Everything you&apos;ve logged. Mark payouts as they land, and flag clawbacks and cancellations so your numbers stay honest.</p>
      {error && <div className="notice error">{error}</div>}

      <div className="table-wrap">
        <div className="table-tools">
          <input className="search" placeholder="Search customer, product, note" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Status">
            <option value="all">All statuses</option>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <span className="spacer" />
          <span className="muted">{shown.length} sale{shown.length === 1 ? "" : "s"} · {moneyExact(total)} earned</span>
          <button className="ghost small" disabled={!shown.length} onClick={() => {
            const url = URL.createObjectURL(new Blob([csv(shown)], { type: "text/csv" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `payday-sales-${today()}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          }}>Download CSV</button>
        </div>
        {sales === null ? <p className="muted empty">Loading…</p> : !shown.length ? (
          <p className="muted empty">{sales.length ? "No sales match." : "No sales yet. Log your first one on the dashboard."}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr><th>Sold</th><th>Customer</th><th className="hide-sm">Product</th><th className="num hide-sm">Sale</th><th className="num">Commission</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {shown.map((s) => editing === s.id ? (
                  <tr key={s.id}><td colSpan={7}>
                    <SaleForm initial={s} submitLabel="Save changes" onSave={(b) => save(s.id, b)} onCancel={() => setEditing(null)} />
                  </td></tr>
                ) : (
                  <tr key={s.id} className={s.status === "cancelled" || s.status === "clawed_back" ? "struck" : ""}>
                    <td className="nowrap">{day(s.sold_on)}</td>
                    <td className="name">{s.customer}{s.prospect_id && <span className="muted" title="From FirstKnock"> 🚪</span>}
                      {s.product && <div className="muted show-sm" style={{ fontWeight: 400 }}>{s.product}</div>}</td>
                    <td className="hide-sm">{s.product}</td>
                    <td className="num hide-sm">{s.sale_amount ? moneyExact(s.sale_amount) : ""}</td>
                    <td className="num"><b>{moneyExact(s.commission)}</b></td>
                    <td className="nowrap">
                      <span className={`status-tag ${s.status === "pending" && s.expected_pay_date && s.expected_pay_date < today() ? "overdue" : s.status}`}>
                        {STATUS_LABEL[s.status]}
                      </span>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>
                        {s.status === "paid" && s.paid_on && `on ${day(s.paid_on)}`}
                        {s.status === "pending" && s.expected_pay_date && !payouts[s.id]?.length && `due ${day(s.expected_pay_date)}`}
                      </div>
                      {s.installed_on && (
                        <div className="muted" style={{ fontSize: "0.78rem" }}>
                          Installed {day(s.installed_on)}{" "}
                          <button className="small ghost link" onClick={() => setInstalling({ id: s.id, on: s.installed_on! })}>change</button>
                        </div>
                      )}
                      {installing?.id === s.id && (
                        <div className="install-row">
                          <label className="inline">Installed on
                            <input type="date" value={installing.on} max={today()} onChange={(e) => setInstalling({ id: s.id, on: e.target.value })} />
                          </label>
                          <button className="small" disabled={!installing.on} onClick={() => saveInstalled(s.id, installing.on)}>Save</button>
                          {s.installed_on && <button className="small ghost" onClick={() => saveInstalled(s.id, null)}>Clear</button>}
                          <button className="small ghost" onClick={() => setInstalling(null)}>Cancel</button>
                        </div>
                      )}
                      {payouts[s.id]?.length ? (
                        <ul className="payout-list">
                          {payouts[s.id].map((p) => (
                            <li key={p.id} className={p.status}>
                              <span>{p.label} · <b>{moneyExact(p.amount)}</b>
                                <span className="muted"> · {p.status === "paid" ? `paid ${p.paid_on ? day(p.paid_on) : ""}` : p.status === "pending" ? (p.expected_on ? `${p.expected_on < today() ? "was due" : "due"} ${day(p.expected_on)}` : "no date") : STATUS_LABEL[p.status].toLowerCase()}</span>
                              </span>
                              {p.status === "pending" && /install/i.test(p.label) && !s.installed_on && installing?.id !== s.id && (
                                <button className="small ghost" title="Enter the real install date" onClick={() => setInstalling({ id: s.id, on: today() })}>Installed</button>
                              )}
                              {p.status === "pending" && <button className="small ghost" onClick={() => setPayout(p, "paid")}>Paid</button>}
                              {p.status === "paid" && <button className="small ghost link" onClick={() => setPayout(p, "pending")} title="Not paid after all">Undo</button>}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </td>
                    <td className="actions-cell">
                      <div className="actions">
                        {s.status === "pending" && <button className="small" onClick={() => setStatus(s, "paid")}>{payouts[s.id]?.length ? "All paid" : "Paid"}</button>}
                        {s.status === "paid" && <button className="small ghost" onClick={() => setStatus(s, "clawed_back")}>Clawback</button>}
                        {(s.status === "paid" || s.status === "pending") && s.customer && (
                          <a className="button small ghost" title="Send this customer a referral link (Referrals by HS Finest)"
                            href={`https://firstknock.hsfinest.com/referrals/?customer=${encodeURIComponent(s.customer)}`}>Ask for referrals</a>
                        )}
                        {jobBySale && (jobBySale[s.id] ? (
                          <Link className="button small ghost" href={`/jobs/?job=${jobBySale[s.id].id}`} title="Open this sale's job">Job: {jobBySale[s.id].stage_label}</Link>
                        ) : s.status === "pending" && (
                          <button className="small ghost" onClick={() => trackJob(s)} title="Track it from signed to installed on the Jobs tab">Track job</button>
                        ))}
                        <button className="small ghost" onClick={() => setEditing(s.id)}>Edit</button>
                        <button className="small ghost" onClick={() => remove(s)} aria-label="Delete">✕</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
