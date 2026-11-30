import type { Metadata, Viewport } from "next";
import AuthGate from "@/components/AuthGate";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  // Installable to the phone's home screen (Add to Home Screen / Install app), like FirstKnock.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Crew", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  title: "Crew",
  description: "Teams, leaderboards and contests for door-to-door sales managers and their reps.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#2f5bd3" };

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
