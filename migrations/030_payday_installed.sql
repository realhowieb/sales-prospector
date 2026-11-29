-- Payday: the real install date of a sale. When it's set, the "At install" payment and the payments after it
-- are dated from it instead of the payout rule's guess (e.g. 30 days after the sale).
alter table payday_sales add column if not exists installed_on date;

notify pgrst, 'reload schema';
