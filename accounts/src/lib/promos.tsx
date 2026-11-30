/**
 * HS Finest promos: our own apps and features, shown on the sign-in page and the account page.
 *
 * To change what people see, edit PROMOS below:
 * - `for`: show it when the person is heading to one of these apps (the sign-in page knows from ?app=).
 *   Leave it out to show it to anyone.
 * - `notFor`: hide it when they're heading to this app (no point promoting FirstKnock to someone opening it).
 * - `until`: last day to show it (YYYY-MM-DD); it disappears by itself after that.
 * One promo shows at a time: the first that matches the app they're heading to, otherwise one of the
 * general ones, changing day to day.
 */
import { AppIcon, type App } from "./apps";

export type Promo = {
  id: string;
  app: App["key"];          // whose icon and colors
  tag: string;              // small label: "New", "Free trial"…
  title: string;
  body: string;
  cta: string;
  href: string;
  for?: App["key"][];
  notFor?: App["key"];
  until?: string;
};

export const PROMOS: Promo[] = [
  {
    id: "spots", app: "firstknock", tag: "New in FirstKnock", for: ["firstknock"],
    title: "Spot a For Lease sign? Log it.",
    body: "Snap the leasing sign and FirstKnock watches the address. The day a permit or license shows up there, you hear about it first.",
    cta: "Try Spots", href: "https://firstknock.hsfinest.com/spots/",
  },
  {
    id: "late-alerts", app: "payday", tag: "New in Payday", for: ["payday"],
    title: "Know the day a commission is late",
    body: "Set your payout rule once. Payday emails you when a payment doesn't land, with a list to show your manager.",
    cta: "Set up a payout rule", href: "https://payday.hsfinest.com/rules/",
  },
  {
    id: "crew-contests", app: "crew", tag: "Crew", for: ["crew"],
    title: "Run a contest this week",
    body: "Pick doors knocked, closes or leads worked, set a prize, and your reps see the live leaderboard on their phones.",
    cta: "Start a contest", href: "https://crew.hsfinest.com/",
  },
  {
    id: "today-feed", app: "firstknock", tag: "FirstKnock", notFor: "firstknock", for: ["payday", "crew"],
    title: "Who's opening near you this week",
    body: "New permits, liquor licenses and build-outs in your territory, sorted into Opening, Moving and Building out.",
    cta: "See today's openings", href: "https://firstknock.hsfinest.com/today/",
  },
  {
    id: "payday-for-reps", app: "payday", tag: "Payday", notFor: "payday", for: ["firstknock"],
    title: "Won a deal? Track the commission",
    body: "Payday splits every sale into the payments you're owed, with the day each should land, and flags the late ones.",
    cta: "Open Payday", href: "https://payday.hsfinest.com/",
  },
  {
    id: "miles", app: "miles", tag: "New: Miles", notFor: "miles",
    title: "Driving all day? Those miles are money",
    body: "Log business miles (straight from your FirstKnock routes) and expenses, and see what they take off your tax bill.",
    cta: "Try Miles", href: "https://miles.hsfinest.com/",
  },
  {
    id: "referrals", app: "firstknock", tag: "New in FirstKnock", notFor: "firstknock",
    title: "Your best leads come from happy customers",
    body: "Send each customer a referral link from FirstKnock. Their friends leave their details and land straight in your pipeline.",
    cta: "Make a referral link", href: "https://firstknock.hsfinest.com/referrals/",
  },
  {
    id: "closer", app: "closer", tag: "New: Closer", notFor: "closer",
    title: "Close it at the kitchen table",
    body: "Write the quote, hand them your phone to sign, and record the deposit. It's marked Won and your commission is logged.",
    cta: "Try Closer", href: "https://closer.hsfinest.com/",
  },
  {
    id: "booked", app: "firstknock", tag: "New in FirstKnock", notFor: "firstknock",
    title: "\"Not a good time\" doesn't have to be a no",
    body: "Hand them your booking link. They pick a time, get a reminder, and it lands on your FirstKnock route that day.",
    cta: "Get your booking link", href: "https://firstknock.hsfinest.com/bookings/",
  },
  {
    id: "sales-pro-trial", app: "firstknock", tag: "Free for 7 days", notFor: "scanner",
    title: "HS Finest Sales Pro",
    body: "Every lead, phone and email lookups, unlimited saved routes and Payday sales. One plan for FirstKnock, Payday and Crew.",
    cta: "Start the free week", href: "https://firstknock.hsfinest.com/account/",
  },
  {
    id: "scanner-for-sellers", app: "scanner", tag: "Stock Scanner", notFor: "scanner",
    title: "Put your commission to work",
    body: "Daily ranked stock scans, watchlists and alerts, with the same HS Finest sign-in.",
    cta: "Open Stock Scanner", href: "https://app.hsfinest.com/today",
  },
  {
    id: "firstknock-for-scanner", app: "firstknock", tag: "FirstKnock", for: ["scanner", "tollguard"],
    title: "Sell to businesses door to door?",
    body: "FirstKnock finds the ones opening, moving and building out near you, before other vendors do.",
    cta: "Try FirstKnock free", href: "https://firstknock.hsfinest.com/",
  },
];

/** The promo to show someone heading to `app` (or anywhere, when null), on `today` (YYYY-MM-DD). */
export function pickPromo(app: App["key"] | null, today: string, promos: Promo[] = PROMOS): Promo | null {
  const live = promos.filter((p) => (!p.until || p.until >= today) && (!app || p.notFor !== app));
  const forApp = app ? live.filter((p) => p.for?.includes(app)) : [];
  if (forApp.length) return forApp[0];
  const general = live.filter((p) => !p.for);
  if (!general.length) return null;
  const day = Math.floor(Date.parse(today) / 86400000);
  return general[day % general.length];
}

export function PromoCard({ promo, compact = false }: { promo: Promo; compact?: boolean }) {
  return (
    <a className={`promo ${promo.app}${compact ? " compact" : ""}`} href={promo.href}>
      <AppIcon app={promo.app} />
      <span className="promo-body">
        <span className="promo-tag">{promo.tag}</span>
        <b>{promo.title}</b>
        {!compact && <span className="promo-text">{promo.body}</span>}
        <span className="promo-cta">{promo.cta} →</span>
      </span>
    </a>
  );
}
