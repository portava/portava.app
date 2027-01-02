-- Local integration proposal only. Include inside the same transaction as
-- the Payments change in either direction, before either owner changes.
-- Stop and drain dispatchers first. The old schema has no way to distinguish
-- a hold from an already claimed capture, even if the payer withdrew.
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $check$
BEGIN
 IF EXISTS (
  SELECT FROM public.trail_fare_instructions i WHERE i.claimed_at IS NOT NULL
   AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
     WHERE o.instruction=i.id AND (o.captured>0 OR o.state='canceled'))
 ) THEN
  RAISE EXCEPTION 'Unresolved Trail fare claims must be reconciled before changing withdrawal protection';
 END IF;
END $check$;
