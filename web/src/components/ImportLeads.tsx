"use client";

import { useRef, useState } from "react";
import { api, parseCsv, type PipelineEntry } from "@/lib/api";
import { addressFromNote, shrinkPhoto } from "@/lib/field";

export type ListRow = { name: string; address: string; city: string; zip: string; phone: string; category: string; contact: string; email: string; website: string };

const MISSING = /^(n\/?a|not available|none|null|unknown|-+)$/i;
const VAGUE = /^(nonclassified establishments?|unclassified|other|misc(ellaneous)?)$/i;
const clean = (v: string | undefined) => { const s = (v ?? "").trim(); return MISSING.test(s) ? "" : s; };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);

/** Which column means what, whatever the list calls it ("Company Name", "Primary SIC Description", "Executive First Name"…). */
const PICK: Record<keyof ListRow | "first" | "last", RegExp> = {
  name: /^(company(name)?|business(name)?|name|dba|account(name)?|organization|firm|legalname|companyname)$/,
  address: /^(address|street|streetaddress|address1|addressline1|mailingaddress|locationaddress|siteaddress)$/,
  city: /^(city|locationcity|town)$/,
  zip: /^(zip|zipcode|postal|postalcode|locationzipcode|zip5)$/,
  phone: /^(phone|phonenumber|telephone|tel|mainphone|businessphone|contactphone)$/,
  category: /^(category|industry|type|businesstype|primarysicdescription|sicdescription|naicsdescription|sic|description|kind)$/,
  contact: /^(contact|contactname|owner|ownername|executive|executivename|fullname)$/,
  first: /^(executivefirstname|firstname|contactfirstname|ownerfirstname|first)$/,
  last: /^(executivelastname|lastname|contactlastname|ownerlastname|last)$/,
  email: /^(email|emailaddress|contactemail)$/,
  website: /^(website|web|url|site|homepage)$/,
};

/** CSV rows (any headers) -> list rows. */
export function rowsFromCsv(records: Record<string, string>[]): ListRow[] {
  if (!records.length) return [];
  const headers = Object.keys(records[0]);
  const col = (k: keyof typeof PICK) => headers.find((h) => PICK[k].test(norm(h)));
  const c = Object.fromEntries((Object.keys(PICK) as (keyof typeof PICK)[]).map((k) => [k, col(k)])) as Record<keyof typeof PICK, string | undefined>;
  return records.map((r) => {
    const get = (k: keyof typeof PICK) => (c[k] ? clean(r[c[k]!]) : "");
    const contact = get("contact") || [get("first"), get("last")].filter(Boolean).join(" ");
    return { name: get("name"), address: get("address"), city: get("city"), zip: get("zip"), phone: get("phone"),
      category: get("category"), contact, email: get("email"), website: get("website") };
  }).filter((r) => r.name);
}

const keyOf = (name: string, address: string) => `${norm(name)}|${norm(address).slice(0, 12)}`;

/**
 * Finds leads already in the pipeline: the same name at the same address, or the same name when the
 * new row has no address. A lead's address is its Address box, or the one in its note.
 */
export function pipelineMatcher(existing: PipelineEntry[]) {
  const have = new Map<string, PipelineEntry>();
  const haveNames = new Map<string, PipelineEntry>();
  for (const e of existing) {
    have.set(keyOf(e.name || "", e.address || addressFromNote(e.note || "")), e);
    haveNames.set(norm(e.name || ""), e);
  }
  return (name: string, address: string): PipelineEntry | undefined =>
    have.get(keyOf(name, address)) ?? (address ? undefined : haveNames.get(norm(name)));
}

