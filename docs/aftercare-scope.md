# Aftercare: scope

**Aftercare is a "Jobs" tab inside Payday** (payday.hsfinest.com/jobs/), not a separate app (owner decided 2026-12-08).
It covers the time from **signed** to **installed and safe**: every deal a rep closed, where its job stands, which
deals are likely to cancel, and what commission each one puts at risk.

Status: **v1 built 2026-12-08** (branch `aftercare`). Written 2026-12-08.

**What changed while building v1:**
- The stage isn't stored. It's worked out from the job's dates (cooling-off end, install date, installed date, hold,
  cancelled), so it can't drift from the facts. The table keeps `on_hold`/`held_at`/`cancelled_on` instead of `stage`.
- The "stuck in a stage" rule became two concrete ones: no install date after N days, and on hold for N days.
- The morning alert is its own short email from the same daily job, sent only when something new needs the rep,
  not a section inside FirstKnock's lead email (that one is Pro-only and tied to a territory).
- The status link is sent from the job (text, email or copy). Since PR "Closer: install status link in the signed
  email", it's also in the customer's signed-quote email, and a signing starts a job even when a free account's Payday
  sale is skipped at its monthly limit.

## Why

After Closer marks a deal Won and Payday logs it, the rep has nothing to go on until a paycheck is short. Deals die
in that gap: the customer cancels inside the cooling-off window, an install never gets scheduled, financing falls through,
or a site survey kills the job. Each of those becomes a cancellation or a clawback that the rep finds out about late.

## What already exists (don't rebuild it)

| Already in the suite | Where |
|---|---|
| Signed quote → Payday sale (`quotes.payday_sale_id`) | `api/closer.py` `sign()` |
| Install date on a sale; payouts re-dated from it | `payday_sales.installed_on` (migration 030), `api/payday_rules.py` `plan()` |
| Clawback window per rule/sale; "at risk / safe after" on the cash-flow timeline | `payday_rules.clawback_days`, `payday/src/components/CashFlow.tsx` |
| Sale status `pending / paid / clawed_back / cancelled` | `payday_sales.status` |
| Late-payment emails from the daily job | `api/payday_alerts.py`, `.github/workflows/weekly-digest.yml` (daily cron) |
| Referral links for a happy customer | `api/referrals.py`, migration 034 |

**Aftercare's job:** track the *job*, not the money. It's the only place that sets `installed_on` and cancellations,
and Payday keeps doing all the commission math from them.

## Who it's for

Door-to-door and in-home reps whose pay depends on an install or activation: security, solar, HVAC, roofing,
pest control, windows. These are the same trades as `trades.py`. Phase 2 adds managers through Crew.

## v1: one feature PR

### 1. Jobs board (`payday/src/app/jobs/`)
- New nav entry **Jobs** in `payday/src/components/Nav.tsx`, between Sales and Payout rules.
- The dashboard's "at risk" area links to it: clawback risk (already there) and job risk (new) sit side by side.
- A job is created **automatically when a Closer quote is signed** (hook in `closer.sign()` next to the Payday sale).
  For deals closed outside Closer, there's "Track this sale" on any Payday sale, plus a manual "Add job".
- Board columns are stages: **Sold → Cooling-off → Scheduled → Installed → Safe**, with **On hold** and
  **Cancelled** off to the side. One tap moves a job to the next stage. Rep-defined stage names come in phase 2.
- Each card shows the customer, days in stage, install date, **commission at stake** (from the linked Payday sale)
  and the next action.
- On a phone the board is a stacked list ("Needs you today" first). That's how reps will mostly use it.

### 2. Cooling-off tracker
- `cancel_window_ends` = signed date + N business days. The default is 3 business days (the FTC door-to-door rule).
  Reps can change it in settings because state rules and company policies differ, and the app gives no legal advice.
- During the window, the job sits in **Cooling-off** with a countdown and a suggested check-in message (sent as a
  `sms:`/`mailto:` link, the same way referrals work, so no SMS provider is needed).

### 3. Risk flags (simple rules, no ML)
A job is flagged **at risk** when any of these is true:
- Still in the cooling-off window and the rep hasn't logged contact since signing.
- Not scheduled after X days (default 7).
- The scheduled install date has passed and the job isn't marked installed.
- In the same stage longer than the rep's typical time (default 14 days).
- The customer asked a question or a reschedule on the status page (see 4) and it hasn't been answered.

The header totals it: **"$1,240 of commission at risk on 3 jobs."**

### 4. Customer status page (cuts cancellations)
- `payday.hsfinest.com/s/?c=CODE` with no sign-in, the same pattern as Closer's `/q/` and Booked's `/b/`.
- The customer never sees "Payday" (it's the rep's commission app). The page is branded with the rep's company and
  name from `closer_profiles`, says "Your install status," and leaves out every money figure except the customer's own
  quote total.
- It shows the stage timeline, the install date, the rep's name and phone, and what to expect next.
- Buttons: **"I have a question"** and **"I need to reschedule."** Each logs an event and emails the rep (Resend).
- The link is sent from Closer's "signed" screen and from the job card. When the customer opens it, the job card
  shows "Seen," which also helps judge how engaged they are.

