"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePlan } from "@/lib/plan";
import { accountsLogoutUrl } from "@/lib/supabase";
import { useSession } from "./AuthGate";
import AccountMenu from "./AccountMenu";
import AppSwitcher from "./AppSwitcher";
import HsfMark from "./HsfMark";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/sales/", label: "Sales" },
  { href: "/jobs/", label: "Jobs" },
  { href: "/rules/", label: "Payout rules" },
  { href: "/audit/", label: "Paycheck audit" },
  { href: "/settings/", label: "Goal & taxes" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  const { pro, loaded } = usePlan();
  if (!session || pathname.startsWith("/s/")) return null;  // the customer status page stands alone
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
        <AppSwitcher current="payday" />
        {loaded && <Link href="/plan/" className={pro ? "plan-pill pro" : "plan-pill"}>{pro ? "Sales Pro" : "⭐ Upgrade"}</Link>}
        <AccountMenu email={session.user.email ?? ""} onSignOut={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))}
          extra={<Link role="menuitem" className="acct-item" href="/plan/">Plan &amp; billing</Link>} />
      </div>
    </header>
  );
}