/** Import a lead list: a CSV file (any columns) or photos of a list, previewed before anything is saved. */
export default function ImportLeads({ existing, onDone, onClose, onOwnExport }: {
  existing: PipelineEntry[]; onDone: (n: number) => void; onClose: () => void;
  onOwnExport: (file: File) => void;   // a CSV FirstKnock exported (has prospect_id and stage): restore it as is
}) {
  const [rows, setRows] = useState<ListRow[]>([]);
  const [skipDupes, setSkipDupes] = useState(true);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const csv = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);

  const known = pipelineMatcher(existing);
  const dupe = (r: ListRow) => Boolean(known(r.name, r.address));
  const seen = new Set<string>();
  const unique = rows.filter((r) => { const k = keyOf(r.name, r.address); if (seen.has(k)) return false; seen.add(k); return true; });
  const toImport = unique.filter((r) => !(skipDupes && dupe(r)));

  async function fromCsv(file: File) {
    setMsg(null);
    const records = parseCsv(await file.text());
    if (records.length && "prospect_id" in records[0] && "stage" in records[0]) return onOwnExport(file);
    const got = rowsFromCsv(records);
    if (!got.length) return setMsg({ kind: "error", text: "Couldn't find a company name column in that file. It needs a column like Company Name, Business or Name." });
    setRows((prev) => [...prev, ...got]);
    setMsg({ kind: "ok", text: `Read ${got.length} businesses from ${file.name}. Check them below, then import.` });
  }

  async function fromPhotos(files: FileList) {
    let added = 0;
    for (const [i, f] of [...files].entries()) {
      setBusy(`Reading photo ${i + 1} of ${files.length}… (a long list takes up to a minute)`);
      try {
        const r = await api<{ rows: ListRow[] }>("/v1/pipeline-read-list", { method: "POST", body: { image: await shrinkPhoto(f, 2000), media_type: "image/jpeg" } });
        const got = r.rows.map((x) => ({ ...x, phone: clean(x.phone) })).filter((x) => x.name);
        added += got.length;
        setRows((prev) => [...prev, ...got]);
      } catch (e) {
        setMsg({ kind: "error", text: (e as Error).message });
      }
    }
    setBusy("");
    if (photo.current) photo.current.value = "";
    if (added) setMsg({ kind: "ok", text: `Read ${added} businesses. Photos can misread a letter or digit, so glance over names and addresses before importing. (Photos aren't kept.)` });
  }

  async function doImport() {
    let done = 0;
    for (const r of toImport) {
      setBusy(`Importing ${done + 1} of ${toImport.length}…`);
      const address = [r.address, [r.city, r.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      const id = `import-${slug(`${r.name} ${r.address || r.city}`)}`;
      const note = [r.contact && `Contact: ${r.contact}`, r.email && `Email: ${r.email}`, r.website && `Web: ${r.website}`].filter(Boolean).join("\n");
      try {
        await api(`/v1/pipeline/${encodeURIComponent(id)}`, { method: "PUT", body: {
          name: r.name, category: r.category && !VAGUE.test(r.category) ? r.category : "New business", stage: "New lead", note,
          next_follow_up: null, address: address || null, phone: r.phone || null, ...(r.email ? { email: r.email.slice(0, 200) } : {}),
        } });
        done++;
      } catch (e) {
        setMsg({ kind: "error", text: `Stopped after ${done} of ${toImport.length}: ${(e as Error).message}` });
        break;
      }
    }
    setBusy("");
    if (done) onDone(done);
  }

  return (
    <div className="panel import-leads">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <b>Import a lead list</b>
        <button className="ghost small" onClick={onClose}>Close</button>
      </div>
      <p className="muted" style={{ margin: "4px 0 10px", fontSize: "0.85rem" }}>
        A CSV file with any columns (from Excel: File → Save As → CSV), or photos and screenshots of a list. Nothing is saved until you import.
      </p>
      <div className="row">
        <button onClick={() => csv.current?.click()} disabled={Boolean(busy)}>📄 Choose a CSV file</button>
        <button className="ghost" onClick={() => photo.current?.click()} disabled={Boolean(busy)}>📷 Photos of a list</button>
        <input ref={csv} type="file" accept=".csv,text/csv" hidden aria-label="CSV file of leads" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) fromCsv(f); }} />
        <input ref={photo} type="file" accept="image/*" multiple hidden aria-label="Photos of the lead list" onChange={(e) => e.target.files?.length && fromPhotos(e.target.files)} />
        {rows.length > 0 && <button className="ghost small" onClick={() => { setRows([]); setMsg(null); }}>Start over</button>}
      </div>
      {busy && <p className="muted">{busy}</p>}
      {msg && <div className={`notice ${msg.kind}`} style={{ marginTop: 10 }}>{msg.text}</div>}

      {unique.length > 0 && (
        <>
          <div className="row" style={{ margin: "12px 0 6px" }}>
            <b>{toImport.length} to import</b>
            {unique.some(dupe) && (
              <label className="check-label"><input type="checkbox" checked={skipDupes} onChange={(e) => setSkipDupes(e.target.checked)} />
                Skip {unique.filter(dupe).length} already in your pipeline</label>
            )}
            <span style={{ flex: 1 }} />
            <button disabled={!toImport.length || Boolean(busy)} onClick={doImport}>Import {toImport.length} lead{toImport.length === 1 ? "" : "s"}</button>
          </div>
          <div className="scroll import-preview">
            <table>
              <thead><tr><th>Business</th><th>Address</th><th>Phone</th><th>Type</th><th>Contact</th></tr></thead>
              <tbody>
                {unique.map((r, i) => (
                  <tr key={i} className={skipDupes && dupe(r) ? "dupe" : ""}>
                    <td><b>{r.name}</b>{dupe(r) && <span className="tag">already have</span>}</td>
                    <td>{[r.address, r.city, r.zip].filter(Boolean).join(", ")}</td>
                    <td className="nowrap">{r.phone}</td>
                    <td>{VAGUE.test(r.category) ? <span className="muted">{r.category}</span> : r.category}</td>
                    <td>{r.contact}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
