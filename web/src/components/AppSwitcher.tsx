"use client";

import { useEffect, useRef, useState } from "react";
import { ACCOUNTS_URL } from "@/lib/supabase";

/**
 * The HS Finest app switcher: a grid button in the top bar that opens every HS Finest app. The apps share
 * one sign-in, so switching never asks to sign in again. Same component in every HS Finest sales app.
 */
type Key = "firstknock" | "payday" | "crew" | "miles" | "referrals" | "booked" | "closer" | "scanner" | "tollguard";
const APPS: { key: Key; name: string; what: string; href: string; color: string; icon: React.ReactNode }[] = [
  { key: "firstknock", name: "FirstKnock", what: "Leads opening near you", href: "https://firstknock.hsfinest.com/today/", color: "#d4572a",
    icon: <><path d="M3 21h18" /><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17" /><path d="M14 12h.01" /></> },
  { key: "payday", name: "Payday", what: "Your commissions", href: "https://payday.hsfinest.com/", color: "#1f8a57",
    icon: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></> },
  { key: "crew", name: "Crew", what: "Team leaderboards", href: "https://crew.hsfinest.com/", color: "#2f5bd3",
    icon: <><path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0V4z" /><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4" /></> },
  { key: "miles", name: "Miles", what: "Miles & expenses", href: "https://miles.hsfinest.com/", color: "#c27c0e",
    icon: <><path d="M4 19 9 5M20 19 15 5M12 6v2M12 11v2M12 16v2" /></> },
  { key: "referrals", name: "Referrals", what: "Customers send friends", href: "https://referrals.hsfinest.com/", color: "#c43a66",
    icon: <><circle cx="8" cy="8" r="3" /><circle cx="17" cy="16" r="3" /><path d="M10.5 9.5 14.5 14" /><path d="M3 20c.6-2.6 2.6-4 5-4M21 9c-.6-2.6-2.6-4-5-4" /></> },
  { key: "booked", name: "Booked", what: "Booking link", href: "https://booked.hsfinest.com/", color: "#6a43d6",
    icon: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /><path d="m9 15 2 2 4-4" /></> },
  { key: "closer", name: "Closer", what: "Quotes signed on screen", href: "https://closer.hsfinest.com/", color: "#0b7f8f",
    icon: <><path d="M4 20h16" /><path d="M5 16c2-1 3-5 5-5s1 4 3 4 2-3 4-3" /><path d="m15 4 5 5-6 6H9v-5z" /></> },
  { key: "scanner", name: "Stock Scanner", what: "Daily stock scans", href: "https://app.hsfinest.com/today", color: "#0e7a5a",
    icon: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></> },
  { key: "tollguard", name: "TollGuard", what: "Tolls and tickets", href: "https://accounts.hsfinest.com/tollguard/", color: "#1e4fa8",
    icon: <><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></> },
];

export default function AppSwitcher({ current }: { current: Key }) {
  const [open, setOpen] = useState(false);
  const [phoneTop, setPhoneTop] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // On a phone the button isn't at the screen's edge: open the menu across the screen, just below it.
  function toggle() {
    const r = box.current?.getBoundingClientRect();
    setPhoneTop(r && window.innerWidth <= 720 ? Math.round(r.bottom + 8) : null);
    setOpen(!open);
  }

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  return (
    <div className="app-switch" ref={box}>
      <button type="button" className="ghost app-switch-btn" aria-label="Apps" aria-haspopup="true" aria-expanded={open} onClick={toggle}
        title="Switch to another HS Finest app">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
          {[5, 12, 19].flatMap((y) => [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="2" />))}
        </svg>
        <span>Apps</span>
      </button>
      {open && (
        <div className={`app-switch-menu${phoneTop !== null ? " phone" : ""}`} role="menu" aria-label="HS Finest apps"
          style={phoneTop !== null ? { top: phoneTop } : undefined}>
          <p className="app-switch-head">HS Finest apps <span>· one sign-in</span></p>
          <div className="app-switch-grid">
            {APPS.map((a) => (
              <a key={a.key} role="menuitem" href={a.href} className={`app-switch-item${a.key === current ? " here" : ""}`}
                aria-current={a.key === current ? "page" : undefined} onClick={(e) => { if (a.key === current) { e.preventDefault(); setOpen(false); } }}>
                <span className="app-switch-icon" style={{ background: a.color }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{a.icon}</svg>
                </span>
                <b>{a.name}</b>
                <small>{a.key === current ? "You're here" : a.what}</small>
              </a>
            ))}
          </div>
          <a className="app-switch-account" role="menuitem" href={`${ACCOUNTS_URL || "https://accounts.hsfinest.com"}/`}>Your HS Finest account →</a>
        </div>
      )}
    </div>
  );
}
