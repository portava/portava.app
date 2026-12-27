-- The organizer hears that a traveler left, also when the server stops between the departure and the notice (D18-2).
--
-- 4440 ends the place; the server then tells the organizer. Without this file that second step lives in one process: when
-- the process stops, the notice is lost. Here the departure and a request for its notice are saved together. A request or
-- the recovery worker claims it for two minutes, stores the notice and takes the request away.
--
-- The switch is the server setting TRIP_DEPARTURE_NOTICE_WORKER=1, off by default. While it is off the server works as
-- before and reads nothing here; each departure still leaves one row, without a name or a text. A row older than 23 hours
-- is never told: the claim drops it. The row also goes with the membership it names. Departures from before this file are
-- not taken in. Install this file before the setting is turned on.
-- Rollback: db/rollback/2026-12-27-4441-trip-departure-notices-rollback.sql, before that of 4440.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF to_regclass('public.trip_departure_notices') IS NOT NULL THEN
   RAISE EXCEPTION 'The departure notices are already installed';
 END IF;
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NULL THEN
   RAISE EXCEPTION 'Install 4440 before the departure notices';
 END IF;
END $pre$;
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

DO $post$
DECLARE who text; fn text;
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.trip_departure_notices'::regclass) THEN
   RAISE EXCEPTION 'The departure notices have no row security'; END IF;
 FOREACH who IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF has_table_privilege(who,'public.trip_departure_notices','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
     RAISE EXCEPTION '% reaches the departure notices directly',who; END IF;
   FOREACH fn IN ARRAY ARRAY['claim_trip_departure_notice(uuid,uuid,timestamptz)','finish_trip_departure_notice(uuid,uuid,timestamptz,uuid)'] LOOP
     IF has_function_privilege(who,'public.'||fn,'EXECUTE') IS DISTINCT FROM (who='service_role') THEN
       RAISE EXCEPTION 'Unexpected right of % on %',who,fn; END IF;
   END LOOP;
 END LOOP;
 IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass AND tgname='queue_trip_departure_notice' AND tgenabled='O') THEN
   RAISE EXCEPTION 'A departure does not leave a request for its notice'; END IF;
END $post$;
COMMIT;
