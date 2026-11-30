-- Referrals by HS Finest (referrals.hsfinest.com): customers send friends to the rep.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
-- The public page reads a link by its unguessable code through the API, never directly.
create table if not exists referrers (
  id               bigint generated always as identity primary key,
  owner_user_id    uuid not null,
  owner_email      text not null,                 -- so a friend's sign-up can add the lead to the rep's pipeline
  code             text not null unique,          -- 10 random characters, the public link
  customer_name    text not null,
  customer_contact text,
  reward           text,                          -- what the rep promised, e.g. "$50 gift card"
  note             text,
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);
create index if not exists referrers_owner_idx on referrers(owner_user_id);
alter table referrers enable row level security;

create table if not exists referrals (
  id             bigint generated always as identity primary key,
  owner_user_id  uuid not null,
  referrer_id    bigint not null references referrers(id) on delete cascade,
  name           text not null,
  phone          text,
  email          text,
  address        text,
  note           text,
  prospect_id    text,                            -- the FirstKnock pipeline lead (ref-<id>)
  reward_status  text not null default 'none' check (reward_status in ('none', 'owed', 'paid')),
  reward_paid_on date,
  created_at     timestamptz not null default now()
);
create index if not exists referrals_owner_idx on referrals(owner_user_id, created_at desc);
alter table referrals enable row level security;

create table if not exists referral_profiles (
  user_id      uuid primary key,
  display_name text not null default '',
  company      text not null default '',
  blurb        text not null default '',
  updated_at   timestamptz not null default now()
);
alter table referral_profiles enable row level security;

notify pgrst, 'reload schema';
