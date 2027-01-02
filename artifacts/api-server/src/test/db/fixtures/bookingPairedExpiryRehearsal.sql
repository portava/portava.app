-- Transaction-only rehearsal for paired jobs. Never infer an original enqueue
-- time from due, which is rewritten for every lease.
ALTER TABLE public.trail_mixed_recoveries ADD COLUMN enqueued_at timestamptz,
 ADD COLUMN roam_approval_reset boolean NOT NULL DEFAULT false,
 ADD COLUMN stopped_for text CHECK (stopped_for IN ('expired','revoked','reconciliation'));
ALTER TABLE public.trail_mixed_recoveries ALTER COLUMN enqueued_at SET DEFAULT clock_timestamp();

-- The job can outlive an approval when a lease is idle. Read the native
-- deadlines again at each write, including after the worker obtained a lease.
CREATE FUNCTION public.trail_pair_deadline(x public.trail_mixed_recoveries) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $deadline$
 SELECT least(x.enqueued_at+interval '15 minutes',a.valid_until,b.rab_starts_at,
              c.expires_at,d.approved_until,o.request_until)
 FROM public.rab_owner_operations a
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
 JOIN public.roam_core_jobs j ON j.operation=x.roam AND j.principal=x.principal
 -- The Trail stop belongs to the reviewed itinerary. Roam points to a
 -- trip plan item with its own ID. Follow the same link as trail_mixed_native.
 JOIN public.roam_trip_links l ON l.id=j.link AND l.booker=x.organizer
 JOIN public.trip_plan_items i ON i.id=l.stop_id AND i.trip_id=x.trip
 JOIN public.roam_occurrences o ON o.id=l.outing_id
 JOIN public.roam_trip_coordinators c ON c.trip=x.trip AND c.principal=x.principal
 JOIN public.roam_delegations d ON d.link=j.link AND d.principal=j.principal AND d.review=j.review
 WHERE a.id=x.rab AND x.enqueued_at IS NOT NULL
$deadline$;
REVOKE ALL ON FUNCTION public.trail_pair_deadline(public.trail_mixed_recoveries) FROM PUBLIC,anon,authenticated,service_role;

-- The 15 minutes limit work that was not sent. Once the Buddy is confirmed and the outing recorded the request, the
-- pair waits for the host until the deadline the outing gave its party, whatever the age of the job (4348; 4434 does
-- the same for a standalone request). This only keeps the pair readable: it permits no write and approves nobody.
CREATE FUNCTION public.trail_pair_sent(x public.trail_mixed_recoveries) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $sent$
 SELECT coalesce((SELECT f->'assigned'='true' AND (f->'admitted'='true' OR (
     f->>'roamState'='submitted' AND public.roam_request_recorded(l.id,f->'roamReceipt')
     AND EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=l.outing_id AND p.request_id=l.id
       AND p.state IN ('pending','waitlisted','held','approved','reconfirm') AND p.deadline>clock_timestamp())))
   FROM public.trail_mixed_native(x) f, public.roam_core_jobs j JOIN public.roam_trip_links l ON l.id=j.link
   WHERE j.operation=x.roam),false)
