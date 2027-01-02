BEGIN;
-- Operational rollback of 4344 (Buddy payment dispute evidence).
--
-- WHEN. Only if the previous worker must decide disputes again. While 4344 is
-- installed that worker's dispute writes are refused and wait in the provider's
-- retries; nothing else it does is affected, so putting it back alone needs no
-- rollback.
--
-- WHAT THIS DOES, in one transaction
--   - drops the fence, the two CHECKs, the replay and every 4344 function;
--   - KEEPS the `disputes` column and its accepted evidence. The previous worker
--     never reads it, and the recovery needs it;
--   - removes 4344's own migration receipt. The service client's v2 capability
--     check then refuses the 4344 worker's dispute reads and writes (within its
--     30 second cache), so it cannot run without the fence, and the migration
--     applier sees 4344 as pending again. No payment, journal or webhook receipt
--     is touched.
--
-- WHAT IT COSTS. From here the previous worker applies dispute reports in the
-- order they arrive again, and marks their receipts processed. A later delivery
-- will not repair that. The recovery below does, or holds it for a person, where
-- the journal, the state or the evidence shows it. A report that changed none of
-- them leaves only its receipt: a win for a payment with no dispute on record.
-- List the gap's reports and check each at the provider:
--   SELECT provider, provider_event_id, event_type, occurred_at FROM public.payment_webhook_events
--    WHERE event_type LIKE '%dispute%' AND processed_at BETWEEN '<rolled back>' AND '<recovered>';
--
-- FORWARD RECOVERY: apply artifacts/api-server/src/migrations/4344_rab_payment_dispute_evidence.sql
-- again, unchanged. It takes the kept column over (or refuses, changing nothing),
-- accepts every loss booked in between, restores the states an accepted loss
-- settles, holds every contradiction and installs the fence. Then, as the owner:
--   SELECT * FROM public.rab_dispute_findings();          -- settle each line
--   SELECT public.rab_require_settled_disputes();         -- must not raise
-- Where 4393 is installed, run its `DO $lost$ … END $lost$;` block again in between: 4344's file puts back the fence that
-- knows only the first loss of a dispute, and takes no report that could not be read in full. Until then those are refused,
-- and nothing wrong is booked.
-- and only then roll the 4344 worker out. Rehearsed with a committed rollback by
-- src/test/db/rabPaymentDisputeRecovery.db.test.ts.
--
-- Never drop the column to make 4344 apply: that loses which disputes had closed.
--
-- WHEN IT REFUSES, changing nothing
--   loss_not_booked   an accepted loss with no chargeback. The functions dropped here are the only thing that
--                     names it, the recovery's replay books nothing, and once the provider stops retrying nobody
--                     would. Let that dispute's delivery finish, or have it sent again, and run this again.
--                     A loss that was booked and then reversed by hand does not stop it: the journal holds both
--                     movements. It is counted as loss_booked_then_reversed, and ends when a person settles the evidence.
-- Unresolved contradictions must be reconciled before rollback.
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.payment_transactions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.rent_buddy_booking_payments IN ACCESS EXCLUSIVE MODE;
DO $guard$
DECLARE unbooked bigint; others text; found text[];
BEGIN
  -- Already rolled back: there is nothing left to ask, and running this again changes nothing.
  IF to_regprocedure('public.rab_dispute_findings()') IS NULL THEN RETURN; END IF;
  SELECT array_agg(CASE WHEN f.finding = 'loss_not_booked' AND EXISTS (SELECT FROM public.payment_transactions t JOIN public.payment_transactions r ON r.reverses_transaction_id = t.id
           WHERE t.scope = 'rab_payments' AND t.idempotency_key = 'rabpay:' || f.payment_id || ':dispute:' || f.dispute_ref || ':lost') THEN 'loss_booked_then_reversed' ELSE f.finding END)
    INTO found FROM public.rab_dispute_findings() f;
  SELECT count(*) INTO unbooked FROM unnest(found) x WHERE x = 'loss_not_booked';
  IF unbooked > 0 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4344): % accepted loss(es) not booked in the journal', unbooked
      USING HINT = 'SELECT * FROM public.rab_dispute_findings() as the owner names each one.';
  END IF;
  IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p, LATERAL jsonb_each(p.disputes) x
             WHERE x.value->'reconcile'->>'reason' IS NOT NULL) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4344): contradictory dispute reports';
  END IF;
  SELECT string_agg(f.finding || '=' || f.n, ', ' ORDER BY f.finding) INTO others FROM (SELECT x AS finding, count(*) AS n FROM unnest(found) x GROUP BY x) f;
  IF others IS NOT NULL THEN RAISE WARNING '4344 rollback: left for a person, and not listed again until 4344 is back: %', others; END IF;
END $guard$;
DROP TRIGGER IF EXISTS ptx_rab_chargeback_fence ON public.payment_transactions;
DROP TRIGGER IF EXISTS rbbp_dispute_fence ON public.rent_buddy_booking_payments;
ALTER TABLE public.rent_buddy_booking_payments
  DROP CONSTRAINT IF EXISTS rbbp_dispute_state,
  DROP CONSTRAINT IF EXISTS rbbp_dispute_evidence_shape;
DROP FUNCTION IF EXISTS public.rab_chargeback_fence(), public.rab_dispute_state_fence(),
  public.rab_replay_dispute_evidence(), public.rab_require_settled_disputes(), public.rab_dispute_findings(),
  public.rab_booked_losses(), public.rab_dispute_state_ok(text, jsonb), public.rab_dispute_unsettled(jsonb),
  public.rab_dispute_lost(jsonb), public.rab_dispute_evidence_ok(jsonb), public.rab_dispute_facts_ok(jsonb, boolean);
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename = '4344_rab_payment_dispute_evidence.sql';
  END IF;
END $receipt$;
COMMIT;
