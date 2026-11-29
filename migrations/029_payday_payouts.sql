-- Payday payout rules and scheduled payments.
-- A rule ("10% at signing, 10% 30 days later, paid every other Friday, 90-day clawback") splits each sale
-- into dated payments in payday_payouts. Sales logged without a rule still count as one payment.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists payday_rules (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  name          text not null,
  parts         jsonb not null default '[]'::jsonb,  -- [{label, kind: percent|flat, amount, when: signing|days_after|next_payday, days}]
  schedule      jsonb,                               -- {every: weekly|biweekly|semimonthly|monthly, anchor: a known payday}
  clawback_days integer not null default 0,
  is_default    boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists payday_rules_owner_idx on payday_rules(owner_user_id);
alter table payday_rules enable row level security;

alter table payday_sales add column if not exists rule_id       bigint;
alter table payday_sales add column if not exists clawback_days integer;
alter table payday_sales add column if not exists deal_ref      text;   -- the company's deal / contract number, for audits

create table if not exists payday_payouts (
  id            bigint generated always as identity primary key,
  owner_user_id uuid not null,
  sale_id       bigint not null references payday_sales(id) on delete cascade,
  label         text not null default '',
  amount        numeric(12,2) not null default 0,
  expected_on   date,
  status        text not null default 'pending' check (status in ('pending', 'paid', 'clawed_back', 'cancelled')),
  paid_on       date,
  created_at    timestamptz not null default now()
);
create index if not exists payday_payouts_owner_idx on payday_payouts(owner_user_id, expected_on);
create index if not exists payday_payouts_sale_idx on payday_payouts(sale_id);
alter table payday_payouts enable row level security;

notify pgrst, 'reload schema';
