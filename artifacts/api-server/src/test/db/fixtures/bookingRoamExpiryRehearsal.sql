-- Disposable standalone coordinator rehearsal. Paired jobs have a different owner.
ALTER TABLE public.roam_core_jobs ADD COLUMN enqueued_at timestamptz,
 ADD COLUMN unsent_reason text CHECK (unsent_reason IN ('expired','revoked'));
ALTER TABLE public.roam_core_jobs ALTER COLUMN enqueued_at SET DEFAULT clock_timestamp();

CREATE FUNCTION public.roam_end_unsubmitted(target uuid,stop_reason text DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $end$
DECLARE j public.roam_core_jobs; l public.roam_trip_links; answer jsonb;
BEGIN
 SELECT * INTO j FROM public.roam_core_jobs WHERE operation=target;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO STRICT l FROM public.roam_trip_links WHERE id=j.link FOR UPDATE;
 SELECT * INTO STRICT j FROM public.roam_core_jobs WHERE operation=target FOR UPDATE;
 IF j.state<>'queued' OR EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE roam=target)
    OR EXISTS(SELECT FROM public.roam_coord_operations WHERE principal=j.principal AND operation=target AND state='submitted')
 THEN RETURN false; END IF;
 IF l.receipt IS NULL AND EXISTS (SELECT FROM public.roam_delegations WHERE link=l.id AND principal=j.principal AND review=j.review) THEN
   answer:=public.roam_coordinate(l.booker,l.id,'undelegate','{}');
   IF answer IS DISTINCT FROM '{"delegated":false}'::jsonb THEN RAISE EXCEPTION 'grant_withdrawal_failed'; END IF;
 END IF;
 UPDATE public.roam_core_jobs SET state='needs_review',lease=NULL,
   unsent_reason=CASE WHEN l.receipt IS NULL AND j.receipt IS NULL THEN stop_reason END
 WHERE operation=target;
 RETURN true;
END $end$;
REVOKE ALL ON FUNCTION public.roam_end_unsubmitted(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

-- A missing original enqueue time cannot be inferred from a renewable lease.
DO $cutover$
DECLARE j record;
BEGIN
 FOR j IN SELECT operation FROM public.roam_core_jobs WHERE state='queued' AND enqueued_at IS NULL ORDER BY link,operation LOOP
   PERFORM public.roam_end_unsubmitted(j.operation);
 END LOOP;
END $cutover$;

CREATE OR REPLACE FUNCTION public.roam_core_claim(worker_principal uuid, claim uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $claim$
DECLARE j public.roam_core_jobs;
BEGIN
 SELECT c.* INTO j FROM public.roam_core_jobs c JOIN public.roam_trip_links l ON l.id=c.link
 WHERE NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
 AND c.principal=worker_principal AND c.state='queued' AND c.due<=clock_timestamp()
 ORDER BY c.due,c.operation LIMIT 1 FOR UPDATE OF l,c SKIP LOCKED;
 IF NOT FOUND OR EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation) THEN RETURN '{}'; END IF;
 IF j.enqueued_at IS NULL OR j.enqueued_at+interval '15 minutes'<=clock_timestamp() THEN
   IF public.roam_end_unsubmitted(j.operation,CASE WHEN j.enqueued_at IS NOT NULL THEN 'expired' END) THEN RETURN '{}'; END IF;
 END IF;
 UPDATE public.roam_core_jobs SET lease=claim,due=clock_timestamp()+interval '30 seconds' WHERE operation=j.operation;
 RETURN jsonb_build_object('operation',j.operation,'review',j.review,'link',j.link);
END $claim$;

-- Members approved the coordinator they had. Replacing that person, or taking
-- the permission away before it ran out, ends every unsent approval of the trip,
-- also one the booker had not handed over. A plain renewal keeps them.
CREATE FUNCTION public.roam_end_removed_permission() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $revoke$
DECLARE j record; decision_time timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP='UPDATE' AND OLD.trip=NEW.trip AND OLD.principal=NEW.principal
    AND OLD.expires_at>decision_time AND NEW.expires_at>=OLD.expires_at THEN RETURN NEW; END IF;
 FOR j IN SELECT c.operation FROM public.roam_core_jobs c
   JOIN public.roam_trip_links l ON l.id=c.link JOIN public.trip_plan_items s ON s.id=l.stop_id
   WHERE c.state='queued' AND c.principal=OLD.principal AND s.trip_id=OLD.trip
   AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
   ORDER BY c.link,c.operation LOOP
   -- Renewal after lapse can leave approvals intact. Do not tell the sender to collect them again.
   PERFORM public.roam_end_unsubmitted(j.operation,
     CASE WHEN TG_OP='UPDATE' AND OLD.trip=NEW.trip AND OLD.principal=NEW.principal
       AND OLD.expires_at<=decision_time THEN NULL ELSE 'revoked' END);
 END LOOP;
 IF TG_OP='UPDATE' AND OLD.trip=NEW.trip AND OLD.principal=NEW.principal
    AND OLD.expires_at<=decision_time THEN RETURN NULL; END IF;
 -- The paired trigger does the same for its links after it has stopped the pair.
 FOR j IN SELECT l.id FROM public.roam_trip_links l JOIN public.trip_plan_items s ON s.id=l.stop_id
   WHERE s.trip_id=OLD.trip AND l.receipt IS NULL AND l.retired_by_request IS NULL
   AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m JOIN public.roam_core_jobs c ON c.operation=m.roam WHERE c.link=l.id)
   ORDER BY l.id FOR UPDATE OF l LOOP
   UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid() WHERE id=j.id;
   PERFORM public.roam_fence_delegation(j.id);
 END LOOP;
 RETURN NULL;
