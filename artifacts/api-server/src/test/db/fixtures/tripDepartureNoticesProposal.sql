-- Disposable clone only. Install after tripLeaveProposal. No historical backfill.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $guard$
BEGIN
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NULL THEN
   RAISE EXCEPTION 'Install trip departure before departure notices';
 END IF;
END $guard$;
CREATE TABLE public.trip_departure_notices (
  trip uuid NOT NULL, person uuid NOT NULL, membership timestamptz NOT NULL,
  due timestamptz NOT NULL DEFAULT clock_timestamp(), until_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '23 hours',
  lease uuid,
  PRIMARY KEY(trip,person,membership),
  FOREIGN KEY(trip,person) REFERENCES public.trip_members(trip_id,user_id) ON DELETE CASCADE
);
CREATE INDEX trip_departure_due ON public.trip_departure_notices(due,trip,person,membership);
ALTER TABLE public.trip_departure_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_departure_notices FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.queue_trip_departure_notice() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $queue$
BEGIN
 INSERT INTO public.trip_departure_notices(trip,person,membership)
 VALUES(NEW.trip_id,NEW.user_id,NEW.created_at) ON CONFLICT DO NOTHING;
 RETURN NULL;
END $queue$;
REVOKE ALL ON FUNCTION public.queue_trip_departure_notice() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER queue_trip_departure_notice AFTER UPDATE OF status ON public.trip_members
 FOR EACH ROW WHEN (OLD.status='accepted' AND NEW.status='left' AND NEW.joined_at IS NOT NULL)
 EXECUTE FUNCTION public.queue_trip_departure_notice();

-- A request can take its own row immediately. A replacement process takes any due row.
CREATE FUNCTION public.claim_trip_departure_notice(p_trip uuid,p_person uuid,p_membership timestamptz) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $claim$
DECLARE item public.trip_departure_notices; claim_id uuid; stamp timestamptz:=clock_timestamp();
BEGIN
 IF num_nonnulls(p_trip,p_person,p_membership) NOT IN (0,3) THEN RAISE EXCEPTION 'Incomplete departure'; END IF;
 SELECT * INTO item FROM public.trip_departure_notices
 WHERE due<=stamp AND (p_trip IS NULL OR (trip,person,membership)=(p_trip,p_person,p_membership))
 ORDER BY due,trip,person,membership LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
 IF item.until_at<=stamp OR NOT EXISTS(SELECT FROM public.trip_members m
   WHERE m.trip_id=item.trip AND m.user_id=item.person AND m.status='left'
     AND m.created_at=item.membership AND m.joined_at IS NOT NULL) THEN
   DELETE FROM public.trip_departure_notices WHERE (trip,person,membership)=(item.trip,item.person,item.membership);
   RETURN '{"discarded":true}'::jsonb;
 END IF;
 claim_id:=gen_random_uuid();
 UPDATE public.trip_departure_notices SET lease=claim_id,due=stamp+interval '2 minutes'
 WHERE (trip,person,membership)=(item.trip,item.person,item.membership);
 RETURN jsonb_build_object('trip',item.trip,'person',item.person,'membership',item.membership,'lease',claim_id);
END $claim$;
CREATE FUNCTION public.finish_trip_departure_notice(p_trip uuid,p_person uuid,p_membership timestamptz,p_lease uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $finish$
BEGIN
 DELETE FROM public.trip_departure_notices
 WHERE (trip,person,membership,lease)=(p_trip,p_person,p_membership,p_lease);
 RETURN FOUND;
END $finish$;
REVOKE ALL ON FUNCTION public.claim_trip_departure_notice(uuid,uuid,timestamptz),public.finish_trip_departure_notice(uuid,uuid,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_trip_departure_notice(uuid,uuid,timestamptz),public.finish_trip_departure_notice(uuid,uuid,timestamptz,uuid) TO service_role;
COMMIT;
