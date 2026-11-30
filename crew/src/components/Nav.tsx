"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ACCOUNTS_URL, accountsLogoutUrl } from "@/lib/supabase";
import { useSession } from "./AuthGate";
import HsfMark from "./HsfMark";

const LINKS = [
  { href: "/", label: "Leaderboard" },
  { href: "/contests/", label: "Contests" },
  { href: "/team/", label: "Team" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  if (!session || pathname.startsWith("/welcome")) return null;
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <HsfMark /> <span>Crew <small>by HS Finest</small></span>
      </Link>
      <nav>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={pathname === l.href ? "active" : ""}>{l.label}</Link>
        ))}
      </nav>
      <div className="account">
        <a className="muted email" href={`${ACCOUNTS_URL}/`} title="Your HS Finest account">{session.user.email}</a>
        <button className="ghost" onClick={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))}>Sign out</button>
      </div>
    </header>
  );
}
