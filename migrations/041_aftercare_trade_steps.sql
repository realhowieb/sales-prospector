-- Payday Jobs: steps per trade. The rep picks their trade (solar: survey, permit, install, inspection, turned on;
-- security: install, activated...) and each job keeps the day each step was done. The install step stays
-- installed_on, so the clawback math doesn't change. A job can use another trade than the rep's default.
alter table aftercare_settings add column if not exists trade text not null default 'general';
alter table aftercare_jobs     add column if not exists trade text;
alter table aftercare_jobs     add column if not exists steps jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
