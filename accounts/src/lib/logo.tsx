"use client";

/**
 * The HS Finest logo: a rounded green tile with a rising "H" (the right post taller: on the way up, the
 * finest) and a small gold spark at the top right. Drawn as shapes, so it looks the same everywhere and needs no font.
 * `Logo` is the mark plus the wordmark; `Loading` is the mark breathing while a page loads.
 */
import { useId } from "react";

export function Mark({ size = 32, title }: { size?: number; title?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role={title ? "img" : undefined} aria-hidden={title ? undefined : true}
      aria-label={title} className="hsf-mark">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1f9a6f" />
          <stop offset="1" stopColor="#0b4a37" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="46" height="46" rx="12" fill={`url(#g${id})`} />
      {/* H: the right post rises above the left (on the way up) */}
      <path d="M15 19v16M32 12v23" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M15 27h17" stroke="#fff" strokeWidth="5" strokeLinecap="round" />
      {/* spark */}
      <path className="hsf-spark" d="M39.5 6.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.2z" fill="#ffd166" />
    </svg>
  );
}

export function Logo({ sub }: { sub?: string }) {
  return (
    <span className="hsf-logo">
      <Mark size={30} />
      <span className="hsf-word">HS <b>Finest</b></span>
      {sub && <span className="hsf-sub">{sub}</span>}
    </span>
  );
}

/** Shown while a page gets ready: the mark gently pulsing, with an optional line underneath. */
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="hsf-loading" role="status" aria-live="polite">
      <span className="hsf-loading-mark"><Mark size={56} /></span>
      <span className="muted">{label}…</span>
    </div>
  );
}
