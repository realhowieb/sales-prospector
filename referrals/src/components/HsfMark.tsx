/**
 * The HS Finest mark (the rising "H" with a gold spark), in Referrals' colors. Every HS Finest app uses the
 * same shape in its own color; the account site (accounts/src/lib/logo.tsx) has the green original.
 */
export default function HsfMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="hsf-mark">
      <defs>
        <linearGradient id="hsf-referrals" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ec6a8f" />
          <stop offset="1" stopColor="#9b1d48" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="46" height="46" rx="12" fill="url(#hsf-referrals)" />
      <path d="M15 19v16M32 12v23" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M15 27h17" stroke="#fff" strokeWidth="5" strokeLinecap="round" />
      <path d="M39.5 6.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.2z" fill="#ffd166" />
    </svg>
  );
}
