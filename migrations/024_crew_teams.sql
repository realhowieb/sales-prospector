-- Crew (crew.hsfinest.com): teams for door-to-door sales managers and their reps.
-- A manager creates a team and shares its join code; reps join with their HS Finest account.
-- Joining shares a rep's FirstKnock and Payday activity counts with the team (commission totals
-- with managers only). Written only by the FirstKnock API with the service key; RLS on with no
-- policies keeps it private.
create table if not exists crew_teams (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  owner_user_id uuid not null,
  join_code     text not null unique,
  created_at    timestamptz not null default now()
);

create table if not exists crew_members (
  team_id      uuid not null references crew_teams(id) on delete cascade,
  user_id      uuid not null,
  email        text not null default '',
  display_name text not null default '',
  role         text not null default 'rep' check (role in ('manager', 'rep')),
  territory    text not null default '',
  joined_at    timestamptz not null default now(),
  primary key (team_id, user_id)
);

-- One team per person for now.
create unique index if not exists crew_members_user_unique on crew_members(user_id);

create table if not exists crew_contests (
  id         bigint generated always as identity primary key,
  team_id    uuid not null references crew_teams(id) on delete cascade,
  title      text not null,
  metric     text not null check (metric in ('closes', 'leads_worked', 'leads_added', 'commission')),
  starts_on  date not null,
  ends_on    date not null,
  prize      text not null default '',
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);

create index if not exists crew_contests_team_idx on crew_contests(team_id, ends_on desc);

alter table crew_teams enable row level security;
alter table crew_members enable row level security;
alter table crew_contests enable row level security;
