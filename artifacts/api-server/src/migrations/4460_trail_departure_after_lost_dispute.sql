-- Owner decision, 27 December 2026: a traveler whose payment is lost in a bank dispute may still go on the trip.
-- Tested by src/test/db/trailDepartureLostDispute.db.test.ts.
--
-- trail_departure_facts (4284, last text 4305) says whether everything on a Trail is paid. For a Buddy stop it took a
-- payment in the state 'succeeded' only, and a lost dispute makes that state 'reversed' (4344). From here a 'reversed'
-- payment counts too when every dispute on it is closed and at least one was lost.
--
-- Everything else about that payment is asked as before: the one payer, the amount, the currency, captured in full, nothing
-- refunded. These still stop a departure: a dispute that is open, reports that contradict each other (`reconcile`), and a
-- payment that is 'reversed' without a dispute on record.
-- The loss stays booked and owed. No row, right or other function changes. Trail fares need no database change: the server
-- decides about them (trailFareAuthority.ts).
--
-- The evidence is read from the column here and not through the functions of 4344, because the 4344 rollback drops those and
-- keeps the column. Safe to run again.
-- Rollback: db/rollback/2026-12-27-4460-trail-departure-after-lost-dispute-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  target regprocedure := to_regprocedure('public.trail_departure_facts(uuid,uuid,uuid,uuid)');
  needle text := $old$ AND b.state='succeeded'
$old$;
  replacement text := $new$
     -- Owner, 27 Dec 2026: a payment lost in a bank dispute stops nobody. Every dispute on it has to be closed.
     AND (b.state='succeeded' OR b.state='reversed' AND (SELECT count(*) FILTER(WHERE d.e#>>'{accepted,state}'='lost')>0
       AND bool_and(coalesce(d.e->'reconcile'='null' AND d.e#>>'{accepted,state}' IN ('won','lost'),false)) FROM jsonb_each(b.disputes) d(ref,e)))
$new$;
  installed text;
  body text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.rent_buddy_booking_payments') AND attname='disputes'
       AND atttypid='jsonb'::regtype AND NOT attisdropped) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4460): rent_buddy_booking_payments.disputes is missing; 4344 creates it';
  END IF;
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=target;
  IF installed='b203dbc0e3f4b68271434375dd421954' THEN RETURN; END IF;
  IF installed IS DISTINCT FROM '375420eac0f468e69641fd76b84aec2b' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4460): trail_departure_facts is not the function of 4305 (found %)',coalesce(installed,'none');
  END IF;
  body := pg_get_functiondef(target);
  IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4460): the payment test is not there exactly once';
  END IF;
  EXECUTE replace(body,needle,replacement);
END $patch$;

DO $post$
DECLARE
  f pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO f FROM pg_proc WHERE oid=to_regprocedure('public.trail_departure_facts(uuid,uuid,uuid,uuid)');
  IF md5(f.prosrc) IS DISTINCT FROM 'b203dbc0e3f4b68271434375dd421954' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4460): trail_departure_facts was not written as expected (found %)',coalesce(md5(f.prosrc),'none');
  END IF;
  IF f.prorettype<>'jsonb'::regtype OR NOT f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4460): trail_departure_facts lost its result, SECURITY DEFINER or its search_path';
  END IF;
  IF NOT has_function_privilege('service_role',f.oid,'EXECUTE') OR f.proacl IS NULL OR EXISTS (
       SELECT FROM aclexplode(f.proacl) g WHERE g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4460): EXECUTE must be held by service_role and nobody else';
  END IF;
END $post$;
COMMIT;
