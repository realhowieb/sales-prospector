"use client";

import { useEffect, useState } from "react";
import HsfMark from "@/components/HsfMark";
import { api } from "@/lib/api";

/** Cancel a booking from the link in the confirmation or reminder email. No sign-in. */
export default function CancelBooking() {
  const [token, setToken] = useState("");
  const [state, setState] = useState<"ready" | "done" | "error">("ready");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setToken(new URLSearchParams(location.search).get("t") ?? ""), []);

  return (
    <div className="page public-book" style={{ textAlign: "center" }}>
      <div className="hero"><HsfMark size={44} /><h1>{state === "done" ? "Booking cancelled" : "Cancel your booking?"}</h1></div>
      {state === "done" ? <p>Done. They&apos;ve been told and the time is open again.</p> : (
        <div className="panel">
          <p style={{ marginTop: 0 }}>This frees up the time and lets them know.</p>
          {state === "error" && <div className="notice error">{msg}</div>}
          <button disabled={busy || !token} onClick={async () => {
            setBusy(true);
            try {
              await api("/v1/public/booking-cancel", { method: "POST", body: { token } });
              setState("done");
            } catch (e) {
              setMsg((e as Error).message);
              setState("error");
            } finally {
              setBusy(false);
            }
          }}>{busy ? "Cancelling…" : "Yes, cancel it"}</button>
        </div>
      )}
    </div>
  );
}
