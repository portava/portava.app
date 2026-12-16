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
--     never reads it, and the recovery needs it.
--
-- WHAT IT COSTS. From here the previous worker applies dispute reports in the
-- order they arrive again, and marks their receipts processed. A later delivery
-- will not repair that.
--
-- Never drop the column to make 4344 apply again: that loses which disputes had closed.
LOCK TABLE public.payment_transactions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.rent_buddy_booking_payments IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS ptx_rab_chargeback_fence ON public.payment_transactions;
DROP TRIGGER IF EXISTS rbbp_dispute_fence ON public.rent_buddy_booking_payments;
ALTER TABLE public.rent_buddy_booking_payments
  DROP CONSTRAINT IF EXISTS rbbp_dispute_state,
  DROP CONSTRAINT IF EXISTS rbbp_dispute_evidence_shape;
DROP FUNCTION IF EXISTS public.rab_chargeback_fence(), public.rab_dispute_state_fence(),
  public.rab_replay_dispute_evidence(), public.rab_require_settled_disputes(), public.rab_dispute_findings(),
  public.rab_booked_losses(), public.rab_dispute_state_ok(text, jsonb), public.rab_dispute_unsettled(jsonb),
  public.rab_dispute_lost(jsonb), public.rab_dispute_evidence_ok(jsonb), public.rab_dispute_facts_ok(jsonb, boolean);
COMMIT;
