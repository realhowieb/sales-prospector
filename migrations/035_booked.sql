-- Booked by HS Finest (booked.hsfinest.com): a booking link for "come back later".
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists booking_pages (
  user_id       uuid primary key,
  owner_email   text not null,
  code          text not null unique,               -- 10 random characters, the public link
  display_name  text not null default '',
  company       text not null default '',
  title         text not null default 'A quick visit',
  location_kind text not null default 'in_person' check (location_kind in ('in_person', 'phone')),
  location_note text not null default '',
  duration_min  integer not null default 30,
  buffer_min    integer not null default 0,
  hours         jsonb not null default '{}'::jsonb,  -- {"0": [["09:00","17:00"]], ...} Monday = 0
  tz            text not null default 'America/Los_Angeles',
  horizon_days  integer not null default 14,
  notice_hours  integer not null default 2,
  active        boolean not null default true,
  updated_at    timestamptz not null default now()
);
alter table booking_pages enable row level security;

create table if not exists bookings (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  page_code     text not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  name          text not null,
  email         text not null,
  phone         text,
  address       text,
  note          text,
  status        text not null default 'booked' check (status in ('booked', 'cancelled')),
  cancel_token  text not null unique,
  prospect_id   text,                              -- the FirstKnock pipeline lead (book-<id>)
  reminded_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists bookings_owner_idx on bookings(owner_user_id, starts_at);
-- The same start time can't be booked twice (a second booking fails, and the person picks another time).
create unique index if not exists bookings_one_per_slot on bookings(owner_user_id, starts_at) where status = 'booked';
alter table bookings enable row level security;

notify pgrst, 'reload schema';
