import type { Metadata, Viewport } from "next";
import "./globals.css";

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
          <a className="brand" href="/">
            <span className="mark">HSF</span> HS Finest <span className="sub">account</span>
          </a>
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
