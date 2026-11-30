-- Closer by HS Finest (closer.hsfinest.com): quotes signed on screen, deposits recorded by the rep.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists closer_profiles (
  user_id         uuid primary key,
  company         text not null default '',
  rep_name        text not null default '',
  phone           text not null default '',
  terms           text not null default '',
  tax_rate        numeric not null default 0,
  deposit_percent numeric not null default 0,
  updated_at      timestamptz not null default now()
);
alter table closer_profiles enable row level security;

create table if not exists quotes (
  id             bigint generated always as identity primary key,
  owner_user_id  uuid not null,
  owner_email    text not null default '',
  code           text not null unique,               -- 16 random characters, the signing link
  status         text not null default 'open' check (status in ('open', 'signed', 'void')),
  title          text not null default 'Quote',
  customer_name  text not null,
  customer_email text,
  customer_phone text,
  address        text,
  prospect_id    text,                               -- the FirstKnock lead (or quote-<id> once signed)
  items          jsonb not null default '[]'::jsonb, -- [{"desc": "...", "qty": 1, "price": 100}]
  discount       numeric not null default 0,
  tax_rate       numeric not null default 0,
  subtotal       numeric not null default 0,
  tax            numeric not null default 0,
  total          numeric not null default 0,
  deposit_due    numeric not null default 0,
  terms          text not null default '',
  valid_until    date,
  commission     numeric not null default 0,         -- the rep's own number; never shown to the customer
  signed_name    text,
  signature      text,                               -- the drawn signature, a PNG data URL
  signed_at      timestamptz,
  signed_ip      text,
  signed_hash    text,                               -- SHA-256 of what was signed
  deposit_amount numeric,
  deposit_method text,
  deposit_on     date,
  deposit_note   text,
  payday_sale_id bigint,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists quotes_owner_idx on quotes(owner_user_id, updated_at desc);
alter table quotes enable row level security;

notify pgrst, 'reload schema';
