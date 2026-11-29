"use client";

import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";

export type MapPoint = { id: string; lat: number; lon: number; label: string; detail: string; heat: string };

const HEAT_COLOR: Record<string, string> = { Hot: "#ef6a4f", Warm: "#e0a03a", Cool: "#5b8def", Done: "#8a9490" }; // Done: a knocked stop on a saved route

/**
 * OpenStreetMap with one dot per lead, colored by heat. Leaflet loads only in the browser.
 * `route` numbers the dots in order and joins them with a line (the knock route); `start` marks where it begins.
 */
export default function LeadMap({ points, route = false, start }: { points: MapPoint[]; route?: boolean; start?: { lat: number; lon: number } | null }) {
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
      if (route) {
        const line = [...(start ? [start] : []), ...points].map((p) => [p.lat, p.lon] as [number, number]);
        L.polyline(line, { color: "#d4572a", weight: 3, opacity: 0.7, dashArray: "6 6" }).addTo(layer);
        if (start) {
          L.circleMarker([start.lat, start.lon], { radius: 8, weight: 2, color: "#fff", fillColor: "#1d1d1f", fillOpacity: 1 })
            .bindTooltip("Start").addTo(layer);
        }
      }
      points.forEach((p, i) => {
        const tip = document.createElement("div");
        const b = document.createElement("b");
        b.textContent = p.label;
        tip.append(b, document.createElement("br"), p.detail);
        const dot = L.circleMarker([p.lat, p.lon], {
          radius: route ? 11 : 7, weight: 1, color: "#000", fillColor: HEAT_COLOR[p.heat] ?? "#d4572a", fillOpacity: 0.9,
        });
        if (route) dot.bindTooltip(String(i + 1), { permanent: true, direction: "center", className: "stop-num" }).bindPopup(tip);
        else dot.bindTooltip(tip);
        dot.addTo(layer);
      });
      layer.addTo(map);
      map.fitBounds(layer.getBounds(), { padding: [24, 24], maxZoom: 15 });
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [points, route, start]);

  return <div className="lead-map" ref={box} />;
}
