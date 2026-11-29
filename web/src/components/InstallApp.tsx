"use client";

import { useEffect } from "react";
import { flushOutbox, outbox } from "@/lib/offline";

/** Registers the service worker (offline pages) and sends door visits queued while offline when signal returns. */
export default function InstallApp() {
  useEffect(() => {
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
    const sync = () => { if (outbox().length) flushOutbox().then((n) => n && window.dispatchEvent(new Event("fk-outbox-sent"))).catch(() => {}); };
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, []);
  return null;
}
