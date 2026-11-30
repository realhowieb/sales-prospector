"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePlan } from "@/lib/plan";
import { ACCOUNTS_URL, accountsLogoutUrl } from "@/lib/supabase";
import { useSession } from "./AuthGate";
import HsfMark from "./HsfMark";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/sales/", label: "Sales" },
  { href: "/rules/", label: "Payout rules" },
  { href: "/audit/", label: "Paycheck audit" },
  { href: "/settings/", label: "Goal & taxes" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  const { pro, loaded } = usePlan();
  if (!session) return null;
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <HsfMark /> <span>Payday <small>by HS Finest</small></span>
      </Link>
      <nav>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={pathname === l.href ? "active" : ""}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="account">
        {loaded && <Link href="/plan/" className={pro ? "plan-pill pro" : "plan-pill"}>{pro ? "Sales Pro" : "⭐ Upgrade"}</Link>}
        <a className="muted email" href={`${ACCOUNTS_URL}/`} title="Your HS Finest account">{session.user.email}</a>
        <button className="ghost" onClick={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))}>
          Sign out
        </button>
      </div>
    </header>
  );
}
