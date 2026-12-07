/**
 * Opening hours: read what a business posts (OpenStreetMap's "Mo-Sa 11:30-14:45,17:30-20:45; Tu off" or a card's
 * "Wed–Mon 11:30–2:45, 5:30–8:45; closed Tue") and say whether now is a good time to knock.
 * Kept on a lead as an "Hours: …" line in its note.
 */

export type Span = [number, number];            // minutes after midnight; end may pass 24:00 for late nights
export type Week = Span[][];                    // index 0 = Monday … 6 = Sunday

const DAY_WORDS: [RegExp, number][] = [
  [/^mo(n(day)?)?$/, 0], [/^tu(e(s(day)?)?)?$/, 1], [/^we(d(nesday)?)?$/, 2], [/^th(u(r(s(day)?)?)?)?$/, 3],
  [/^fr(i(day)?)?$/, 4], [/^sa(t(urday)?)?$/, 5], [/^su(n(day)?)?$/, 6],
];
const dayOf = (w: string) => DAY_WORDS.find(([re]) => re.test(w.toLowerCase().replace(/\.$/, "")))?.[1];

/** "Mo-Fr,Su" / "Wed - Monday" / "daily" -> day numbers (a range can wrap past Sunday). */
function parseDays(text: string): number[] | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/^(daily|every ?day|7 days( a week)?|mo-su|mon-sun)$/.test(t)) return [0, 1, 2, 3, 4, 5, 6];
  if (/^(weekdays?)$/.test(t)) return [0, 1, 2, 3, 4];
  if (/^(weekends?)$/.test(t)) return [5, 6];
  const out: number[] = [];
  for (const part of t.split(/\s*[,&]\s*|\s+and\s+/)) {
    const range = part.split(/\s*(?:-|–|—|to|thru|through)\s*/);
    const a = dayOf(range[0]), b = range.length > 1 ? dayOf(range[range.length - 1]) : a;
    if (a === undefined || b === undefined) return null;
    for (let d = a; ; d = (d + 1) % 7) { out.push(d); if (d === b) break; }
  }
  return out.length ? [...new Set(out)] : null;
}

/** "11:30", "2:45pm", "11am" -> minutes; `pm` true/false when stated, null when not. */
function parseTime(s: string): { m: number; pm: boolean | null } | null {
  const x = s.trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, "");
  const m = /^(\d{1,2})(?::?(\d{2}))?(am|a|pm|p)?$/.exec(x);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 24 || min > 59) return null;
  const mer = m[3] ? m[3].startsWith("p") : null;
  if (mer === true && h < 12) h += 12;
  if (mer === false && h === 12) h = 0;
  return { m: h * 60 + min, pm: mer };
}

/** "11:30-14:45, 5:30-8:45" -> spans. Card-style times without am/pm are read the way a shop means them. */
function parseSpans(text: string, h24 = false): Span[] | null {
  const out: Span[] = [];
  for (const part of text.split(/\s*,\s*|\s+(?=\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?\s*[-–—])/i)) {
    const ends = part.split(/\s*(?:-|–|—|to)\s*/i);
    if (ends.length !== 2) continue;
    const a = parseTime(ends[0]), b = parseTime(ends[1]);
    if (!a || !b) return null;
    let start = a.m, end = b.m;
    // No am/pm: hours before 7 are afternoon/evening ("5:30–8:45" is 5:30 pm–8:45 pm), and an end
    // before its start is in the afternoon ("11:30–2:45" ends at 2:45 pm).
    // (Not for 24-hour listings like "11:00-02:00", where 02:00 really is 2 am.)
    if (!h24 && a.pm === null && start < 7 * 60 && (b.pm !== false)) start += 12 * 60;
    if (!h24 && b.pm === null && end <= start && end < 12 * 60) end += 12 * 60;
    if (end <= start) end += 24 * 60;    // past midnight
    out.push([start, end]);
  }
  return out.length ? out : null;
}

/** The posted hours as a week, or null if they can't be read. Later rules win, like OpenStreetMap's. */
export function parseHours(text: string | null | undefined): Week | null {
  const src = (text ?? "").trim();
  if (!src) return null;
  if (/^24\/7$/.test(src)) return Array.from({ length: 7 }, () => [[0, 24 * 60] as Span]);
  const week: (Span[] | undefined)[] = Array(7).fill(undefined);
  const h24 = /\b(1[3-9]|2[0-4]):\d{2}\b|\b0\d:\d{2}\b/.test(src) && !/\d\s*(am|pm)\b/i.test(src);
  let read = false;
  for (const raw of src.split(/\s*[;\n|]\s*/)) {
    const rule = raw.trim().replace(/\s+/g, " ");
    if (!rule) continue;
    const closed = /^(closed|off)\s+(.+)$/i.exec(rule) ?? /^(.+?)\s*:?\s+(closed|off)$/i.exec(rule);
    if (closed) {
      const days = parseDays(/^(closed|off)$/i.test(closed[1]) ? closed[2] : closed[1]);
      if (days) { for (const d of days) week[d] = []; read = true; }
      continue;
    }
    // Days first, then times: "Mo-Sa 11:30-14:45,17:30-20:45" / "Wed - Monday 11:30am - 2:45pm 5:30pm - 8:45pm".
    const m = /^([a-z.,&\-–—\s]+?)\s*:?\s*(\d.*)$/i.exec(rule);
    const days = m ? parseDays(m[1]) : null;
    const spans = parseSpans(m ? m[2] : rule, h24);
    if (!spans) continue;
    for (const d of days ?? [0, 1, 2, 3, 4, 5, 6]) week[d] = spans;
    read = true;
  }
  if (!read) return null;
  return week.map((x) => x ?? []);   // days never mentioned in a list of rules: treat as closed
}

export const hoursFromNote = (note: string | null | undefined) => /^Hours:\s*(.+)$/im.exec(note ?? "")?.[1]?.trim() ?? "";

const clock = (m: number) => {
  const h = Math.floor(m / 60) % 24, mm = m % 60;
  return `${h % 12 || 12}${mm ? `:${String(mm).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
};
export const spansLabel = (spans: Span[]) => (spans.length ? spans.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(", ") : "closed");

export type OpenState = { kind: "open" | "closing" | "later" | "closed-now" | "closed-today"; label: string; today: string };

/** Is it a good time? "Open · closes 2:45pm", "Reopens 5:30pm", "Closed today"… (null when hours aren't known). */
export function openState(week: Week | null, at: Date = new Date()): OpenState | null {
  if (!week) return null;
  const d = (at.getDay() + 6) % 7;
  const now = at.getHours() * 60 + at.getMinutes();
  const spans = week[d];
  const today = spansLabel(spans);
  if (!spans.length) return { kind: "closed-today", label: "Closed today", today };
  const open = spans.find(([a, b]) => now >= a && now < b);
  if (open) {
    return open[1] - now <= 45
      ? { kind: "closing", label: `Closing soon · ${clock(open[1])}`, today }
      : { kind: "open", label: `Open · closes ${clock(open[1])}`, today };
  }
  const next = spans.find(([a]) => a > now);
  if (next) return { kind: "later", label: `${spans[0][0] < now ? "Reopens" : "Opens"} ${clock(next[0])}`, today };
  return { kind: "closed-now", label: "Closed for the day", today };
}
