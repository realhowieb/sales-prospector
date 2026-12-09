-- Payday Jobs: ask a customer for a review once their job is Safe. The rep sets where reviews go once (their Google
-- Business review link, Yelp, the company's page...); the job keeps when the rep asked, so it's asked once.
alter table aftercare_settings add column if not exists review_url      text not null default '';
alter table aftercare_jobs     add column if not exists review_asked_at timestamptz;

notify pgrst, 'reload schema';
