-- Stop admission, attendance and waitlist writers before setting
-- SET rumazi.event_writers_paused = 'on' in this session. Keep them stopped
-- until the replacement guards are installed. 3906 alone does not protect
-- direct RSVPs from concurrent offers. Never discard admission history.
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $guard$
BEGIN
  IF current_setting('rumazi.event_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Pause event writers before rolling back 4337';
  END IF;
END
$guard$;
LOCK TABLE public.events, public.event_rsvps, public.event_waitlist,
  public.event_attendee_states IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.schema_migration_ledger
             WHERE filename ~ '^(435[6-9]|4364)_event_')
     OR to_regprocedure('public.event_guard_standing()') IS NOT NULL
     OR to_regprocedure('public.event_guard_manager_decision()') IS NOT NULL
     OR to_regprocedure('public.event_withdraw_excess_offers()') IS NOT NULL
     OR to_regprocedure('public.event_claim_offer_withdrawal_pushes(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back 4364 and 4359 through 4356 before 4337';
  END IF;
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.event_guard_seat()', '51d540f775a1f8c7b5e7d395213c3d433f12d2899e535dde55be72fb4c4810df'),
      ('public.event_guard_attendance()', '36cf9358eac3f30cab645376b31168d2ebf238e031d3529c394142d8fed106f1')
    ) expected(signature, digest)
    LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE encode(sha256(convert_to(p.prosrc,'UTF8')), 'hex') IS DISTINCT FROM expected.digest
  ) THEN
    RAISE EXCEPTION 'Unexpected event admission function definition for 4337';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename='4337_event_admission.sql'
      AND checksum='ec8730fab1676ccad4f37eca29ee6574bb31e803a03fb0d7c776157d98431ea0';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed receipt for 4337'; END IF;
END
$guard$;
DROP TRIGGER event_admission_lock ON public.event_rsvps;
DROP TRIGGER event_admission_seat ON public.event_rsvps;
DROP TRIGGER event_admission_offer ON public.event_waitlist;
DROP TRIGGER event_admission_attendance ON public.event_attendee_states;
DROP FUNCTION public.event_guard_seat(), public.event_guard_attendance();
COMMIT;
