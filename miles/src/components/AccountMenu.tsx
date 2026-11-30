"use client";

import { useEffect, useRef, useState } from "react";
import { ACCOUNTS_URL } from "@/lib/supabase";

/**
 * The account button in the top bar: the person's initial in a circle. It opens their email, a link to
 * their HS Finest account and Sign out. Same component in FirstKnock, Payday, Crew and Miles.
 */
export default function AccountMenu({ email, onSignOut, extra }: { email: string; onSignOut: () => void; extra?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const initial = (email.trim()[0] || "?").toUpperCase();
  return (
    <div className="acct-menu" ref={box}>
      <button type="button" className="acct-btn" aria-label="Your account" aria-haspopup="true" aria-expanded={open}
        title={email} onClick={() => setOpen(!open)}>
        {initial}
      </button>
      {open && (
        <div className="acct-pop" role="menu" aria-label="Your account">
          <div className="acct-who">
            <span className="acct-btn big" aria-hidden="true">{initial}</span>
            <span><small>Signed in as</small><b>{email}</b></span>
          </div>
          {extra}
          <a role="menuitem" className="acct-item" href={`${ACCOUNTS_URL || "https://accounts.hsfinest.com"}/`}>Your HS Finest account</a>
          <button role="menuitem" type="button" className="acct-item" onClick={onSignOut}>Sign out</button>
          <p className="acct-note">Signing out signs you out of every HS Finest app.</p>
        </div>
      )}
    </div>
  );
}
