-- Miles by HS Finest: business miles and expenses for field reps (miles.hsfinest.com).
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists miles_trips (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  trip_date     date not null,
  miles         numeric(7,1) not null check (miles > 0),
  purpose       text not null,
  from_label    text,
  to_label      text,
  source        text not null default 'manual' check (source in ('manual', 'route')),
  source_ref    text,                       -- route:<id>:<date> for a trip confirmed from a knock route
  created_at    timestamptz not null default now()
);
create index if not exists miles_trips_owner_idx on miles_trips(owner_user_id, trip_date desc);
create unique index if not exists miles_trips_source_ref_idx on miles_trips(owner_user_id, source_ref);
alter table miles_trips enable row level security;

create table if not exists miles_expenses (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  spent_on      date not null,
  amount        numeric(10,2) not null check (amount > 0),
  category      text not null default 'other',
  vendor        text,
  note          text,
  created_at    timestamptz not null default now()
);
create index if not exists miles_expenses_owner_idx on miles_expenses(owner_user_id, spent_on desc);
alter table miles_expenses enable row level security;

create table if not exists miles_settings (
  user_id       uuid primary key,
  rate_per_mile numeric(5,3) not null default 0.70,
  updated_at    timestamptz not null default now()
);
alter table miles_settings enable row level security;

notify pgrst, 'reload schema';
