BEGIN;
-- Operational rollback of 4347 (lost trail fare disputes reach the journal).
-- 1. Run the recovery until it reports nothing owed (src/scripts/recoverTrailChargebacks.ts).
--    It stops working once this script has run.
-- 2. Run this script. It restores 4320's recorder, word for word, and drops
--    the posting and the two read functions. It also removes 4347's own migration
--    receipt, so the readiness check refuses the new worker (one already running
--    within 30 seconds) and the migration planner offers 4347 again. Recorded
--    disputes, processed events and posted chargebacks all stay.
-- 3. The worker that posts losses then answers 503 to every lost trail dispute:
--    4320's recorder does not name the fare to charge back. A previous worker
--    acknowledges a loss without posting it again, which is the defect 4347 fixed.
-- Rolling forward: re-apply 4347 and run the recovery. It finds what the
-- previous worker acknowledged in between, because it compares the recorded
-- disputes with the journal.
--
-- WHEN IT REFUSES, changing nothing
--   a loss is owed          step 1 is not finished. The functions dropped here are the only thing that names an owed
--                           loss, and 4320's recorder lets the previous worker acknowledge its next report.
--   another recorder        the installed recorder is neither 4347's nor 4320's, so a later change owns it and would
--                           be lost without a word.
-- A held loss (conflicting reports, beyond the fare, or not what the journal holds) does not stop it: its reports and
-- postings stay, and 4347 holds it again when it is back. Nor does a loss owed by an erased account: the recovery lists
-- it as refused on every run, so waiting for it would refuse this script for good. Nor does a loss that was booked and then
-- reversed by a person. It names how many there are of each.
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trail_fare_disputes IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE owed bigint; held text;
BEGIN
 IF coalesce((SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure('public.trail_record_fare_dispute(text,jsonb)')),'')
   NOT IN ('8a9f0676d134fec99a7dfd3741a3899a4e406c55328b61d3b6784fc6b6256df6','97ec6f6d795294c9396d66cfa7e7bb3964277757dea9e8edc205a649d15c801e') THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4347): trail_record_fare_dispute is neither 4347''s nor 4320''s';
 END IF;
 -- Already rolled back: there is nothing left to ask, and running this again changes nothing.
 IF to_regprocedure('public.trail_fare_losses(uuid)') IS NULL THEN RETURN; END IF;
 SELECT count(*) INTO owed FROM public.trail_fare_losses(NULL) l WHERE l.status='owed' AND EXISTS (SELECT FROM public.profiles u WHERE u.id=l.payer);
 IF owed>0 THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4347): % lost fare dispute(s) owed and not booked',owed
   USING HINT='Run src/scripts/recoverTrailChargebacks.ts (it reaches the CI project only), or the same recovery as the owner, until none is owed.';
 END IF;
 SELECT string_agg(h.status||'='||h.n,', ' ORDER BY h.status) INTO held
  FROM (SELECT CASE status WHEN 'owed' THEN 'owed_by_erased_account' WHEN 'posted' THEN 'loss_booked_then_reversed' ELSE status END AS status,count(*) AS n
   FROM public.trail_fare_losses(NULL) l WHERE l.status<>'posted' OR (
    WITH RECURSIVE chain AS (SELECT t.id,0 AS reversals FROM public.payment_transactions t WHERE t.scope='trail_fare' AND t.idempotency_key=l.journal_key
     UNION ALL SELECT t.id,c.reversals+1 FROM chain c JOIN public.payment_transactions t ON t.reverses_transaction_id=c.id)
    SELECT max(reversals)%2=1 FROM chain) GROUP BY 1) h;
 IF held IS NOT NULL THEN RAISE WARNING '4347 rollback: held for a person, and not listed again until 4347 is back: %',held; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.trail_record_fare_dispute(provider text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE link public.trail_fare_intent_links; fare public.trail_fare_instructions; at timestamptz;
 claimed text:=p->>'state'; amount bigint; unit text:=p#>>'{amount,currency}';
BEGIN
 IF NOT coalesce(length(trim(provider)) BETWEEN 1 AND 128 AND length(trim(p->>'disputeRef')) BETWEEN 1 AND 256
   AND length(trim(p->>'intentRef')) BETWEEN 1 AND 256 AND claimed IN ('needs_response','under_review','won','lost')
   AND jsonb_typeof(p#>'{amount,amountMinor}')='number' AND p#>>'{amount,amountMinor}' ~ '^[1-9][0-9]{0,15}$'
   AND unit ~ '^[A-Z]{3}$' AND jsonb_typeof(p->'recipientRef') IN ('null','string')
   AND jsonb_typeof(p->'updatedAt')='string',false) THEN RETURN '{"error":"invalid"}'; END IF;
 BEGIN at:=(p->>'updatedAt')::timestamptz;
 EXCEPTION WHEN others THEN RETURN '{"error":"invalid"}'; END;
 amount:=(p#>>'{amount,amountMinor}')::bigint;
 SELECT * INTO link FROM public.trail_fare_intent_links l WHERE l.processor=provider AND l.intent=p->>'intentRef'
   AND l.recipient IS NOT DISTINCT FROM p->>'recipientRef';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction;
 PERFORM pg_advisory_xact_lock(hashtextextended(fare.trip_id::text,4104));
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction FOR UPDATE;
 IF fare.claimed_at IS NULL OR fare.material->>'currency' IS DISTINCT FROM unit
   OR amount>(fare.material->>'amount_minor')::bigint
   OR EXISTS(SELECT FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
     AND d.instruction<>link.instruction) THEN RETURN '{"error":"mismatch"}'; END IF;
 INSERT INTO public.trail_fare_disputes VALUES(link.instruction,provider,p->>'disputeRef',at,
   CASE claimed WHEN 'needs_response' THEN 0 WHEN 'under_review' THEN 1 ELSE 2 END,claimed,amount,unit) ON CONFLICT DO NOTHING;
 RETURN (SELECT jsonb_build_object('state',d.state,'amount_minor',d.amount_minor,'currency',d.currency,'at',d.provider_time)
   FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
   ORDER BY d.state_rank DESC,(d.state='lost') DESC,d.provider_time DESC LIMIT 1);
END; $$;
REVOKE ALL ON FUNCTION public.trail_record_fare_dispute(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_record_fare_dispute(text,jsonb) TO service_role;
DROP FUNCTION IF EXISTS public.trail_post_fare_chargeback(jsonb);
DROP FUNCTION IF EXISTS public.trail_unposted_fare_losses(text,integer);
DROP FUNCTION IF EXISTS public.trail_fare_losses(uuid);
DO $receipt$
BEGIN
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4347_trail_fare_chargeback_recovery.sql';
 END IF;
END $receipt$;
COMMIT;
