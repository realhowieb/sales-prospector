"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { accountsLogoutUrl, ssoEnabled, supabase } from "@/lib/supabase";
import { usePlan } from "@/lib/plan";
import { saveTrade, TRADES, useTrade } from "@/lib/trades";
import { useSession } from "./AuthGate";
import AccountMenu from "./AccountMenu";
import AppSwitcher from "./AppSwitcher";
import HsfMark from "./HsfMark";
import { PIPELINE_PATHS } from "./PipelineTabs";

const LINKS = [
  { href: "/today/", label: "Today" },
  { href: "/leads/", label: "Trigger Leads" },
  { href: "/discover/", label: "Discover" },
  { href: "/spots/", label: "Spots" },
  { href: "/pipeline/", label: "My Pipeline" },
  { href: "/route/", label: "Route" },
  { href: "/alerts/", label: "Lead email" },
  { href: "/stats/", label: "My stats" },
];

export default function Nav() {
  const session = useSession();
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const trade = useTrade();
  const { pro } = usePlan();
  if (!session || pathname.startsWith("/r/")) return null;  // the public referral page stands alone
  return (
    <header className="topbar">
      <Link href="/today/" className="brand">
        <HsfMark /> <span>FirstKnock <small>by HS Finest</small></span>
      </Link>
      <nav>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={pathname === l.href || (l.href === "/pipeline/" && PIPELINE_PATHS.some((p) => pathname.startsWith(p))) ? "active" : ""}>
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="account">
        <AppSwitcher current="firstknock" />
        <Link href="/account/" className={pro ? "plan-pill pro" : "plan-pill"}>{pro ? "Sales Pro" : "⭐ Upgrade"}</Link>
        <select className="trade-pick" aria-label="What you sell" title="What you sell — leads are ranked for this"
          value={trade.id}
          onChange={async (e) => {
            try {
              await saveTrade(e.target.value);
              router.refresh();
            } catch (err) {
              alert((err as Error).message);
            }
          }}>
          {TRADES.map((t) => <option key={t.id} value={t.id}>{t.emoji} {t.label}</option>)}
        </select>
        <AccountMenu
          email={session.user.email ?? ""}
          extra={<Link role="menuitem" className="acct-item" href="/account/">Plan &amp; billing</Link>}
          onSignOut={async () => {
            // With HS Finest sign-in, signing out here signs you out of every HS Finest app.
            if (ssoEnabled) return location.assign(accountsLogoutUrl(`${location.origin}/welcome/`));
            await supabase.auth.signOut();
            router.replace("/login/");
          }}
        />
      </div>
    </header>
  );
}
