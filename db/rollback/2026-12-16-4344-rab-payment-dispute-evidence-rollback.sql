BEGIN;
-- Operational rollback of 4344 (Buddy payment dispute evidence).
-- 1. Put the previous worker back first if it must run. It ignores `disputes`,
--    but while the CHECKs below stand, its stale dispute writes are refused
--    (that is their purpose) and the provider retries them until step 2.
-- 2. This script: drop the two CHECKs, the replay and the check functions.
--    KEEP the column and its evidence. The previous worker never reads it, and
--    rolling forward needs it. Dropping it loses which disputes had closed, so
--    do that only after exporting it (the commented line at the end).
-- Rolling forward again: re-run 4344's ALTER TABLE … ADD CONSTRAINT lines after
-- the replay. A row the previous worker moved against its evidence fails that
-- validation. Find it with:
--   SELECT id FROM public.rent_buddy_booking_payments WHERE NOT public.rab_dispute_state_ok(state, disputes);
-- (with 4344's functions recreated first).
ALTER TABLE public.rent_buddy_booking_payments
  DROP CONSTRAINT IF EXISTS rbbp_dispute_state,
  DROP CONSTRAINT IF EXISTS rbbp_dispute_evidence_shape;
DROP FUNCTION IF EXISTS public.rab_replay_dispute_evidence();
DROP FUNCTION IF EXISTS public.rab_dispute_state_ok(text, jsonb);
DROP FUNCTION IF EXISTS public.rab_dispute_evidence_ok(jsonb);
DROP FUNCTION IF EXISTS public.rab_dispute_facts_ok(jsonb, boolean);
-- ALTER TABLE public.rent_buddy_booking_payments DROP COLUMN IF EXISTS disputes;  -- only after an export
COMMIT;
