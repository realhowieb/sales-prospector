import HsfMark from "@/components/HsfMark";
import { money, signedWhen, type Line } from "@/lib/api";

type Doc = { title: string; customer_name: string; address: string | null; items: Line[]; discount: number; tax_rate: number;
  subtotal: number; tax: number; total: number; deposit_due: number; terms: string; valid_until: string | null;
  signed_name: string | null; signed_at: string | null; signed_hash: string | null; signature?: string | null };

const longDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/** The quote as a document: what the customer reads and signs, and their signed copy. */
export default function QuoteDoc({ q, company, rep, phone }: { q: Doc; company: string; rep: string; phone?: string }) {
  return (
    <div className="panel">
      <div className="doc-head">
        <div>
          <HsfMark size={36} />
          <h1>{q.title}</h1>
          <div className="muted">For {q.customer_name}{q.address ? ` · ${q.address}` : ""}</div>
        </div>
        <div className="doc-from">
          <b>{company || rep}</b>
          {company && rep && <div className="muted">{rep}</div>}
          {phone && <div className="muted">{phone}</div>}
          {q.valid_until && <div className="muted" style={{ fontSize: "0.85rem" }}>Good until {longDate(q.valid_until)}</div>}
        </div>
      </div>
      <table className="doc-items">
        <thead><tr><th>Item</th><th className="n qty">Qty</th><th className="n qty">Price</th><th className="n">Amount</th></tr></thead>
        <tbody>
          {q.items.map((i, n) => (
            <tr key={n}><td>{i.desc}{i.qty !== 1 && <div className="muted" style={{ fontSize: "0.8rem" }}>{i.qty} × {money(i.price)}</div>}</td>
              <td className="n qty">{i.qty}</td><td className="n qty">{money(i.price)}</td><td className="n">{money(i.qty * i.price)}</td></tr>
          ))}
        </tbody>
      </table>
      <table className="sum-table" style={{ marginTop: 10 }}>
        <tbody>
          <tr><td>Subtotal</td><td>{money(q.subtotal)}</td></tr>
          {q.discount > 0 && <tr><td>Discount</td><td>−{money(q.discount)}</td></tr>}
          {q.tax > 0 && <tr><td>Tax ({q.tax_rate}%)</td><td>{money(q.tax)}</td></tr>}
          <tr className="total"><td>Total</td><td>{money(q.total)}</td></tr>
          {q.deposit_due > 0 && <tr><td>Deposit due at signing</td><td>{money(q.deposit_due)}</td></tr>}
        </tbody>
      </table>
      {q.terms && <><h3 style={{ marginBottom: 4 }}>Terms</h3><p className="terms" style={{ marginTop: 0 }}>{q.terms}</p></>}
      {q.signed_at && (
        <div className="signed-box" style={{ marginTop: 14 }}>
          <b>✓ Signed by {q.signed_name} on {signedWhen(q.signed_at)}</b>
          {q.signature && <img className="sig-img" src={q.signature} alt={`Signature of ${q.signed_name}`} />}
          {q.signed_hash && <span className="fine">Document fingerprint (SHA-256): {q.signed_hash}</span>}
        </div>
      )}
    </div>
  );
}
