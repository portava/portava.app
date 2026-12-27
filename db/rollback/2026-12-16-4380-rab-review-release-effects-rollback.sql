-- Rollback for 4380_rab_review_release_effects.sql. Removes only what the
-- migration created. trust_events and stamp rows written while it was live remain:
-- they are credit the existing owners recorded, not part of this receipt.
--
-- ORDER. Leave the API with the receipt worker running until nothing is owed:
--   SELECT public.rab_review_effects_backlog();
-- Then run this file, then deploy the API without that worker. In between its
-- sweeper logs "RAB review effects await retry" on every tick.
--
-- WHEN IT REFUSES, changing nothing: a released review has not brought its credit
-- yet. Only this table knows that. 4380 records every review that is released when
-- it is applied as delivered, so the credit would be lost once 4380 comes back.
-- The worker cannot finish while a hold stands on the review, or while the trust
-- engine or the stamps are switched off. To go on without those credits, write
-- their review ids down and confirm in this session:
--   SET rumazi.review_effects_given_up = 'on'
--   SELECT r.id, x.trust_at, x.passport_at, x.last_outcome FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_effects x ON x.review_id=r.id
--    WHERE r.is_public AND r.blind_until<=now() AND r.moderation_status IN ('approved','auto_approved') AND x.completed_at IS NULL;
-- A review that is released while 4380 is away counts as delivered too when it comes back.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $owed$
DECLARE owed bigint;
BEGIN
 -- Run a second time: there is nothing left to ask.
 IF to_regclass('public.rab_review_effects') IS NULL THEN RETURN; END IF;
 -- No review may be released, and no worker may record a credit, between the question and the end of this file.
 LOCK TABLE public.rent_buddy_reviews IN SHARE MODE;
 LOCK TABLE public.rab_review_effects IN ACCESS EXCLUSIVE MODE;
 SELECT count(*) INTO owed FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_effects x ON x.review_id=r.id
  WHERE r.is_public AND r.blind_until<=now() AND r.moderation_status IN ('approved','auto_approved') AND x.completed_at IS NULL;
 IF owed>0 AND current_setting('rumazi.review_effects_given_up',true) IS DISTINCT FROM 'on' THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4380): % released review(s) have not brought their credit yet',owed
   USING HINT='Let the review worker finish: SELECT public.rab_review_effects_backlog(). The head of this file says what to do with one that it cannot finish.'; END IF;
END $owed$;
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
