-- Rollback for 4380_rab_review_release_effects.sql. Removes only what the
-- migration created. trust_events and stamp rows written while it was live remain:
-- they are credit the existing owners recorded, not part of this receipt.
-- Deploy the API without the receipt worker first, or the sweeper will log
-- "RAB review effects await retry" on every tick until it is redeployed.
BEGIN;
DROP TRIGGER IF EXISTS trust_events_rab_review_credit_guard ON public.trust_events;
DROP FUNCTION IF EXISTS public.rab_review_credit_guard();
DROP FUNCTION IF EXISTS public.rab_review_effects_backlog();
DROP FUNCTION IF EXISTS public.rab_review_effect_due(uuid);
DROP FUNCTION IF EXISTS public.rab_settle_review_effect(uuid,text,text);
DROP FUNCTION IF EXISTS public.rab_claim_review_effects(uuid);
DROP FUNCTION IF EXISTS public.rab_review_effect_eligible(public.rent_buddy_reviews);
DROP INDEX IF EXISTS public.trust_events_rab_review_once;
DROP TABLE IF EXISTS public.rab_review_effects;
DELETE FROM public.schema_migration_ledger WHERE filename='4380_rab_review_release_effects.sql';
COMMIT;
