import type { Metadata, Viewport } from "next";
import AuthGate from "@/components/AuthGate";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  // Installable to the phone's home screen (Add to Home Screen / Install app), like FirstKnock.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Miles", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  title: "Miles",
  description: "Business miles and expenses for field reps, and what they save you at tax time.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#b4650b" };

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
