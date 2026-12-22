-- Only loaded in a disposable bookingOwnerWorld.
-- Reserve, execute and release all use the original operation id. A terminal
-- no_effect row stays as a receipt so restoring a contract cannot revive it.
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
