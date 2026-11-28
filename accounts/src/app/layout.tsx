import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HS Finest account",
  description: "One sign-in for Stock Scanner, FirstKnock and TollGuard.",
  robots: { index: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <a className="brand" href="/">
            <span className="mark" aria-hidden="true">HSF</span> HS Finest <span className="sub">account</span>
          </a>
        </header>
        <main>{children}</main>
        <footer className="foot">
          <a href="https://hsfinest.com">hsfinest.com</a> · Stock Scanner · FirstKnock · TollGuard
        </footer>
      </body>
    </html>
  );
}
