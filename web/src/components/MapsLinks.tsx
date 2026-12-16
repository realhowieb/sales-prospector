"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BROWSER_PER_LINK, googleMapsLinks, MAX_PER_LINK, type Located } from "@/lib/field";

const SHORT_KEY = "fk.maps.browser";   // this phone opens Google Maps in the browser, not the app

/**
 * The "Open in Google Maps" buttons for a route. Phones without the Google Maps app open the links in the
 * browser, which drops stops past the 3rd waypoint, so the rep can switch this phone to shorter links.
 */
export default function MapsLinks({ stops, label, children }: { stops: Located[]; label: string; children?: ReactNode }) {
  const [short, setShort] = useState(false);
  useEffect(() => { try { setShort(localStorage.getItem(SHORT_KEY) === "1"); } catch {} }, []);
  const perLink = short ? BROWSER_PER_LINK : MAX_PER_LINK;
  const links = useMemo(() => googleMapsLinks(stops, perLink), [stops, perLink]);
  const pick = (on: boolean) => {
    setShort(on);
    try { if (on) localStorage.setItem(SHORT_KEY, "1"); else localStorage.removeItem(SHORT_KEY); } catch {}
  };
  return (
    <>
      <div className="row route-links">
        {links.map((href, i) => (
          <a key={href} className="button" href={href} target="_blank" rel="noopener noreferrer">
            🧭 {label} in Google Maps{links.length > 1 ? ` · part ${i + 1} of ${links.length}` : ""}
          </a>
        ))}
        {children}
      </div>
      {links.length > 1 && (
        <p className="muted">
          Google Maps takes {short ? `${BROWSER_PER_LINK} stops per link in a phone's browser` : `about ${MAX_PER_LINK} stops per link`}, so
          long routes come in parts. Each part starts from where you are: open the next one when you finish the last.
        </p>
      )}
      {stops.length > BROWSER_PER_LINK && (
        <label className="check-label muted" style={{ fontSize: "0.85rem" }}>
          <input type="checkbox" checked={short} onChange={(e) => pick(e.target.checked)} />
          No Google Maps app on this phone (it opens in the browser and drops stops): use {BROWSER_PER_LINK}-stop links
        </label>
      )}
    </>
  );
}
