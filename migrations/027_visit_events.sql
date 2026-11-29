-- FirstKnock door knocks: one row per door visit (Not home, Talked to owner, Come back, Not interested),
-- logged from My Pipeline or a saved route. Feeds "Doors knocked" in Crew and the rep's My stats page.
-- client_id comes from the rep's phone, so a visit sent twice (e.g. after being offline) counts once.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists visit_events (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  prospect_id   text not null,
  outcome       text not null,
  local_date    date not null,             -- the day in the rep's own time zone
  happened_at   timestamptz not null default now(),
  source        text not null default 'pipeline' check (source in ('pipeline', 'route')),
  client_id     text
);

create index if not exists visit_events_owner_day_idx on visit_events(owner_user_id, local_date);
-- (028 replaces the partial unique index this used to create, which ON CONFLICT couldn't use.)
create unique index if not exists visit_events_owner_client_unique on visit_events(owner_user_id, client_id);

alter table visit_events enable row level security;

-- Crew contests can be "most doors knocked".
alter table crew_contests drop constraint if exists crew_contests_metric_check;
alter table crew_contests add constraint crew_contests_metric_check
  check (metric in ('closes', 'leads_worked', 'leads_added', 'commission', 'doors'));

notify pgrst, 'reload schema';
