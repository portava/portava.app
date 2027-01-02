-- A Buddy reservation that its coordinator can no longer complete is released (owner decisions 2 and 3 of 2026-12-22).
--
-- A coordinator reserves an appointment for a traveler before it confirms it. When that reservation cannot be completed
-- any more, it kept the traveler from confirming for themselves until the coordinator gave it up. Now it ends:
--   * at once when the booking is cancelled or declined;
--   * at once when the coordinator's permission for that traveler, city or service is switched off, changed or removed.
--     It stays ended when the permission comes back, so a coordinator that is switched on again needs a fresh review;
--   * ten minutes after the traveler's attestation or the offer ran out, whichever was first, as soon as the traveler
--     confirms. The time is read under the booking's own lock and waits for no scheduler.
-- An ended reservation stays as a receipt (no_effect) and is never used again. The reservations of a paired Trail stop
-- (trail_mixed_recoveries) are left to their own owner. No confirmation, receipt or payment is touched.
--
-- Switches: none of its own. Only a coordinator with an enabled row in rab_source_contracts makes such reservations.
-- Installing it ends the reservations whose coordinator has no permission now, because switching that permission on
-- again must not revive them. A permission that was off and on again before this file cannot be seen.
-- It can be installed at any time. When a lock is not free within three seconds nothing has changed: run it again.
-- A second install is refused and changes nothing.
-- Rollback: db/rollback/2026-12-27-4433-rab-coordinator-hold-release-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regprocedure('public.rab_expire_standalone_hold()') IS NOT NULL THEN
    RAISE EXCEPTION '4433 is installed here';
  END IF;
  IF to_regclass('public.trail_mixed_recoveries') IS NULL OR to_regclass('public.rab_source_contracts') IS NULL
     OR to_regprocedure('public.rab_rescue_now()') IS NULL THEN
    RAISE EXCEPTION '4433 needs the Buddy coordinator (4232) and paired recovery (4283) first';
  END IF;
END
$pre$;

CREATE FUNCTION public.rab_retire_coordinator_holds() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $retire$
BEGIN
 IF OLD.kind<>'coordinator' OR NOT OLD.enabled THEN RETURN NULL; END IF;
 UPDATE public.rab_owner_operations o SET state='no_effect'
 FROM public.rent_buddy_bookings b
 WHERE o.booking_id=b.id AND o.state='held' AND o.issuer=OLD.principal
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE rab=o.id)
 AND o.payer=OLD.subject AND b.city=OLD.market AND b.category=ANY(OLD.services)
 AND (TG_OP='DELETE' OR NOT NEW.enabled OR NEW.kind IS DISTINCT FROM OLD.kind
   OR NEW.subject IS DISTINCT FROM OLD.subject OR NEW.market IS DISTINCT FROM OLD.market
   OR NEW.principal IS DISTINCT FROM OLD.principal OR NOT (b.category=ANY(NEW.services)));
 RETURN NULL;
END $retire$;
REVOKE ALL ON FUNCTION public.rab_retire_coordinator_holds() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_retire_coordinator_holds AFTER DELETE OR UPDATE ON public.rab_source_contracts
 FOR EACH ROW EXECUTE FUNCTION public.rab_retire_coordinator_holds();

CREATE FUNCTION public.rab_retire_cancelled_holds() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $cancel$
BEGIN
 UPDATE public.rab_owner_operations SET state='no_effect' WHERE booking_id=NEW.id AND state='held'
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE rab=rab_owner_operations.id);
 RETURN NULL;
END $cancel$;
REVOKE ALL ON FUNCTION public.rab_retire_cancelled_holds() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_retire_cancelled_holds AFTER UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (NEW.status::text IN ('declined','cancelled','canceled') AND NEW.status IS DISTINCT FROM OLD.status)
 EXECUTE FUNCTION public.rab_retire_cancelled_holds();

-- A deadline is absolute. Checking it under the existing booking lock makes
-- release independent of scheduler uptime.
-- Run before rab_owner_guard, preserving its original caller privileges.
CREATE FUNCTION public.rab_expire_standalone_hold() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $guard$
BEGIN
 UPDATE public.rab_owner_operations SET state='no_effect'
 WHERE booking_id=NEW.id AND state='held'
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE rab=rab_owner_operations.id)
 AND least(valid_until,OLD.expires_at)+interval '10 minutes'<=public.rab_rescue_now();
 RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION public.rab_expire_standalone_hold() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_expire_standalone_hold BEFORE UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (OLD.status='requested' AND NEW.status IN ('confirmed','scheduled'))
 EXECUTE FUNCTION public.rab_expire_standalone_hold();

-- No permission now means that the reservation cannot be completed.
UPDATE public.rab_owner_operations o SET state='no_effect'
FROM public.rent_buddy_bookings b
WHERE o.booking_id=b.id AND o.state='held'
  AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.rab=o.id)
  AND NOT EXISTS (SELECT FROM public.rab_source_contracts c WHERE c.kind='coordinator' AND c.enabled
    AND c.principal=o.issuer AND c.subject=o.payer AND c.market=b.city AND b.category=ANY(c.services));

DO $post$
DECLARE f text; t text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.rab_retire_coordinator_holds()','public.rab_retire_cancelled_holds()','public.rab_expire_standalone_hold()'] LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(f) AND prosecdef AND proconfig=ARRAY['search_path=pg_catalog, public'])
     OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_function_privilege(r,to_regprocedure(f),'EXECUTE')) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4433): % is missing or can be called directly',f;
    END IF;
  END LOOP;
  FOR f,t IN VALUES ('rab_retire_coordinator_holds','public.rab_source_contracts'),
      ('rab_retire_cancelled_holds','public.rent_buddy_bookings'),('rab_expire_standalone_hold','public.rent_buddy_bookings') LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname=f AND tgrelid=t::regclass AND NOT tgisinternal AND tgenabled='O'
        AND tgfoid=to_regprocedure('public.'||f||'()')) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4433): the trigger % is missing or off',f;
    END IF;
  END LOOP;
END
$post$;
COMMIT;
