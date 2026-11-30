import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Logo } from "@/lib/logo";

export const metadata: Metadata = {
  title: "HSF account",
  description: "One sign-in for Stock Scanner, FirstKnock, Payday, Crew and TollGuard.",
  robots: { index: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="top-in">
            <a className="brand" href="/" aria-label="HS Finest account home"><Logo sub="Account" /></a>
            <a className="top-link" href="https://hsfinest.com">hsfinest.com</a>
          </div>
        </header>
        <main>{children}</main>
        <footer className="foot">
          <a href="https://hsfinest.com">hsfinest.com</a> · <a href="https://app.hsfinest.com">Stock Scanner</a> · <a href="https://firstknock.hsfinest.com">FirstKnock</a> ·{" "}
          <a href="https://payday.hsfinest.com">Payday</a> · <a href="https://crew.hsfinest.com">Crew</a> · TollGuard
        </footer>
      </body>
    </html>
  );
}
