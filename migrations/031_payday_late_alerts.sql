-- Payday late-payment emails: on by default, with what was already emailed so each late payment is
-- emailed once (then a weekly reminder while anything is still missing).
alter table payday_settings add column if not exists late_alerts     boolean not null default true;
alter table payday_settings add column if not exists late_alert_keys jsonb   not null default '[]'::jsonb;
alter table payday_settings add column if not exists late_alerted_on date;

notify pgrst, 'reload schema';
