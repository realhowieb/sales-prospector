"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import PipelineTabs from "@/components/PipelineTabs";
import { api, referralLink as linkFor, shortDay as day, type ReferralProfile as Profile, type Referral, type Referrer } from "@/lib/api";
import { FREE_LIMITS, usePlan } from "@/lib/plan";

const FREE_LINKS = FREE_LIMITS.referral_links;

type Data = { referrers: Referrer[]; referrals: Referral[]; profile: Profile };
const blank = { customer_name: "", customer_contact: "", reward: "", note: "" };

/** The text a customer gets with their link. */
function message(r: Referrer, p: Profile): string {
  const me = p.display_name ? `${p.display_name}${p.company ? ` at ${p.company}` : ""}` : "me";
  const first = r.customer_name.split(" ")[0];
  return `Hi ${first}, thanks again for your business! If you know anyone who could use the same, this link sends them to ${me}`
    + `${r.reward ? ` (and you get ${r.reward} when they sign up)` : ""}: ${linkFor(r.code)}`;
}

function Share({ r, p }: { r: Referrer; p: Profile }) {
  const [copied, setCopied] = useState("");
  const link = linkFor(r.code);
  const text = message(r, p);
  const copy = async (what: string, value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(what); setTimeout(() => setCopied(""), 2000); } catch {}
  };
  const phone = (r.customer_contact || "").replace(/[^\d+]/g, "");
  const email = /@/.test(r.customer_contact || "") ? r.customer_contact! : "";
  return (
    <div className="share-box">
      <div className="share-link">
        <input readOnly value={link} aria-label={`Referral link for ${r.customer_name}`} onFocus={(e) => e.target.select()} />
        <button type="button" className="small" onClick={() => copy("link", link)}>{copied === "link" ? "Copied" : "Copy link"}</button>
      </div>
      <div className="row">
        <a className="button small" href={`sms:${phone}?&body=${encodeURIComponent(text)}`}>💬 Text it</a>
        <a className="button small ghost" href={`mailto:${email}?subject=${encodeURIComponent("Thanks! And a favor")}&body=${encodeURIComponent(text)}`}>✉️ Email it</a>
        <button type="button" className="small ghost" onClick={() => copy("text", text)}>{copied === "text" ? "Copied" : "Copy message"}</button>
      </div>
    </div>
  );
}

