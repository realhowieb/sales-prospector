-- FirstKnock Spots: vacant / for-lease buildings a rep is watching for a tenant.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists spots (
  id             bigint generated always as identity primary key,
  owner_user_id  uuid not null,
  address        text,
  city           text,
  lat            double precision,
  lon            double precision,
  kind           text not null default 'for_lease' check (kind in ('for_lease', 'vacant', 'coming_soon', 'construction')),
  note           text,
  broker_name    text,
  broker_company text,
  broker_phone   text,
  broker_email   text,
  status         text not null default 'watching' check (status in ('watching', 'tenant_found', 'won', 'closed')),
  matches        jsonb not null default '[]'::jsonb,   -- permits / licenses / listings / news found at the address
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists spots_owner_idx on spots(owner_user_id, status);
alter table spots enable row level security;

notify pgrst, 'reload schema';
