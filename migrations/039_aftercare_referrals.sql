-- Payday Jobs phase 2: ask a customer for a referral once their job is Safe (installed and past its clawback window).
-- The link itself is a Referrals link (referrers, migrations/034), so friends land in the rep's FirstKnock pipeline;
-- the job keeps which link it made and when the rep asked, so it's asked once and the board can show the result.
alter table aftercare_jobs add column if not exists referrer_id       bigint;
alter table aftercare_jobs add column if not exists referral_asked_at timestamptz;

notify pgrst, 'reload schema';
