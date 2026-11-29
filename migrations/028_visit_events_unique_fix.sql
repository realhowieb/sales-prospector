-- Fix for 027: the "count a retried visit once" rule was a partial unique index, which Postgres can't use
-- for ON CONFLICT, so every knock insert was rejected. A plain unique index works (rows with no client_id
-- are still allowed, since NULLs never clash). Safe to run more than once.
drop index if exists visit_events_client_unique;
create unique index if not exists visit_events_owner_client_unique on visit_events(owner_user_id, client_id);

notify pgrst, 'reload schema';