$sent$;
REVOKE ALL ON FUNCTION public.trail_pair_sent(public.trail_mixed_recoveries) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.trail_stop_pair(target uuid,revoked boolean DEFAULT false,reset_approval boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $stop$
DECLARE x public.trail_mixed_recoveries; a public.rab_owner_operations; b public.rent_buddy_bookings;
 j public.roam_core_jobs; l public.roam_trip_links; facts jsonb; untouched boolean; expired boolean;
BEGIN
 SELECT * INTO STRICT x FROM public.trail_mixed_recoveries WHERE id=target FOR UPDATE;
 IF x.status='completed' OR x.stopped_for IS NOT NULL THEN RETURN true; END IF;
 SELECT * INTO a FROM public.rab_owner_operations WHERE id=x.rab FOR UPDATE;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=a.booking_id FOR UPDATE;
 SELECT * INTO j FROM public.roam_core_jobs WHERE operation=x.roam FOR UPDATE;
 SELECT * INTO l FROM public.roam_trip_links WHERE id=j.link FOR UPDATE;
 facts:=public.trail_mixed_native(x);
 -- A crash after both commits needs only the existing completion read, also
 -- for a job of unknown age at cutover: nothing of it is left to execute.
 IF facts->'assigned'='true' AND facts->'admitted'='true' THEN
   RETURN false;
 END IF;
 expired:=coalesce(public.trail_pair_deadline(x)<=clock_timestamp(),true);
 -- A lost response after the outing accepted the request can precede the
 -- host's approval. Both owners already committed. Only the recorded request
 -- on this link permits recovery while waiting for the host. The ordinary
 -- claim still checks the trip, review and generation before reconciling.
 IF (NOT expired OR public.trail_pair_sent(x)) AND NOT revoked AND facts->'assigned'='true'
    AND facts->>'roamState'='submitted'
    AND public.roam_request_recorded(l.id,facts->'roamReceipt')
    AND facts->'roamReceipt' @> jsonb_build_object('requestId',l.id,'party',cardinality(l.people))
    AND ((j.state='queued' AND j.receipt IS NULL)
         OR (j.state='submitted' AND j.receipt=facts->'roamReceipt')) THEN
   RETURN false;
 END IF;
 -- Receipt, dispatch or money evidence on either side prevents automatic
 -- release, even if another process has since changed the booking status.
 untouched:=x.status<>'partial' AND x.roam_dispatch_claim IS NULL AND x.roam_dispatch_digest IS NULL
   AND a.state='held' AND a.receipt IS NULL AND a.issuer=x.principal AND a.payer=x.organizer
   AND b.trip_id=x.trip AND b.traveler_id=x.organizer AND b.status='requested'
   AND b.payment_status::text='not_required' AND j.state='queued' AND j.receipt IS NULL
   AND j.principal=x.principal AND j.lease IS NULL
   AND NOT EXISTS(SELECT FROM public.roam_coord_operations WHERE operation=x.roam)
   AND l.id IS NOT NULL AND l.receipt IS NULL AND l.booker=x.organizer
   AND EXISTS(SELECT FROM public.trip_plan_items i WHERE i.id=l.stop_id AND i.trip_id=x.trip)
   AND facts IS NOT NULL AND a.quote=b.rab_quote_version AND a.generation=b.rab_generation
   AND a.buddy=b.buddy_id AND a.amount_minor=b.reviewed_total_minor
   AND NOT EXISTS(SELECT FROM public.roam_parties WHERE request_id=l.id)
   AND NOT EXISTS(SELECT FROM public.rab_owner_operations WHERE booking_id=b.id AND id<>a.id AND state IN ('executing','confirmed'))
   AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id)
   AND NOT EXISTS(SELECT FROM public.trail_fare_instructions WHERE trip_id=x.trip AND request_id=x.request AND version_id=x.version)
   AND NOT EXISTS(SELECT FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version AND generation=x.generation AND closed_at IS NULL);
 IF NOT expired AND NOT revoked AND untouched IS TRUE THEN RETURN false; END IF;
 IF (expired OR revoked) AND untouched IS TRUE THEN
   UPDATE public.rab_owner_operations SET state='no_effect' WHERE id=x.rab;
   UPDATE public.roam_core_jobs SET state='needs_review',lease=NULL WHERE operation=x.roam;
   -- Retire the delegated authority. Expiry leaves each member's own consent
   -- intact; a changed Roam coordinator ends it in trail_pair_revoke.
   DELETE FROM public.roam_delegations WHERE link=j.link AND principal=j.principal AND review=j.review;
 END IF;
 UPDATE public.trail_mixed_recoveries SET status='review_required',lease=NULL,due='infinity',
   roam_approval_reset=revoked AND reset_approval AND untouched IS TRUE,
   stopped_for=CASE WHEN revoked AND untouched IS TRUE THEN 'revoked' WHEN expired AND untouched IS TRUE THEN 'expired' ELSE 'reconciliation' END WHERE id=x.id;
 RETURN true;
