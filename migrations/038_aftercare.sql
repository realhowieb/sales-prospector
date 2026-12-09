-- Aftercare: the Jobs tab in Payday. Tracks each sold job from signing to installed and past its clawback
-- window, flags jobs likely to cancel, and gives the customer a status page (payday.hsfinest.com/s/?c=CODE).
-- A job's stage is worked out from its dates (cooling-off end, install date, installed date, hold, cancelled),
-- not stored, so it can't drift from the facts. Written only with the service key, like every Payday table.

create table if not exists aftercare_jobs (
  id                   bigint generated always as identity primary key,
  owner_user_id        uuid not null,
  owner_email          text not null default '',          -- so a customer's question can be emailed to the rep
  quote_id             bigint,                            -- the Closer quote it came from, if any
  payday_sale_id       bigint,                            -- the Payday sale it pays out on, if any
  prospect_id          text,                              -- the FirstKnock lead, if any
  customer_name        text not null,
  customer_phone       text,
  customer_email       text,
  address              text,
  product              text not null default '',
  signed_on            date not null default current_date,
  cancel_window_ends   date,                              -- last day the customer can cancel (null: no window)
  install_on           date,                              -- the scheduled install date
  installed_on         date,                              -- the real install date (kept in step with payday_sales.installed_on)
  on_hold              boolean not null default false,
  held_at              timestamptz,
  cancelled_on         date,
  cancel_reason        text,
  status_code          text not null unique,              -- 16 random characters, the customer's status link
  status_seen_at       timestamptz,                       -- last time the customer opened it
  last_contact_at      timestamptz,                       -- last time the rep logged a check-in
  customer_request_at  timestamptz,                       -- last question or reschedule from the status page
  note                 text not null default '',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists aftercare_jobs_owner_idx on aftercare_jobs(owner_user_id, signed_on desc);
create unique index if not exists aftercare_jobs_owner_sale_unique
  on aftercare_jobs(owner_user_id, payday_sale_id) where payday_sale_id is not null;
create unique index if not exists aftercare_jobs_owner_quote_unique
  on aftercare_jobs(owner_user_id, quote_id) where quote_id is not null;
alter table aftercare_jobs enable row level security;

create table if not exists aftercare_events (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  job_id        bigint not null references aftercare_jobs(id) on delete cascade,
  kind          text not null,      -- created, scheduled, installed, hold, resume, cancelled, reopened, contact,
                                    -- customer_question, customer_reschedule, link_sent, note
  detail        jsonb not null default '{}'::jsonb,
  at            timestamptz not null default now()
);
create index if not exists aftercare_events_job_idx on aftercare_events(job_id, at desc);
create index if not exists aftercare_events_owner_idx on aftercare_events(owner_user_id);
alter table aftercare_events enable row level security;

create table if not exists aftercare_settings (
  user_id              uuid primary key,
  cancel_business_days integer not null default 3,    -- cooling-off window after signing (0: none)
  unscheduled_days     integer not null default 7,    -- flag a job with no install date after this many days
  hold_days            integer not null default 14,   -- flag a job on hold this long
  email_alerts         boolean not null default true, -- morning email when a job needs attention
  alert_keys           jsonb   not null default '[]'::jsonb,
  alerted_on           date,
  updated_at           timestamptz not null default now()
);
alter table aftercare_settings enable row level security;

notify pgrst, 'reload schema';
