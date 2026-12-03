/** The HS Finest apps one account opens, with their icons (the account page and the sign-in page share these). */

export type App = {
  key: "scanner" | "firstknock" | "payday" | "crew" | "miles" | "referrals" | "booked" | "closer" | "tollguard" | "littlespark";
  name: string;
  /** The OAuth client's name in Supabase, for apps that connect through the OAuth server. */
  client?: string;
  pitch: string;
  href: string;
  action: string;
};

export const APPS: App[] = [
  { key: "scanner", name: "Stock Scanner", client: "Stock Scanner", pitch: "Daily ranked scans, custom scans, watchlists and alerts.",
    href: "https://app.hsfinest.com/today", action: "Open Stock Scanner" },
  { key: "firstknock", name: "FirstKnock", pitch: "Find new customers, take callback bookings and referral links, and keep them all in one pipeline.",
    href: "https://firstknock.hsfinest.com", action: "Open FirstKnock" },
  { key: "payday", name: "Payday", pitch: "Track every commission from close to check, your goal and your tax money.",
    href: "https://payday.hsfinest.com", action: "Open Payday" },
  { key: "crew", name: "Crew", pitch: "Team leaderboards, contests and territories for sales managers and their reps.",
    href: "https://crew.hsfinest.com", action: "Open Crew" },
  { key: "miles", name: "Miles", pitch: "Log business miles, expenses and tolls (with pay-by reminders) and see what they save you at tax time.",
    href: "https://miles.hsfinest.com", action: "Open Miles" },
  { key: "closer", name: "Closer", pitch: "Write the quote at the table, get it signed on your phone, record the deposit. It's Won in FirstKnock and logged in Payday.",
    href: "https://closer.hsfinest.com", action: "Open Closer" },
  { key: "tollguard", name: "TollGuard", client: "TollGuard", pitch: "The desktop app for drivers and fleets: tolls, tickets and rental charges. Reps can track tolls in Miles instead.",
    href: "/tollguard/", action: "Connect TollGuard" },
  { key: "littlespark", name: "LittleSpark Studio", client: "LittleSpark Studio", pitch: "Coloring pages, tracing sheets and illustrated bedtime stories for kids, ready to print. Sign in to keep the bookshelf.",
    href: "https://studio.littlespark.hsfinest.com", action: "Open LittleSpark" },
];

export function AppIcon({ app }: { app: App["key"] }) {
  const path = {
    scanner: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
    firstknock: <><path d="M3 21h18" /><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17" /><path d="M14 12h.01" /></>,
    crew: <><path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0V4z" /><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4" /></>,
    payday: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>,
    miles: <><path d="M4 19 9 5M20 19 15 5M12 6v2M12 11v2M12 16v2" /></>,
    referrals: <><circle cx="8" cy="8" r="3" /><circle cx="17" cy="16" r="3" /><path d="M10.5 9.5 14.5 14" /><path d="M3 20c.6-2.6 2.6-4 5-4M21 9c-.6-2.6-2.6-4-5-4" /></>,
    booked: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /><path d="m9 15 2 2 4-4" /></>,
    closer: <><path d="M4 20h16" /><path d="M5 16c2-1 3-5 5-5s1 4 3 4 2-3 4-3" /><path d="m15 4 5 5-6 6H9v-5z" /></>,
    tollguard: <><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></>,
    littlespark: <><path d="M12 3v4M12 17v4M3 12h4M17 12h4" /><path d="M12 9l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" /></>,
  }[app];
  return (
    <span className={`app-icon ${app}`} aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{path}</svg>
    </span>
  );
}

