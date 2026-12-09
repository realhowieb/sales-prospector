import type { Metadata } from "next";

// The customer sees this page, not the rep: no "Payday" in the tab.
export const metadata: Metadata = { title: "Your install status", description: "Where your install stands, and who to call.",
  robots: { index: false, follow: false } };

export default function StatusLayout({ children }: { children: React.ReactNode }) {
  return children;
}
