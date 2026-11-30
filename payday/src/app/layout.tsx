import type { Metadata, Viewport } from "next";
import AuthGate from "@/components/AuthGate";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  // Installable to the phone's home screen (Add to Home Screen / Install app), like FirstKnock.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Payday", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  title: "Payday",
  description: "Commission tracking for door-to-door reps: every sale, every payout, your goal and your tax money.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1f7a4d" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthGate>
          <Nav />
          <main>{children}</main>
        </AuthGate>
      </body>
    </html>
  );
}
