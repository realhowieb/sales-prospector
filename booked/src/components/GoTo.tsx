"use client";

import { useEffect } from "react";
import HsfMark from "./HsfMark";

export const FIRSTKNOCK_URL = (process.env.NEXT_PUBLIC_FIRSTKNOCK_URL ?? "https://firstknock.hsfinest.com").replace(/\/$/, "");

/** Bookings are managed in FirstKnock now: send reps there. (booked.hsfinest.com keeps only the pages customers use.) */
export default function GoTo({ path }: { path: string }) {
  const to = `${FIRSTKNOCK_URL}${path}`;
  useEffect(() => { location.replace(to); }, [to]);
  return (
    <div className="page" style={{ textAlign: "center" }}>
      <HsfMark size={44} />
      <p>Bookings live in FirstKnock now. <a href={to}>Open your bookings</a></p>
    </div>
  );
}
