# FirstKnock

*by HS Finest* · live at https://firstknock.hsfinest.com (formerly Territory Prospector)

A multi-sided sales marketplace and prospecting platform, built in Streamlit.

## FirstKnock API + website (rep lead finder)

The rep side also runs as a separate API and website on Render:

| Part | Folder | Render | Address |
|---|---|---|---|
| API (FastAPI) | `api/` | web service · build `pip install -r api/requirements.txt` · start `uvicorn api.main:app --host 0.0.0.0 --port $PORT` | api.firstknock.hsfinest.com |
| Website (Next.js, static export) | `web/` | static site · root `web` · build `npm ci && npm run build` · publish `out` | firstknock.hsfinest.com |

API env vars: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`, `WEB_ORIGINS`.
Website env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_API_URL` (see `web/.env.example`).
Sign-in is Supabase Auth; every `/v1` API route needs the user's access token. Docs at `/docs` on the API.
Lead logic is shared with the Streamlit app: `trigger_leads.py`, `discover_core.py`, `prospecting_core.py`.

**Works offline and installs like an app**: FirstKnock has a web app manifest and icons (`web/public/`), so
reps can add it to their home screen, and a service worker (`web/public/sw.js`) keeps its pages on the
phone. It never caches the API. Saved routes keep a copy on the phone (`web/src/lib/offline.ts`). Door
visits made without signal are queued and sent when signal returns; their knock ids mean each counts once.

**Door knocks and My stats** (`/stats/`, `GET /v1/stats`, `api/visits.py`): every door visit logged from My
Pipeline or a saved route (Not home, Talked to owner, Come back, Not interested) is also stored as a knock
in `visit_events` ([`migrations/027_visit_events.sql`](migrations/027_visit_events.sql)), with an id from the
phone so a retry counts once. Reps see doors per day, answer rate and close rate; Crew ranks by "Doors
knocked" and can run doors contests.

**Saved knock routes** (`/routes/` on the website, `/v1/routes` on the API, `api/saved_routes.py`): a built
route can be saved by name, reopened on any device, and worked stop by stop. Each check-off (Not home,
Talked to owner, Come back, Not interested) is logged on the lead in My Pipeline, saving it there if it
wasn't yet. Free accounts keep 3 saved routes; HS Finest Sales Pro, unlimited. Needs
[`migrations/026_saved_routes.sql`](migrations/026_saved_routes.sql) (also at the end of `supabase_setup.sql`).

### HS Finest sign-in (accounts.hsfinest.com)

The website can hand sign-in to the shared HS Finest account site in [`accounts/`](accounts/README.md)
(same Supabase project). Set `NEXT_PUBLIC_ACCOUNTS_URL` and `NEXT_PUBLIC_COOKIE_DOMAIN` on the
website to turn it on; leave them unset for FirstKnock's own sign-in pages. The API is unchanged.

### Today feed (firstknock.hsfinest.com/today/, the home page)
Every trigger lead in the rep's territory, sorted into **Opening**, **Moving** or **Building out**, newest first,
with a **New** badge on anything that wasn't there last time (remembered on the device). Each lead shows its
stage and an estimated opening window, from the public records:
- Permits: permit filed → under construction → inspections → opening (Use & Occupancy). A tenant build-out
  usually opens 3–6 months after filing, a new building 9–18, a remodel 1–4. Finished jobs are left out.
- Liquor licenses: pending (opens in ~1–3 months) or just licensed; the owner's name to ask for.
- News: moving / new lease (Moving) or opening; New on the map: just opened.
- Square footage when the permit or headline mentions it, plus contractor and job value for permits.
**📍 Near me** (in the territory list) uses the cities around where the rep is standing (`GET /v1/near`), and
**Nearest first** sorts the feed by distance. "Show on map" places them; "Route the closest 5" finds the five nearest to where the rep is standing and opens
them as a knock route. API: `GET /v1/today?source=permits|licenses|news|map&cities=…` (`api/today.py`).

### Spots (firstknock.hsfinest.com/spots/)
Vacant and for-lease buildings the rep passes. **📍 Spot a vacancy here** takes the phone's location and street
address; the rep picks For lease / Vacant / Coming soon / Under construction and adds the leasing broker
from the sign: typed, or read off a photo by Claude when `ANTHROPIC_API_KEY` is set on the API (the photo is
sent once to be read and never stored). Every morning (the daily email job) and whenever the rep opens Spots,
`api/spots.py` checks each watched address against building permits, liquor licenses, new map listings and
news; a hit moves the spot to **Tenant found**, emails the rep, and shows a banner on Today. Needs
[`migrations/032_spots.sql`](migrations/032_spots.sql).

