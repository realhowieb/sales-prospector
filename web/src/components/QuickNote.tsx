"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { localDate } from "@/lib/field";

/**
 * The quick note after a door or a call: who to ask for, the best time, what they use now and the next step.
 * Hold 🎤 and say it in your own words; the AI writes the note and sets the follow-up. Or just fill the boxes.
 */
type Fields = { ask_for: string; best_time: string; using_now: string; next_step: string };
const BOXES: { key: keyof Fields; label: string; hint: string }[] = [
  { key: "ask_for", label: "Ask for", hint: "Maria, the owner" },
  { key: "best_time", label: "Best time", hint: "Tue mornings" },
  { key: "using_now", label: "Using now", hint: "Square" },
  { key: "next_step", label: "Next step", hint: "Bring pricing" },
];
const EMPTY: Fields = { ask_for: "", best_time: "", using_now: "", next_step: "" };

/** The line added to the top of the lead's note. "Note:" first so a summary starting with a number isn't read as an address. */
export function noteLine(f: Fields, summary: string, today = localDate()): string {
  const parts = [
    summary && `Note: ${summary}`,
    f.ask_for && `Ask for: ${f.ask_for}`,
    f.best_time && `Best time: ${f.best_time}`,
    f.using_now && `Uses: ${f.using_now}`,
    f.next_step && `Next: ${f.next_step}`,
  ].filter(Boolean);
  return parts.length ? `${today} · ${parts.join(" · ")}` : "";
}

// The browser's own speech-to-text (Chrome, Edge, Safari). Typed loosely: it isn't in TypeScript's DOM types.
type Recognizer = {
  continuous: boolean; interimResults: boolean; lang: string;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};
function makeRecognizer(): Recognizer | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  const R = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return R ? new R() : null;
}

export default function QuickNote({ business, why, followUp, onSave, onClose }: {
  business: string;
  why: string; // "Talked to owner", "Call: come by", …
  followUp: string | null; // the follow-up the visit already set
  onSave: (line: string, followUp: string | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [f, setF] = useState<Fields>(EMPTY);
  const [summary, setSummary] = useState("");
  const [said, setSaid] = useState("");
  const [heard, setHeard] = useState(""); // words still being heard
  const [date, setDate] = useState(followUp ?? "");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState<"" | "writing" | "saving">("");
  const [msg, setMsg] = useState("");
  const [canTalk, setCanTalk] = useState(false);
  const rec = useRef<Recognizer | null>(null);
  const saidRef = useRef("");
  const startedWith = useRef("");

  useEffect(() => { setCanTalk(Boolean(makeRecognizer())); return () => rec.current?.abort(); }, []);
  useEffect(() => { saidRef.current = said; }, [said]);

  function startTalking() {
    if (listening) return;
    const r = makeRecognizer();
    if (!r) return;
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || "en-US";
    startedWith.current = saidRef.current;
    r.onresult = (e) => {
      let done = "", now = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) done += t; else now += t;
      }
      if (done) setSaid((s) => `${s}${s && !s.endsWith(" ") ? " " : ""}${done.trim()}`);
      setHeard(now);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed")
        setMsg("Allow the microphone for this site in your browser settings, or type it instead.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setMsg("Couldn't hear that. Try again, or type it instead.");
    };
    r.onend = () => {
      setListening(false);
      setHeard("");
      rec.current = null;
      // Write it up as soon as they let go, if they said something new.
      setTimeout(() => { if (saidRef.current.trim() && saidRef.current !== startedWith.current) void writeUp(saidRef.current); }, 0);
    };
    setMsg("");
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      rec.current = null;
    }
  }
  const stopTalking = () => rec.current?.stop();

  async function writeUp(text = said) {
    if (!text.trim()) return;
    setBusy("writing");
    setMsg("");
    try {
      const out = await api<Fields & { follow_up: string; note: string }>("/v1/notes/tidy", {
        method: "POST",
        body: { text: text.trim().slice(0, 4000), business, today: localDate(), known: f },
      });
      setF((prev) => ({
        ask_for: out.ask_for || prev.ask_for, best_time: out.best_time || prev.best_time,
        using_now: out.using_now || prev.using_now, next_step: out.next_step || prev.next_step,
      }));
      if (out.note) setSummary(out.note);
      if (out.follow_up) setDate(out.follow_up);
    } catch (e) {
      setMsg(e instanceof ApiError && e.status === 503 ? "Writing notes isn't turned on yet. Fill in the boxes instead." : (e as Error).message);
      if (!summary) setSummary(text.trim().slice(0, 500)); // keep what they said, as said
    } finally {
      setBusy("");
    }
  }

  async function save() {
    const line = noteLine(f, summary.trim());
    if (!line && date === (followUp ?? "")) return onClose();
    setBusy("saving");
    setMsg("");
    const ok = await onSave(line, date || null);
    setBusy("");
    if (ok) onClose();
  }

  return (
    <div className="quick-note" role="dialog" aria-label={`Quick note for ${business}`}>
      <div className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h3 style={{ margin: 0 }}>📝 Quick note: {business}</h3>
          <button className="ghost small" onClick={onClose}>Not now</button>
        </div>
        <p className="muted" style={{ margin: "4px 0 10px" }}>{why}. While it&apos;s fresh: who to ask for next time, and what happens next.</p>
        {canTalk ? (
          <button
            className={`talk${listening ? " on" : ""}`}
            onPointerDown={(e) => { e.preventDefault(); startTalking(); }}
            onPointerUp={stopTalking}
            onPointerLeave={() => listening && stopTalking()}
            onPointerCancel={stopTalking}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); startTalking(); } }}
            onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") stopTalking(); }}
            disabled={busy === "saving"}
          >
            {listening ? "🔴 Listening… let go when done" : "🎤 Hold and say what happened"}
          </button>
        ) : null}
        <label className="field">
          <span>{canTalk ? "What you said (or type it)" : "What happened (tap the box, then your keyboard's 🎤 to talk)"}</span>
          <textarea rows={2} value={said + (heard ? `${said ? " " : ""}${heard}` : "")} onChange={(e) => setSaid(e.target.value)}
            placeholder="Talked to Maria the owner, she uses Square, come back Tuesday morning with pricing" />
        </label>
        <button className="ghost small" disabled={!said.trim() || Boolean(busy) || listening} onClick={() => writeUp()}>
          {busy === "writing" ? "Writing…" : "✨ Write it up"}
        </button>
        <div className="quick-note-boxes">
          {BOXES.map((b) => (
            <label key={b.key} className="field">
              <span>{b.label}</span>
              <input value={f[b.key]} placeholder={b.hint} maxLength={120} onChange={(e) => setF({ ...f, [b.key]: e.target.value })} />
            </label>
          ))}
        </div>
        <label className="field">
          <span>Note</span>
          <input value={summary} maxLength={500} onChange={(e) => setSummary(e.target.value)} placeholder="Open to switching; wants a demo" />
        </label>
        <label className="field">
          <span>Follow up on</span>
          <input type="date" value={date} min={localDate()} onChange={(e) => setDate(e.target.value)} />
        </label>
        {msg ? <p className="notice error" role="alert">{msg}</p> : null}
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <button onClick={save} disabled={Boolean(busy) || listening}>{busy === "saving" ? "Saving…" : "Save note"}</button>
          <button className="ghost" onClick={onClose} disabled={busy === "saving"}>Not now</button>
        </div>
      </div>
    </div>
  );
}
