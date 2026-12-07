"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/pipeline/", label: "Leads" },
  { href: "/bookings/", label: "Bookings" },
  { href: "/referrals/", label: "Referrals" },
  { href: "/calls/", label: "📞 Call ahead" },
];
export const PIPELINE_PATHS = TABS.map((t) => t.href).concat(["/bookings/hours/"]);

/** My Pipeline's tabs: your leads, callbacks people booked, and customer referral links (all feed the same pipeline). */
export default function PipelineTabs() {
  const pathname = usePathname() ?? "/";
  return (
    <nav className="sub-tabs" aria-label="My Pipeline">
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} className={pathname.startsWith(t.href) ? "active" : ""} aria-current={pathname.startsWith(t.href) ? "page" : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
