-- Drain capacity edits and push workers first. Preserve all queue entries,
-- offers and notices. Reapplying 4364 does not reset claims or recreate offers.
BEGIN;
LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
       WHERE oid = 'public.event_withdraw_excess_offers()'::regprocedure) IS DISTINCT FROM '1d3944dc647238a097ea3c0ae91bafbb10809b2e8b6e320a6de348525bc172f5' THEN
    RAISE EXCEPTION 'Unexpected installed definition for public.event_withdraw_excess_offers()';
  END IF;
END
$guard$;
DO $guard$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
       WHERE oid = 'public.event_claim_offer_withdrawal_pushes(uuid)'::regprocedure) IS DISTINCT FROM 'bc9b47a936c39a138e1d147f483e06123806a6173f2b1ff9e40ea1d239998f5b' THEN
    RAISE EXCEPTION 'Unexpected installed definition for public.event_claim_offer_withdrawal_pushes(uuid)';
  END IF;
END
$guard$;
DROP FUNCTION public.event_claim_offer_withdrawal_pushes(uuid);
CREATE OR REPLACE FUNCTION public.event_withdraw_excess_offers() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  t timestamptz;
BEGIN
  IF NEW.state NOT IN ('open','full','waitlist') THEN RETURN NEW; END IF;
  -- As 4337: each statement below takes a fresh snapshot after the row lock is held.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Capacity change requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  t := clock_timestamp();
  -- A departure or a queue withdrawal may also remove a row. Compute free
  -- seats and select the surplus in one statement, without carrying a count
  -- of offers across READ COMMITTED snapshots. Skip only live offers.
  WITH surplus AS (
    SELECT o.user_id
      FROM public.event_waitlist AS o
     WHERE o.event_id = NEW.id AND o.offer_expires_at > t
     ORDER BY o.position, o.user_id
     OFFSET greatest(NEW.max_attendees - (
       SELECT count(*) FROM public.event_rsvps AS r
        WHERE r.event_id = NEW.id AND r.status = 'going'
     ), 0)
  )
  UPDATE public.event_waitlist AS w SET offer_expires_at = NULL
    FROM surplus AS s
   WHERE w.event_id = NEW.id AND w.user_id = s.user_id AND w.offer_expires_at > t;
  RETURN NEW;
END
$fn$;
DELETE FROM public.schema_migration_ledger WHERE filename='4364_event_offer_withdrawal_notices.sql';
COMMIT;
