"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { accountsLogoutUrl } from "@/lib/supabase";
import { useSession } from "./AuthGate";
import AccountMenu from "./AccountMenu";
import AppSwitcher from "./AppSwitcher";
import HsfMark from "./HsfMark";

const LINKS = [
  { href: "/", label: "Leaderboard" },
  { href: "/contests/", label: "Contests" },
  { href: "/jobs/", label: "Jobs" },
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
        <AppSwitcher current="crew" />
        <AccountMenu email={session.user.email ?? ""} onSignOut={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))} />
      </div>
    </header>
  );
}