END $revoke$;
REVOKE ALL ON FUNCTION public.roam_end_removed_permission() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_end_removed_permission AFTER DELETE OR UPDATE ON public.roam_trip_coordinators
 FOR EACH ROW EXECUTE FUNCTION public.roam_end_removed_permission();

-- Check again before accepting the native receipt. Raising aborts the whole
-- request transaction, including an admission written after claim time.
CREATE FUNCTION public.roam_refuse_late_submission() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $late$
BEGIN
 IF TG_OP='UPDATE' AND OLD.state='submitted' THEN RETURN NEW; END IF;
 IF EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.operation=NEW.operation AND j.principal=NEW.principal
    AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation)
    AND (j.state='needs_review' OR j.enqueued_at IS NULL OR j.enqueued_at+interval '15 minutes'<=clock_timestamp()))
 THEN RAISE SQLSTATE 'R4334'; END IF;
 RETURN NEW;
END $late$;
REVOKE ALL ON FUNCTION public.roam_refuse_late_submission() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_refuse_late_submission BEFORE INSERT OR UPDATE ON public.roam_coord_operations
 FOR EACH ROW WHEN (NEW.state='submitted') EXECUTE FUNCTION public.roam_refuse_late_submission();

-- A worker already holding a claim can finish with a fence after the owner
-- refused a late submission. Retire only the exact stale delegation.
CREATE FUNCTION public.roam_close_expired_review() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $close$
DECLARE l public.roam_trip_links;
BEGIN
 IF NEW.enqueued_at+interval '15 minutes'>clock_timestamp() OR
    EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE roam=NEW.operation)
 THEN RETURN NULL; END IF;
 SELECT * INTO STRICT l FROM public.roam_trip_links WHERE id=NEW.link FOR UPDATE;
 IF l.receipt IS NULL AND EXISTS(SELECT FROM public.roam_delegations
   WHERE link=l.id AND review=NEW.review AND principal=NEW.principal)
 THEN PERFORM public.roam_coordinate(l.booker,l.id,'undelegate','{}'); END IF;
 RETURN NULL;
END $close$;
REVOKE ALL ON FUNCTION public.roam_close_expired_review() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_close_expired_review AFTER UPDATE OF state ON public.roam_core_jobs
 FOR EACH ROW WHEN (OLD.state='queued' AND NEW.state IN ('needs_review','fenced'))
 EXECUTE FUNCTION public.roam_close_expired_review();

-- Invalidate stale consent commands even after everyone approves again.
CREATE OR REPLACE FUNCTION public.roam_review_changed_hosts() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $hosts$
DECLARE l record; j record; t timestamptz:=clock_timestamp();
BEGIN
 IF OLD.cohosts @> NEW.cohosts AND NEW.cohosts @> OLD.cohosts THEN RETURN NEW; END IF;
 NEW.checkpoint:=greatest(NEW.checkpoint,OLD.checkpoint+1);
 -- The caller holds this outing's row, as roam_admission_command and roam_host_invites both take it
 -- FOR UPDATE first. Parties are locked after it, in the order the admission owner uses.
 UPDATE public.roam_parties SET state='reconfirm',
   deadline=least(t+make_interval(secs=>NEW.reconfirm_seconds),NEW.meet_until,NEW.ends_at)
 WHERE outing_id=OLD.id AND state='approved';
 FOR l IN SELECT id FROM public.roam_trip_links WHERE outing_id=OLD.id AND receipt IS NULL
          ORDER BY id FOR UPDATE NOWAIT LOOP
   FOR j IN SELECT operation FROM public.roam_core_jobs WHERE link=l.id AND state='queued'
            ORDER BY operation FOR UPDATE NOWAIT LOOP
     IF EXISTS (SELECT FROM public.trail_mixed_recoveries WHERE roam=j.operation) THEN
       PERFORM public.trail_stop_pair((SELECT id FROM public.trail_mixed_recoveries WHERE roam=j.operation),true,true);
     ELSE
       PERFORM public.roam_end_unsubmitted(j.operation,'revoked');
     END IF;
   END LOOP;
   PERFORM public.roam_fence_delegation(l.id);
   UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid() WHERE id=l.id;
 END LOOP;
 UPDATE public.roam_cohost_invites SET state='closed'
 WHERE outing=OLD.id AND checkpoint=OLD.checkpoint AND state='pending' AND NOT recipient=ANY(NEW.cohosts);
 RETURN NEW;
END $hosts$;
REVOKE ALL ON FUNCTION public.roam_review_changed_hosts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_review_changed_hosts BEFORE UPDATE OF cohosts ON public.roam_occurrences
 FOR EACH ROW EXECUTE FUNCTION public.roam_review_changed_hosts();
