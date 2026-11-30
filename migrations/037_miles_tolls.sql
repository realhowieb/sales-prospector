-- Tolls in Miles (miles.hsfinest.com/tolls/): toll charges, parking, toll-violation notices and parking tickets.
-- Written only by the FirstKnock API with the service key; RLS on with no policies keeps it private.
create table if not exists miles_tolls (
  id             bigint generated always as identity primary key,
  owner_user_id  uuid not null,
  owner_email    text not null default '',          -- for due-date reminder emails
  kind           text not null default 'toll' check (kind in ('toll', 'parking', 'violation', 'ticket')),
  occurred_on    date not null,
  agency         text,
  plate          text,
  notice_no      text,
  amount         numeric(10,2) not null check (amount > 0),   -- what's owed, including any penalty
  penalty        numeric(10,2) not null default 0,            -- the fine or late fee part (not tax-deductible)
  due_on         date,
  status         text not null default 'unpaid' check (status in ('unpaid', 'paid', 'disputed', 'dismissed')),
  paid_on        date,
  business       boolean not null default true,
  note           text,
  reminded_stage text,                               -- 'soon' or 'overdue': the last reminder emailed
  created_at     timestamptz not null default now()
);
create index if not exists miles_tolls_owner_idx on miles_tolls(owner_user_id, occurred_on desc);
create index if not exists miles_tolls_due_idx on miles_tolls(due_on) where status = 'unpaid';
alter table miles_tolls enable row level security;

notify pgrst, 'reload schema';
