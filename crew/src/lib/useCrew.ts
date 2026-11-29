"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type CrewView } from "./api";

/** The signed-in person's team (or { team: null }), with a reload and a setter for API replies. */
export function useCrew() {
  const [view, setView] = useState<CrewView | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      setError("");
      setView(await api<CrewView>("/v1/crew"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { view, setView, error, reload };
}
