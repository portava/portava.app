-- Separate follow-up to the 83-file shared-CI batch. D3 keeps release fees
-- and the 23-hour payout worker. Do not discard evidence or change any grants.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.feature_flags, public.rent_buddy_bookings,
  public.rent_buddy_commission_proofs, public.rent_buddy_commission_event_bindings,
  public.rent_buddy_commission_entries IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF (SELECT enabled FROM public.feature_flags WHERE flag='rab_verified_booking_commission') IS DISTINCT FROM false THEN
    RAISE EXCEPTION '4407 requires an explicitly disabled trial';
  END IF;
  IF EXISTS (SELECT FROM public.rent_buddy_bookings WHERE hold_booking_commission IS DISTINCT FROM false)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_proofs)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_event_bindings)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_entries) THEN
    RAISE EXCEPTION '4407 requires manual reconciliation of existing trial activity';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc
    WHERE oid=to_regprocedure('public.record_verified_booking_commission(jsonb)')
      AND prosecdef AND prorettype='void'::regtype AND prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='d60697a880e0d70489827274cc982741d4e0be763fe6d58aa4c73ae0643f2bd3') THEN
    RAISE EXCEPTION '4407 requires the original 4079 trial writer';
  END IF;
END $guard$;

DROP FUNCTION public.record_verified_booking_commission(jsonb) RESTRICT;

DO $post$
BEGIN
  IF to_regprocedure('public.record_verified_booking_commission(jsonb)') IS NOT NULL
     OR (SELECT enabled FROM public.feature_flags WHERE flag='rab_verified_booking_commission') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4407): trial commission writer or active trial';
  END IF;
END $post$;
COMMIT;