function YourPage() {
  const [p, setP] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  useEffect(() => { api<Profile>("/v1/referral-profile").then(setP).catch((e) => setMsg({ kind: "error", text: e.message })); }, []);
  if (!p) return msg ? <div className="notice error">{msg.text}</div> : null;
  return (
    <section id="your-page" style={{ marginTop: 24 }}>
      <h2>Your referral page</h2>
      <p className="muted" style={{ marginTop: 0 }}>What a customer&apos;s friend sees when they open a referral link. Your email and phone are never shown.</p>
      <form className="panel form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          setP(await api<Profile>("/v1/referral-profile", { method: "PUT", body: p }));
          setMsg({ kind: "ok", text: "Saved. Your links show this now." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}>
        <label>Your name<input value={p.display_name} onChange={(e) => setP({ ...p, display_name: e.target.value })} maxLength={80} placeholder="Howie" /></label>
        <label>Company<input value={p.company} onChange={(e) => setP({ ...p, company: e.target.value })} maxLength={80} placeholder="Acme Solar" /></label>
        <label className="wide">A line about what you do <span className="muted">(optional)</span>
          <input value={p.blurb} onChange={(e) => setP({ ...p, blurb: e.target.value })} maxLength={300} placeholder="Solar for homes on the Peninsula: free estimate, no pressure." />
        </label>
        <div className="row wide">
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {msg && <span className={`notice ${msg.kind}`}>{msg.text}</span>}
        </div>
      </form>
      <section className="panel" style={{ marginTop: 14 }}>
        <p className="muted" style={{ marginTop: 0 }}>Preview</p>
        <h2 style={{ margin: "0 0 4px" }}>Maria recommends {p.display_name || "you"}{p.company ? ` at ${p.company}` : ""}</h2>
        {p.blurb && <p style={{ margin: 0 }}>{p.blurb}</p>}
      </section>
    </section>
  );
}

export default function Links() {
  const { pro } = usePlan();
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState(blank);
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await api<Data>("/v1/referrers"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    // Opened from Payday or FirstKnock ("Ask for referrals"): start a link for that customer.
    const q = new URLSearchParams(location.search);
    if (q.has("new") || q.get("customer")) {
      setForm({ ...blank, customer_name: q.get("customer") ?? "", customer_contact: q.get("contact") ?? "" });
      setOpen(true);
      history.replaceState(null, "", "/referrals/");
    }
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create");
    setError("");
    try {
      const r = await api<Referrer>("/v1/referrers", { method: "POST", body: form });
      setForm(blank);
      setOpen(false);
      setFresh(r.id);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function toggle(r: Referrer) {
    setBusy(`t${r.id}`);
    try {
      await api(`/v1/referrers/${r.id}`, { method: "PUT", body: { ...r, active: !r.active } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function reward(x: Referral, status: Referral["reward_status"]) {
    setBusy(`r${x.id}`);
    try {
      await api(`/v1/referrals/${x.id}/reward`, { method: "PUT", body: { reward_status: status } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const refs = data?.referrals ?? [];
  const owed = refs.filter((x) => x.reward_status === "owed");
  const won = refs.filter((x) => x.stage === "Won").length;
  const noProfile = data && !data.profile.display_name;
  return (
    <div className="page">
      <PipelineTabs />
      <h1>Referral links</h1>
      <p className="lede">Give each happy customer a link to share. Their friends leave their details on your page and land in your pipeline as 🤝 Referral leads, ready to call.</p>
      {error && <div className="notice error">{error}{/Free accounts/.test(error) && <> <Link href="/account/">See plans</Link></>}</div>}
      {noProfile && (
        <div className="notice info">Add your name and company under <a href="#your-page">Your referral page</a> first, so friends know who they&apos;re signing up with.</div>
      )}

      {data && (
        <div className="stats">
          <div className="stat"><b>{data.referrers.filter((r) => r.active).length}</b><span>Links on</span></div>
          <div className="stat"><b>{refs.length}</b><span>Friends referred</span></div>
          <div className="stat good"><b>{won}</b><span>Won</span></div>
          <div className={`stat${owed.length ? " warn" : ""}`}><b>{owed.length}</b><span>Rewards owed</span></div>
        </div>
      )}

      {owed.length > 0 && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <h2>Rewards you owe</h2>
          <ul className="ref-people">
            {owed.map((x) => {
              const by = data!.referrers.find((r) => r.id === x.referrer_id);
              return (
                <li key={x.id}>
                  <span><b>{by?.customer_name}</b> referred {x.name} <span className="muted">· {by?.reward || "a reward"}</span></span>
                  <button className="small" disabled={busy === `r${x.id}`} onClick={() => reward(x, "paid")}>Mark paid</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!open ? (
        <button onClick={() => setOpen(true)} disabled={!data}>+ New referral link</button>
      ) : (
        <form className="panel form" onSubmit={create}>
          <label>Customer&apos;s name<input value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} required maxLength={120} placeholder="Maria Lopez" /></label>
          <label>Their phone or email <span className="muted">(to send it)</span><input value={form.customer_contact} onChange={(e) => setForm({ ...form, customer_contact: e.target.value })} maxLength={120} placeholder="650-555-0100" /></label>
          <label>Reward for them <span className="muted">(optional)</span><input value={form.reward} onChange={(e) => setForm({ ...form, reward: e.target.value })} maxLength={120} placeholder="$50 gift card" /></label>
          <label>Note <span className="muted">(only you see it)</span><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={300} placeholder="Installed Nov 20" /></label>
          <div className="row wide">
            <button type="submit" disabled={busy === "create" || !form.customer_name.trim()}>{busy === "create" ? "Making…" : "Make the link"}</button>
            <button type="button" className="ghost" onClick={() => setOpen(false)}>Cancel</button>
            {!pro && <span className="muted">Free: {FREE_LINKS} links on at a time.</span>}
          </div>
        </form>
      )}

      <div className="ref-grid">
        {data?.referrers.map((r) => {
          const mine = refs.filter((x) => x.referrer_id === r.id);
          return (
            <article key={r.id} className="panel ref-card">
              <header>
                <b>{r.customer_name}</b>
                {!r.active && <span className="tag">Off</span>}
                <span className="muted" style={{ fontSize: "0.85rem" }}>since {day(r.created_at)}{r.reward ? ` · reward: ${r.reward}` : ""}</span>
              </header>
              {(fresh === r.id || mine.length === 0) && r.active && <Share r={r} p={data.profile} />}
              {mine.length > 0 && (
                <ul className="ref-people">
                  {mine.map((x) => (
                    <li key={x.id}>
                      <span><b>{x.name}</b> <span className="muted">· {day(x.created_at)} · {x.stage}</span>
                        <div className="muted" style={{ fontSize: "0.82rem" }}>{[x.phone, x.email].filter(Boolean).join(" · ")}</div></span>
                      <span className="row" style={{ gap: 6 }}>
                        {x.reward_status === "owed" && <span className="tag owed">Reward owed</span>}
                        {x.reward_status === "paid" && <span className="tag paid">Reward paid {day(x.reward_paid_on)}</span>}
                        <Link className="small" href="/pipeline/?source=referral">Open in pipeline</Link>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="row">
                {mine.length > 0 && r.active && fresh !== r.id && <button className="small ghost" onClick={() => setFresh(r.id)}>Share again</button>}
                <button className="small ghost" disabled={busy === `t${r.id}`} onClick={() => toggle(r)}>{r.active ? "Turn off link" : "Turn back on"}</button>
              </div>
            </article>
          );
        })}
      </div>
      {data && data.referrers.length === 0 && !open && <p className="muted">No links yet. Make one for your last happy customer.</p>}
      <YourPage />
    </div>
  );
}