## Payday (payday.hsfinest.com): commission tracker

*Payday by HS Finest* tracks a door-to-door rep's commissions from close to check: every sale, what's
still owed (and late), a monthly goal with "closes to go", a run-rate forecast, clawbacks, and how much
to set aside for taxes. Leads marked **Won** in FirstKnock's pipeline show up in Payday to log
(the pipeline's **Log in Payday** button opens the form filled in).

It's a rep's own record of what they're owed, kept apart from the company's numbers:
- **Payout rules** (`/rules/`): how the company pays, set up once, either by filling in the builder or by
  describing it in plain words ("10% at signing, 10% at install 30 days later, paid every other Friday").
  A built-in reader handles common wording; anything else goes to Claude when `ANTHROPIC_API_KEY` is set
  on the API (optional). Each sale is split into payments with the date each should land.
- **Cash-flow timeline** on the dashboard: earned and cleared, landing next (grouped by payday, late ones
  flagged), and at risk (sales still inside a clawback window).
- **Paycheck audit** (`/audit/`): for a pay period, what should have been paid against what was, as a CSV
  or a PDF (the browser's print to PDF).
- **Late-payment emails**: the morning after a payment's expected date passes without it marked as
  received, the rep gets an email listing what's late (with links to mark it paid or make an audit), then a
  weekly reminder while anything is still missing. Sent by the same daily job as the lead emails
  (`api/payday_alerts.py`); on by default, with an off switch on Goal & taxes. Needs
  [`migrations/031_payday_late_alerts.sql`](migrations/031_payday_late_alerts.sql).
- **Install dates**: "Installed" on a sale (or "Installed today" on the timeline) records the real install
  date; the install payment and the ones after it are re-dated from it. Needs
  [`migrations/030_payday_installed.sql`](migrations/030_payday_installed.sql).
- **Jobs** (`/jobs/`, "Aftercare"): every sold job from signed to installed and safe from clawback. A quote signed
  in Closer becomes a job on its own; a Payday sale gets one from **Track job** on the Sales page; or add one by hand.
  The stage comes from the job's dates: Cooling-off (until the cancel window ends, default 3 business days, Monday to
  Saturday) → Needs scheduling → Scheduled → Installed → Safe (past the sale's clawback window), plus On hold and
  Cancelled. Simple rules flag jobs likely to cancel (no check-in during cooling-off, no install date after 7 days,
  install date passed, on hold too long, a customer question unanswered), with the commission at stake. **Mark
  installed** sets the sale's install date (its payouts re-date); **Cancel** cancels the sale, or claws it back if any of
  it was paid; marking a sale installed or cancelled on the Sales page updates its job too. Each job has a customer
  status page with no sign-in, `payday.hsfinest.com/s/?c=CODE`, branded with the rep's Closer company and showing no
  money; customers can send a question or ask to reschedule, which emails the rep. Once a job is **Safe** it moves to
  "Ready for a referral": one tap makes the customer's own Referrals link (optionally with a reward per friend) and a
  message ready to text or email; friends land in FirstKnock as with any referral link, and the job shows how many
  signed up. Needs [`migrations/039_aftercare_referrals.sql`](migrations/039_aftercare_referrals.sql) (before it's run,
  Jobs works without the referral ask). The same Safe jobs get a **review ask**: the rep sets their review link once
  (Google Business review link, Yelp, the company's page) in Job settings or the drawer, and each job gets a short
  message ready to text, email or copy; sending it marks the review asked. Needs
  [`migrations/040_aftercare_reviews.sql`](migrations/040_aftercare_reviews.sql). **Steps per trade**: the rep picks
  their trade in Job settings (solar: site survey → permit → install → inspection → permission to operate; security:
  install → activated; also roofing, HVAC, windows, pest control, internet), and a job can use another. The drawer ticks
  off each step, cards show the next one, the customer's status page follows them, and a step after the install still
  open 7 days later flags the job (e.g. a security system never activated). The install step is still `installed_on`,
  so Safe and the clawback math don't change. Needs
  [`migrations/041_aftercare_trade_steps.sql`](migrations/041_aftercare_trade_steps.sql). Crew managers get a **Jobs**
  page (`GET /v1/crew/jobs`): the team's jobs that need a rep with commission at stake, cancel rate and average days
  from signing to install (last 90 days, team and per rep) and why jobs cancel, judged with each rep's own settings.
  Managers see name, product, stage and risk, never the customer's contact details. A morning email (from the daily job,
  only when something new needs the rep; off switch on the Jobs page). Free accounts: 5 open jobs. Logic and tests:
  `api/aftercare.py`, `tests/test_aftercare.py`. Needs [`migrations/038_aftercare.sql`](migrations/038_aftercare.sql);
  before it's run, the rest of Payday works and Closer skips making jobs.
Logic and tests: `api/payday_rules.py`, `tests/test_payday_rules.py`. Needs
[`migrations/029_payday_payouts.sql`](migrations/029_payday_payouts.sql). Before it's run, Payday keeps
working without rules.

| Part | Folder | Render | Address |
|---|---|---|---|
| API | `api/payday.py`, routes `/v1/payday/*` in `api/main.py` | the FirstKnock API above | api.firstknock.hsfinest.com |
| Website (Next.js, static export) | `payday/` | static site · root `payday` · build `npm ci && npm run build` · publish `out` | payday.hsfinest.com |

Setup:
1. Supabase SQL Editor: run [`migrations/023_payday_commissions.sql`](migrations/023_payday_commissions.sql)
   (also at the end of `supabase_setup.sql`).
2. FirstKnock API on Render: add `https://payday.hsfinest.com` to `WEB_ORIGINS`.
3. New Render static site from this repo as in the table, with the env vars in
   [`payday/.env.example`](payday/.env.example) (same Supabase values as FirstKnock's website, plus
   `NEXT_PUBLIC_ACCOUNTS_URL` and `NEXT_PUBLIC_COOKIE_DOMAIN=.hsfinest.com`, which Payday requires: it
   signs in only through accounts.hsfinest.com). Custom domain `payday.hsfinest.com`.
4. Redeploy accounts.hsfinest.com so its app list shows Payday.

## Miles (miles.hsfinest.com): business miles and expenses

*Miles by HS Finest* is a mileage and expense log for reps who drive for work, and what it's worth at tax time.
- **Trips:** date, miles and business purpose (the IRS asks for it). Days you checked off stops on a saved
  FirstKnock knock route show up as trips to confirm, with estimated miles (straight line between stops x 1.25).
- **Expenses:** gas, tolls, meals, supplies, phone, car upkeep. Sales Pro reads a receipt photo with Claude
  (`ANTHROPIC_API_KEY`); the photo isn't kept.
- **This year:** miles x your per-mile rate (you set it; it starts at $0.70) plus expenses, by month; CSV export of
  trips and expenses. Payday's tax panel shows the year's write-offs from Miles.
- Free: 30 trips and expenses a month; HS Finest Sales Pro: unlimited + receipt reading.

| Part | Folder | Render |
|---|---|---|
| API | `api/miles.py`, routes `/v1/miles/*`, `/v1/miles-*` in `api/main.py` | the FirstKnock API |
| Website | `miles/` | static site · build `cd miles && npm ci && npm run build` · publish `miles/out` |

Setup: run [`migrations/033_miles.sql`](migrations/033_miles.sql); add `https://miles.hsfinest.com` to the API's
`WEB_ORIGINS`; the static site needs the same env vars as Payday (see `miles/.env.example`).

### Tolls (inside Miles)

Miles' **Tolls** tab (`/tolls/`) keeps toll bills, toll-violation notices, parking and parking tickets with their
pay-by dates. "📷 Read a notice" (Sales Pro; needs `ANTHROPIC_API_KEY`) fills one in from a photo, which isn't kept.
The daily email job reminds the rep 3 days before something is due and once more if it's overdue
(`api/tolls.py`, `send_reminders`). Paid business tolls and parking count toward Miles' "Tolls & parking" write-off;
fines and late fees are shown but not counted, since they aren't deductible. Tolls share Miles' free monthly limit.
Setup: run [`migrations/037_miles_tolls.sql`](migrations/037_miles_tolls.sql). The TollGuard desktop app stays separate
for drivers and fleets (and still connects through accounts.hsfinest.com/tollguard/).

## Referrals and Bookings (inside FirstKnock)

FirstKnock's **My Pipeline** has three tabs: **Leads**, **Bookings** and **Referrals**. Leads that came from them are
tagged (🤝 Referral, 📅 Booked, ✍️ Quote from Closer) and the pipeline can be filtered by where leads came from.

**Referrals** (`/referrals/`): after a sale the rep makes a referral link for the customer (or taps "Ask for
referrals" on a Won lead or a Payday sale) and texts or emails it. A friend opens `firstknock.hsfinest.com/r/?c=CODE`
(no sign-in), sees "<customer's first name> recommends <rep> at <company>", and leaves their details; they become a
lead (`ref-<id>`, due today). A reward the rep promised shows as owed once that lead is Won, until it's marked paid.
Free: 3 links on at a time; Sales Pro: unlimited. API: `api/referrals.py`; tables from
[`migrations/034_referrals.sql`](migrations/034_referrals.sql). `referrals.hsfinest.com` is now only redirect pages
(`referrals/build.mjs`, no framework): `/r/?c=CODE` links customers already shared land on the same page in FirstKnock.

**Bookings** (`/bookings/`, hours at `/bookings/hours/`): the rep sets their hours (days and times, visit length, gap,
notice, how far ahead, time zone) and texts their booking link when someone says "not a good time". Customers book
on `booked.hsfinest.com/b/?c=CODE` (no sign-in; times in their own time zone) and cancel from
`booked.hsfinest.com/b/cancel/`: that site now has only those pages, and anything else forwards to FirstKnock. Both
sides get a confirmation email, the daily job sends a reminder the day before (email only for now), and each booking
is a pipeline lead (`book-<id>`) on that day; cancelling clears the follow-up. A database index stops two bookings
taking the same time. Free: 10 bookings a month; Sales Pro: unlimited. API: `api/booked.py`; tables from
[`migrations/035_booked.sql`](migrations/035_booked.sql).

## Closer (closer.hsfinest.com): quote, sign on screen, record the deposit

*Closer by HS Finest*: the rep writes a quote (lines, discount, tax, deposit due, terms, good-until date, and their
own commission, which the customer never sees), starting from a FirstKnock lead with "✍️ Write a quote" or from
scratch. The customer signs at `closer.hsfinest.com/q/?c=CODE` (no sign-in): on the rep's phone handed across the
table, or from a texted link. They type their name, sign with a finger and tick that they accept. Closer stores the
signature (a small PNG), the time, the address it came from and a SHA-256 fingerprint of exactly what was signed; a
signed quote can't be edited or deleted. Signing marks the lead Won in FirstKnock (keeping the rep's notes; a new
`quote-<id>` lead if it didn't come from one), logs the sale in Payday with the rep's default payout rule (skipped,
not blocked, for a free account at its Payday limit), starts a job on Payday's Jobs tab (even when the sale was
skipped) and emails both sides. The customer's email includes their install status link from that job. Closer takes no payments: the rep records
the deposit (amount, how, date, note). Free: 5 quotes a month; Sales Pro: unlimited. API: `api/closer.py` (public
routes rate-limited per address). Setup: run [`migrations/036_closer.sql`](migrations/036_closer.sql); add
`https://closer.hsfinest.com` to `WEB_ORIGINS`; Render static site `cd closer && npm ci && npm run build`, publish
`closer/out`.

## Checks

- `pytest` runs the API and core logic tests.
- [`e2e/`](e2e/) clicks through the main flows of the FirstKnock, Payday, Crew, Miles and Closer websites (plus Booked's public pages) in a real browser
  (Playwright), against a fake API: adding Discover leads to the pipeline, phone layout, a saved route
  check-off, logging a Payday sale and the free limit, and joining a Crew team. Build the sites with
  `NEXT_PUBLIC_SUPABASE_URL=https://e2e.supabase.co` (and `NEXT_PUBLIC_ACCOUNTS_URL` for the others),
  then `cd e2e && npm install && npx playwright test`. CI runs both on every pull request.
- Error alerts: set `SENTRY_DSN` on the FirstKnock API (Render) to send unexpected errors to Sentry.

## Your data (download and delete)

accounts.hsfinest.com has **Download your data** (`GET /v1/account/export`: everything from FirstKnock, Payday
and Crew in one JSON file) and **Delete your account** (`DELETE /v1/account`, typed confirmation). Deleting
cancels a personal HS Finest Sales Pro subscription first, so it's never charged again. It refuses while the
person manages a team on the paid team plan, deletes a free team they manage, removes their rows from every
table (`api/account.py`) and then the Supabase account. Stock Scanner and TollGuard keep their own data.
The API needs `https://accounts.hsfinest.com` in `WEB_ORIGINS`.

Rate limits (`api/limits.py`): Crew join codes (10 tries per 10 minutes), data downloads (5 an hour) and
account deletion (3 an hour), per person.

## Plans (HS Finest Sales Pro and Sales Team)

One plan covers the HS Finest sales apps (FirstKnock, Payday and Crew), on the shared HS Finest account.
Stock Scanner keeps its own plans.

| Plan | Price | Includes |
|---|---|---|
| Free | $0 | FirstKnock's top 10 leads per search and 25 saved leads; Payday up to 15 sales a month; Crew teams up to 3 reps |
| **HS Finest Sales Pro** | $29/mo or $290/yr | FirstKnock Pro (every lead, lead email, contact lookup, unlimited pipeline, CSV) + unlimited Payday |
| **HS Finest Sales Team** | $25 per rep seat a month (or $250/yr) | Crew with no rep limit, and Sales Pro for every rep on the team; manager seat free |

How it works (`api/billing.py`): a personal plan lives in the user's Supabase `app_metadata` (set by the
Stripe webhook, internally `plan: "pro"`); a team plan lives on `crew_teams`
([`migrations/025_sales_team_plan.sql`](migrations/025_sales_team_plan.sql)). The API treats anyone on a
paid team as Pro. Seat counts follow the team: reps joining or leaving update the Stripe subscription
(prorated). Checkout can start from FirstKnock's Account page, Payday's Plan page or Crew's Team page and
returns there.

API env vars: `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_YEARLY` (Sales Pro) and `STRIPE_PRICE_TEAM_MONTHLY` /
`STRIPE_PRICE_TEAM_YEARLY` (Sales Team, per seat), plus `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
The Stripe webhook needs `checkout.session.completed` and `customer.subscription.created/updated/deleted`.

## Crew (crew.hsfinest.com): teams for sales managers

*Crew by HS Finest* gives door-to-door sales managers a team: a live leaderboard (closes, leads
worked, leads added; commission for managers only), contests with prizes, and territories. Reps join
with a code or invite link and their HS Finest account. Numbers come from what reps already log:
FirstKnock pipeline leads (added, worked, won) and Payday sales.

| Part | Folder | Render | Address |
|---|---|---|---|
| API | `api/crew.py`, routes `/v1/crew/*` in `api/main.py` | the FirstKnock API above | api.firstknock.hsfinest.com |
| Website (Next.js, static export) | `crew/` | static site · build `cd crew && npm ci && npm run build` · publish `crew/out` | crew.hsfinest.com |

Setup:
1. Supabase SQL Editor: run [`migrations/024_crew_teams.sql`](migrations/024_crew_teams.sql)
   (also at the end of `supabase_setup.sql`).
2. FirstKnock API on Render: add `https://crew.hsfinest.com` to `WEB_ORIGINS`.
3. New Render static site from this repo as in the table, with the env vars in
   [`crew/.env.example`](crew/.env.example). Custom domain `crew.hsfinest.com`.

Three audiences share one workspace, chosen from the sidebar:

- **🧭 Sales rep — find customers:** discover new business customers by area + category from
  **live OpenStreetMap data** (Overpass API, no key/billing), scored for how winnable they are,
  with a private pipeline.
- **🏢 Company — find reps / 🙋 Rep — find companies:** an open marketplace where reps list
  their coverage & deals and companies post product lines/opportunities, matched to each other.
- **🛍️ Customer — find a rep & deals:** browse and compare reps by a best-match score, request
  intros, and leave reviews.

Plus **🗺 Territory Intelligence** (per-metro activity and matches) and **⭐ Saved** reps/opportunities.

## Architecture
`app.py` is the Streamlit UI; core logic lives in focused modules:

| Module | Responsibility |
|---|---|
| `prospecting_core` | HTML/text utils, lead scoring & heat, geo distance/area matching, pipeline payloads |
| `rep_match_score` | Rep↔opportunity match scoring, product-line conflict detection, confidence labels |
| `review_system` | Review payloads, status, rating clamp/dedup, summaries |
| `monetization` | Plans & entitlements gating (contact, full profile, advanced search, territory intel, featured) |
| `auth_system` | Account roles, sessions, permission checks |
| `connection_requests` | Company↔rep connection requests + contact-visibility rules |
| `profile_claims` | Reps claiming an existing listing |
| `shortlists` | Saved reps/companies/opportunities |
| `territory_intelligence` | Matching reps/opportunities/companies + metro activity |
| `deployment_status` | App/schema version helpers and deployment diagnostics |

## Data & modes
- **Prospecting (rep side)** always uses live OpenStreetMap/Overpass + Nominatim geocoding — no key.
- **Marketplace (everything else)** runs in two modes automatically:
  - **🟡 Demo mode** (no secret): a seeded roster + session state. Good for local dev / demos.
  - **🟢 Live mode** (Supabase secrets set): reps/companies/leads/reviews/pipeline persist in a
    shared Postgres DB, reached over the Supabase REST API using `requests` (no extra dependency).

**Security model:** public visitors read only what's meant to be public (approved listings,
verified reviews). All writes — sign-ups, leads, reviews, pipeline, listing management — go
**server-side with the Supabase `service_role` key** after validation and rate-limits. Customer
lead details are private (service-role only) and reps are notified by email.

## Enable live mode (config only)
1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor → run [`supabase_setup.sql`](supabase_setup.sql)** — creates/updates the `reps`,
   `leads`, `reviews`, `pipeline_entries` (and related) tables and RLS policies. It's idempotent.
   The setup also writes `schema_migrations` through version `020`, so the app can report whether
   the live database is current.
3. **Project Settings → API** → copy the **Project URL**, the **anon** key, and the **service_role**
   key.
4. Add secrets (Streamlit Cloud → Settings → Secrets, or local `.streamlit/secrets.toml` — see
   [`.streamlit/secrets.toml.example`](.streamlit/secrets.toml.example)):
   ```toml
   [supabase]
   url = "https://YOUR-PROJECT-REF.supabase.co"
   key = "YOUR-ANON-PUBLIC-KEY"
   service_key = "YOUR-SERVICE-ROLE-KEY"   # required for all live writes
   [app]
   base_url = "https://YOUR-STREAMLIT-APP-URL"   # builds one-time verified-review links
   [smtp]                                         # optional: lead/edit-code emails via Resend
   password = "re_YOUR_RESEND_API_KEY"
   from = "leads@hsfinest.ai"
   ```
5. Reload, then open **🩺 Deployment Status** in the sidebar to confirm the app version, schema
   version, required tables, and required columns. Empty at first — use **Load sample reps** once,
   or let real reps/companies register. If the page reports missing schema pieces, use the `fix`
   column to see whether to run the full setup SQL or a specific migration file.

Each layer degrades gracefully: no `[smtp]` → data still saves, no email; no `service_key` →
live writes are read-only; no `[supabase]` → session/demo mode. The app never white-screens on
missing config — it does as much as it's configured to do.

## Notable features
- **Lead scoring** (rep side) adapts to **what you sell** ("What do you sell?" → the weighting of
  no-website / storefront / operational signals changes per product line).
- **Best-match** ranking on the marketplace = deal strength + rating + response speed, with
  ZIP/city + **search-radius** matching and a match-confidence explanation.
- **Verified reviews** (one-time token issued on intro request) drive the real rating.
- **Rep listing management** via an emailed **edit code** (SHA-256 hashed): edit / pause / delete.
- **Trust & safety:** email/blocked-word/link/length/dedup checks + per-session rate limits.
- **Monetization:** plans & entitlements gate contact, full profiles, advanced search, and
  territory intelligence.
- **Mobile:** long result lists are paginated ("Show more") and the map is collapsed by default,
  so scrolling stays smooth on phones.
- **Deployment status:** the sidebar includes an admin-gated diagnostics page for Supabase table
  reachability, required-column drift, schema migration version, app version, and service-role
  configuration.

## Run locally
```bash
cd sales_prospector
python3 -m venv .venv
./.venv/bin/pip install -r requirements.txt
./.venv/bin/streamlit run app.py
```

## Validate before deploy
```bash
python3 scripts/production_smoke.py
```

The smoke check compiles the Streamlit app and core modules, then runs the unit test suite.
GitHub Actions runs the same smoke check on pushes and pull requests to `main`.

## Deploy (Streamlit Cloud)
Point a new app at `sales_prospector/app.py` with this folder's `requirements.txt`. Runs in demo
mode with no secrets; add the `[supabase]` block above to go live.

## Notes & limits
- Business data © OpenStreetMap contributors; coverage/detail vary by area, and OSM has no
  ratings/reviews. Overpass is a shared free service — keep "Max results" modest.
- Marketplace reps/companies are proprietary data (no public directory exists), so demo mode
  ships with fabricated sample listings clearly badged as samples.