END $stop$;
REVOKE ALL ON FUNCTION public.trail_stop_pair(uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Keep terminal evidence even when the ordinary claim function runs again.
CREATE FUNCTION public.trail_pair_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $clock$
BEGIN
 IF NEW.enqueued_at IS DISTINCT FROM OLD.enqueued_at THEN RAISE EXCEPTION 'immutable_pair_enqueue_time'; END IF;
 IF OLD.stopped_for IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'pair_requires_review'; END IF;
 -- With nothing left to send, a lease ending in the past would only put this pair before every other one.
 IF NEW.lease IS NOT NULL AND NEW.status<>'completed' AND NOT public.trail_pair_sent(NEW) THEN
   NEW.due:=least(NEW.due,NEW.enqueued_at+interval '15 minutes');
 END IF;
 RETURN NEW;
END $clock$;
REVOKE ALL ON FUNCTION public.trail_pair_clock() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trail_pair_clock BEFORE UPDATE ON public.trail_mixed_recoveries
 FOR EACH ROW EXECUTE FUNCTION public.trail_pair_clock();

DO $install$
DECLARE target uuid;
BEGIN
 FOR target IN SELECT id FROM public.trail_mixed_recoveries WHERE status<>'completed' ORDER BY id LOOP
   PERFORM public.trail_stop_pair(target);
 END LOOP;
END $install$;

CREATE OR REPLACE FUNCTION public.trail_mixed_claim(worker uuid,claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $claim$
DECLARE x public.trail_mixed_recoveries; n jsonb; prior jsonb; plan jsonb;
BEGIN
 SELECT * INTO x FROM public.trail_mixed_recoveries WHERE principal=worker AND status<>'completed' AND due<=clock_timestamp()
 ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{}'; END IF;
 IF public.trail_stop_pair(x.id) THEN RETURN '{"waiting":true}'; END IF;
 UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()+interval '30 seconds',lease=claim WHERE id=x.id;
 IF x.previous IS NOT NULL THEN
  SELECT public.trail_mixed_native(s) INTO prior FROM public.trail_mixed_recoveries s WHERE s.id=x.previous;
  IF NOT coalesce((prior->>'rabReleased')::boolean AND (prior->>'roamReleased')::boolean,false) THEN
   UPDATE public.trail_mixed_recoveries SET status='awaiting_original_release' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
  IF public.trail_retire_unsubmitted(x,prior) THEN RETURN '{"waiting":true}'; END IF;
  IF x.original_release_observed_at IS NULL THEN
   UPDATE public.trail_mixed_recoveries SET original_release_observed_at=clock_timestamp() WHERE id=x.id RETURNING * INTO x;
  END IF;
  IF NOT public.trail_replacement_approved(x) THEN
   UPDATE public.trail_mixed_recoveries SET status='awaiting_reapproval' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
 END IF;
 n:=public.trail_mixed_native(x);
 plan:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 IF plan IS NULL OR plan->'generation' IS DISTINCT FROM to_jsonb(x.generation) OR NOT public.trail_mixed_matches(x,plan,n) THEN
 UPDATE public.trail_mixed_recoveries SET status='review_required' WHERE id=x.id;RETURN '{"waiting":true}';END IF;
 IF n->'assigned'='true' AND n->'admitted'='true' THEN
 UPDATE public.roam_core_jobs SET state='submitted',receipt=n->'roamReceipt',lease=NULL WHERE operation=x.roam AND state='queued';
 UPDATE public.trail_mixed_recoveries SET status='completed' WHERE id=x.id;RETURN '{"completed":true}';END IF;
 UPDATE public.trail_mixed_recoveries SET status=CASE WHEN n->'assigned'='true' OR n->'admitted'='true' THEN 'partial' ELSE 'pending' END WHERE id=x.id;
 RETURN jsonb_build_object('id',x.id,'trip',x.trip,'version',x.version,'rab',x.rab,'roam',x.roam,'native',n,'plan',plan);
END;
$claim$;

-- The standalone triggers skip paired operations. A revocation of either
-- authority must decide both sides while their original evidence is available.
CREATE FUNCTION public.trail_pair_revoke() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $revoke$
DECLARE target uuid; decision_time timestamptz:=clock_timestamp(); renew boolean;
BEGIN
 IF TG_TABLE_NAME='roam_trip_coordinators' THEN
   IF TG_OP='UPDATE' AND NEW.principal=OLD.principal AND NEW.trip=OLD.trip
      AND OLD.expires_at>decision_time AND NEW.expires_at>=OLD.expires_at THEN RETURN NULL; END IF;
   renew:=TG_OP='UPDATE' AND NEW.principal=OLD.principal AND NEW.trip=OLD.trip
     AND OLD.expires_at<=decision_time;
   -- A sent request did not end with the permission, so a renewal has nothing of it to stop. A submission holds the
   -- permission's row, so none can commit between this read and the stop.
   FOR target IN SELECT m.id FROM public.trail_mixed_recoveries m WHERE m.trip=OLD.trip AND m.principal=OLD.principal
     AND m.status<>'completed' AND m.stopped_for IS NULL AND NOT (renew AND public.trail_pair_sent(m)) ORDER BY m.id LOOP
     PERFORM public.trail_stop_pair(target,true,NOT renew);
   END LOOP;
   -- The members approved the earlier coordinator. A renewal after the permission
   -- ran out keeps their approval; a sent request belongs to the admission owner.
   -- Links of pairs that stopped earlier are included. The pair is locked first.
   IF renew THEN RETURN NULL; END IF;
   FOR target IN SELECT DISTINCT l.id FROM public.trail_mixed_recoveries x
     JOIN public.roam_core_jobs j ON j.operation=x.roam JOIN public.roam_trip_links l ON l.id=j.link
     WHERE x.trip=OLD.trip AND l.receipt IS NULL AND l.retired_by_request IS NULL ORDER BY l.id LOOP
     UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid()
     WHERE id=target AND receipt IS NULL;
   END LOOP;
 ELSE
   IF OLD.kind<>'coordinator' OR NOT OLD.enabled THEN RETURN NULL; END IF;
   FOR target IN SELECT x.id FROM public.trail_mixed_recoveries x JOIN public.rab_owner_operations a ON a.id=x.rab
     JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
     WHERE a.issuer=OLD.principal AND a.payer=OLD.subject AND b.city=OLD.market AND b.category=ANY(OLD.services)
     AND x.status<>'completed' AND x.stopped_for IS NULL
     AND (TG_OP='DELETE' OR NOT NEW.enabled OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.subject IS DISTINCT FROM OLD.subject OR NEW.market IS DISTINCT FROM OLD.market
       OR NEW.principal IS DISTINCT FROM OLD.principal OR NOT (b.category=ANY(NEW.services)))
     ORDER BY x.id LOOP
     PERFORM public.trail_stop_pair(target,true);
   END LOOP;
 END IF;
 RETURN NULL;
END $revoke$;
REVOKE ALL ON FUNCTION public.trail_pair_revoke() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trail_pair_revoke_roam AFTER DELETE OR UPDATE ON public.roam_trip_coordinators
 FOR EACH ROW EXECUTE FUNCTION public.trail_pair_revoke();
CREATE TRIGGER trail_pair_revoke_buddy AFTER DELETE OR UPDATE ON public.rab_source_contracts
 FOR EACH ROW EXECUTE FUNCTION public.trail_pair_revoke();

-- Recheck at both native writes. An earlier permit cannot extend the lease
-- while a booking waits on a calendar or provider. Fail rather than wait
-- behind a concurrent revocation that already holds the pair lock.
CREATE FUNCTION public.trail_pair_effect_clock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $effect$
DECLARE x public.trail_mixed_recoveries;
BEGIN
 IF TG_TABLE_NAME='rab_owner_operations' THEN
   SELECT * INTO x FROM public.trail_mixed_recoveries WHERE rab=NEW.id FOR UPDATE NOWAIT;
 ELSE
   SELECT * INTO x FROM public.trail_mixed_recoveries WHERE roam=NEW.operation FOR UPDATE NOWAIT;
 END IF;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF x.enqueued_at IS NULL OR x.stopped_for IS NOT NULL OR x.lease IS NULL
    OR x.status<>'pending' OR x.due<=clock_timestamp()
    OR coalesce(public.trail_pair_deadline(x)<=clock_timestamp(),true) THEN
   RAISE EXCEPTION 'paired_recovery_requires_review';
 END IF;
 RETURN NEW;
END $effect$;
REVOKE ALL ON FUNCTION public.trail_pair_effect_clock() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trail_pair_buddy_effect BEFORE UPDATE OF state ON public.rab_owner_operations
 FOR EACH ROW WHEN (NEW.state IN ('executing','confirmed') AND NEW.state IS DISTINCT FROM OLD.state)
 EXECUTE FUNCTION public.trail_pair_effect_clock();
CREATE TRIGGER trail_pair_roam_effect BEFORE INSERT OR UPDATE OF state ON public.roam_coord_operations
 FOR EACH ROW WHEN (NEW.state IN ('reserved','submitted'))
 EXECUTE FUNCTION public.trail_pair_effect_clock();
