"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ACCOUNTS_URL, accountsLogoutUrl } from "@/lib/supabase";
import { useSession } from "./AuthGate";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/sales/", label: "Sales" },
  { href: "/settings/", label: "Goal & taxes" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  if (!session) return null;
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <span aria-hidden>💵</span> Payday <small>by HS Finest</small>
      </Link>
      <nav>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={pathname === l.href ? "active" : ""}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="account">
        <a className="muted email" href={`${ACCOUNTS_URL}/`} title="Your HS Finest account">{session.user.email}</a>
        <button className="ghost" onClick={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))}>
          Sign out
        </button>
      </div>
    </header>
  );
}
