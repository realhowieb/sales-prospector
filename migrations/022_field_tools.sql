-- FirstKnock field tools: where a saved lead is (for the knock route), when it was won (for win
-- stats), and a daily option for the lead email with the day's call list.
-- Safe to run more than once. The API keeps working without it; the new fields just aren't saved.
alter table pipeline_entries add column if not exists address text;
alter table pipeline_entries add column if not exists phone   text;
alter table pipeline_entries add column if not exists lat     double precision;
alter table pipeline_entries add column if not exists lon     double precision;
alter table pipeline_entries add column if not exists won_at  date;

alter table lead_digests add column if not exists frequency text not null default 'weekly';
alter table lead_digests add column if not exists include_calls boolean not null default true;
alter table lead_digests drop constraint if exists lead_digests_frequency_check;
alter table lead_digests add constraint lead_digests_frequency_check check (frequency in ('daily', 'weekly'));

create index if not exists pipeline_entries_follow_up_idx on pipeline_entries(owner_user_id, next_follow_up);

-- Ask PostgREST to pick up the new columns right away.
notify pgrst, 'reload schema';
