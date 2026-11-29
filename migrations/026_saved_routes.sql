-- FirstKnock saved knock routes: a rep names a built route, reopens it on any device, and checks off
-- stops as they knock (each check-off is also logged on the lead in their pipeline).
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists saved_routes (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  name          text not null,
  stops         jsonb not null default '[]'::jsonb,   -- [{id, name, address, lat, lon}] in driving order
  start         jsonb,                                -- {lat, lon} if the route starts somewhere other than stop 1
  visits        jsonb not null default '{}'::jsonb,   -- {stop id: {outcome, at}} for stops checked off
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists saved_routes_owner_idx on saved_routes(owner_user_id, updated_at desc);

alter table saved_routes enable row level security;

create or replace function set_saved_routes_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists saved_routes_updated_at on saved_routes;
create trigger saved_routes_updated_at
before update on saved_routes
for each row execute function set_saved_routes_updated_at();
