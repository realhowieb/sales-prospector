import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  // Installable to the phone's home screen (Add to Home Screen / Install app), like FirstKnock.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Booked", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  title: "Booked",
  description: "Pick a time that works for you.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#6a43d6" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main>{children}</main>
      </body>
    </html>
  );
}
