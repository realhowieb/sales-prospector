-- HS Finest Sales Team plan: a Crew manager pays per rep seat ($25/rep/month) and every rep on the
-- paid team gets HS Finest Sales Pro (FirstKnock Pro + Payday Pro). Teams of up to 3 reps are free.
-- Stripe tells the FirstKnock API about changes through its webhook; written only with the service key.
alter table crew_teams add column if not exists plan_status            text not null default 'free';
alter table crew_teams add column if not exists stripe_customer_id     text;
alter table crew_teams add column if not exists stripe_subscription_id text;
alter table crew_teams add column if not exists seats                  integer not null default 0;
alter table crew_teams add column if not exists plan_renews_at         timestamptz;

notify pgrst, 'reload schema';
