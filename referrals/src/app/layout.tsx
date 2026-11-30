import type { Metadata, Viewport } from "next";
import AuthGate from "@/components/AuthGate";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  // Installable to the phone's home screen (Add to Home Screen / Install app), like FirstKnock.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Referrals", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  title: "Referrals",
  description: "Happy customers send you their friends, and every one lands in your FirstKnock pipeline.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#be2d5c" };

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
