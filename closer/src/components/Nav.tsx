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
  { href: "/", label: "Quotes" },
  { href: "/quote/", label: "New quote" },
  { href: "/settings/", label: "Your details" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  const { pro, loaded } = usePlan();
  if (!session || pathname.startsWith("/q/")) return null;  // the signing page stands alone
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <HsfMark /> <span>Closer <small>by HS Finest</small></span>
      </Link>
      <nav>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={pathname === l.href ? "active" : ""}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="account">
        <AppSwitcher current="closer" />
        {loaded && <Link href="/plan/" className={pro ? "plan-pill pro" : "plan-pill"}>{pro ? "Sales Pro" : "⭐ Upgrade"}</Link>}
        <AccountMenu email={session.user.email ?? ""} onSignOut={() => location.assign(accountsLogoutUrl(`${location.origin}/welcome/`))}
          extra={<Link role="menuitem" className="acct-item" href="/plan/">Plan &amp; billing</Link>} />
      </div>
    </header>
  );
}