### 5. Sync with Payday and FirstKnock
- **Installed** → sets `payday_sales.installed_on` through the existing Payday install path, so payouts re-date
  and the clawback countdown starts as it does now. The Sales page's "Installed" button and the job's stage stay in
  step: either one updates both.
- **Safe**: Aftercare moves the job there automatically on the clawback "safe after" date. No new math; it reads
  Payday's.
- **Cancelled** (with a reason: buyer's remorse, financing, site survey, moved, other) → the Payday sale becomes `cancelled`
  (or `clawed_back` if anything was already paid), and the FirstKnock pipeline lead gets a note.

### 6. Morning email section
- Adds an "Aftercare" block to the existing daily job: installs today and this week, jobs at risk, and cooling-off
  windows closing today. One email, not a new one.

### 7. Suite plumbing
- No new tile or site. Update Payday's description on accounts.hsfinest.com to mention install tracking.
- Covered by **Download your data** and **Delete your account** (`api/account.py`).
- Plan: part of Payday, so included in **HS Finest Sales Pro**. On Free, 5 open jobs at a time, alongside Payday's
  15 sales a month.

## Data (migration `038_aftercare.sql`)

```sql
aftercare_jobs (
  id, owner_user_id,
  quote_id, payday_sale_id, prospect_id,          -- links; any may be null
  customer_name, customer_phone, customer_email, address,
  stage text check (stage in ('sold','cooling_off','scheduled','installed','safe','on_hold','cancelled')),
  stage_since timestamptz,
  signed_on date, cancel_window_ends date,
  install_on date,                                -- scheduled
  installed_on date,                              -- actual (mirrors payday_sales.installed_on)
  cancel_reason text,
  status_code text unique,                        -- public link, 16 random chars
  status_seen_at timestamptz,
  last_contact_at timestamptz,
  note text, created_at, updated_at
)
aftercare_events (id, owner_user_id, job_id, kind, detail jsonb, at)
  -- kind: stage, note, contact, customer_question, customer_reschedule, link_sent, link_seen
aftercare_settings (user_id, cancel_business_days default 3, unscheduled_days default 7,
                    stuck_days default 14, email_section boolean default true)
```
RLS on, with all writes server-side through the service key. That's the same model as every other table here.

## Build shape (inside Payday)

| Part | Where |
|---|---|
| Logic + tests | `api/aftercare.py` (stages, cooling-off business days, risk rules), `tests/test_aftercare.py` |
| Routes | `/v1/payday/jobs/*` in `api/main.py`; public `/v1/payday/status/{code}` (rate-limited via `api/limits.py`) |
| Website | `payday/src/app/jobs/` (board + job detail), `payday/src/app/s/` (customer status page), Nav entry |
| Hooks | `api/closer.py` sign → create job; Payday sale → "Track this sale"; daily job → email section |
| Setup | run migration 038, then Payday's existing Render static site redeploys on merge. No new site, domain or origin |

## Phase 2
- **Referral ask at "Safe"** (built, migration 039): "Ready for a referral" on the board and in the morning email;
  one tap creates the customer's Referrals link (reusing `api/referrals.py`, optional reward per friend) with a message
  ready to send; the job shows friends signed up.
- **Review ask at "Safe"** (built, migration 040): the rep's review link is set once (Job settings or the drawer);
  each Safe job gets a message ready to send, and sending marks it asked. One morning-email line per job covers both
  asks; review asks are emailed only once a link is set.
- **Trade steps** (built, migration 041): eight trades in `api/aftercare.TRADES` (general, security, solar, roofing,
  HVAC, windows, pest, internet). Steps sit around the install rather than replacing the stages: the stage still comes
  from the dates, the install step is `installed_on`, and the rest are days in `aftercare_jobs.steps`. A step after the
  install open 7 days flags the job. Security's "Activated" is a step after "Installed" (answers open question 3).
  Rep-defined custom steps are not built.
- **Crew manager view** (built, no migration): Crew's Jobs page (managers only) shows the team's jobs that need a
  rep with commission at stake, open jobs, cancel rate and average days from signing to install over 90 days (team and
  per rep), and why jobs cancel. Each job is judged with its rep's own settings and trade. Managers see customer name,
  product, stage and risk, never contact details; the Crew join form tells reps so.
- **Cancel reasons report**: why deals die, by month and product.

## Phase 3 (later, only if reps ask)
- Import the company's install/funding report (CSV or photo, reusing the pipeline's list import) to update stages in bulk.
- Install photos and documents on a job.
- Financing status as its own stage.

## Out of scope
- Integrations with the companies' own CRMs (no APIs available to reps).
- Sending SMS from our side (stick with `sms:` links, so there's no carrier cost or opt-in burden).
- Legal guidance on cancellation rights beyond a configurable day count.

## Open decisions for the owner
1. ~~Separate app or Payday tab?~~ **Decided 2026-12-08: a Jobs tab in Payday.**
2. Free tier cap: 5 open jobs?
3. Is the default stage list right for security (the owner's own trade)? Should "Activated" replace "Installed"?

## Done when
A signed Closer quote shows up as a job. The customer can open the status link. Marking it installed re-dates
the Payday payouts. A job past its install date gets flagged and appears in the morning email. Cancelling sets the
Payday sale to cancelled. Tests cover business-day math, risk rules and the sync. Account export and delete include
the new tables.
