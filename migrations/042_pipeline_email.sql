-- FirstKnock: an email on a saved lead, for email outreach next to calls and door knocks.
-- Safe to run more than once. The API keeps working without it; the Email box just doesn't show.
alter table pipeline_entries add column if not exists email text;

-- Ask PostgREST to pick up the new column right away.
notify pgrst, 'reload schema';
