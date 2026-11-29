-- Payday (payday.hsfinest.com): a commission tracker for door-to-door reps.
-- One row per sale a rep logs, plus one settings row per rep (monthly goal, tax set-aside).
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists payday_sales (
  id                bigint generated always as identity primary key,
  owner_user_id     uuid not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  sold_on           date not null default current_date,
  customer          text not null default '',
  product           text not null default '',
  sale_amount       numeric(12,2) not null default 0,
  commission        numeric(12,2) not null default 0,
  -- pending: earned, not paid yet · paid · clawed_back: paid, then taken back · cancelled: never paid
  status            text not null default 'pending'
                    check (status in ('pending', 'paid', 'clawed_back', 'cancelled')),
  expected_pay_date date,
  paid_on           date,
  prospect_id       text,           -- the FirstKnock pipeline lead it came from, if any
  note              text not null default ''
);

create index if not exists payday_sales_owner_idx on payday_sales(owner_user_id, sold_on desc);
create unique index if not exists payday_sales_owner_prospect_unique
  on payday_sales(owner_user_id, prospect_id) where prospect_id is not null;

alter table payday_sales enable row level security;

create table if not exists payday_settings (
  user_id      uuid primary key,
  monthly_goal numeric(12,2) not null default 0,
  tax_rate     numeric(5,2) not null default 25,   -- percent of paid commission to set aside
  updated_at   timestamptz not null default now()
);

alter table payday_settings enable row level security;

create or replace function set_payday_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists payday_sales_updated_at on payday_sales;
create trigger payday_sales_updated_at
before update on payday_sales
for each row execute function set_payday_updated_at();
