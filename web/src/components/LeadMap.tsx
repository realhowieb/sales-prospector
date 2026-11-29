"use client";

import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";

export type MapPoint = { id: string; lat: number; lon: number; label: string; detail: string; heat: string };

const HEAT_COLOR: Record<string, string> = { Hot: "#ef6a4f", Warm: "#e0a03a", Cool: "#5b8def" };

/** OpenStreetMap with one dot per lead, colored by heat. Leaflet loads only in the browser. */
export default function LeadMap({ points }: { points: MapPoint[] }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let map: import("leaflet").Map | null = null;
    let cancelled = false;
    (async () => {
      const L = await import("leaflet");
      if (cancelled || !box.current || !points.length) return;
      map = L.map(box.current, { scrollWheelZoom: false });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);
      const layer = L.featureGroup();
      for (const p of points) {
        const tip = document.createElement("div");
        const b = document.createElement("b");
        b.textContent = p.label;
        tip.append(b, document.createElement("br"), p.detail);
        L.circleMarker([p.lat, p.lon], {
          radius: 7, weight: 1, color: "#000", fillColor: HEAT_COLOR[p.heat] ?? "#888", fillOpacity: 0.85,
        }).bindTooltip(tip).addTo(layer);
      }
      layer.addTo(map);
      map.fitBounds(layer.getBounds(), { padding: [24, 24], maxZoom: 15 });
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [points]);

  return <div className="lead-map" ref={box} />;
}
