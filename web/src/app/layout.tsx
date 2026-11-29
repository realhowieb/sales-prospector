import type { Metadata, Viewport } from "next";
import AuthGate from "@/components/AuthGate";
import InstallApp from "@/components/InstallApp";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "FirstKnock",
  description: "Find businesses that are opening, moving or changing hands — before anyone else knocks.",
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "FirstKnock", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#c6432a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <InstallApp />
        <AuthGate>
          <Nav />
          <main>{children}</main>
        </AuthGate>
      </body>
    </html>
  );
}
