-- A handover to the Roam coordinator runs out 15 minutes after it was first queued, and ends for good when the
-- coordinator or the hosts change (owner decisions 3 and 4 of 2026-12-22 and their follow-up).
--
-- What changes, for reviews whose request was not sent:
--   * A queued job runs out 15 minutes after it was first queued. Retries and leases do not move that time. The job is
--     closed (needs_review) and the booker's handover ends. The members' approvals stay: the booker hands over again.
--     That gives a new handover, also when no worker has closed the old one yet.
--   * A coordinator who is replaced, or whose permission is removed or shortened, ends the handover and every member's
--     approval, also when the permission comes back unchanged. Renewing the same person ends neither.
--   * A co-host who is added or removed ends the approvals and the handover. A party that is admitted already keeps its
--     places and confirms again, within the time the outing gives for that. A co-host who sends the same acceptance again
--     is told that it was accepted.
-- A request that was sent is never closed by its age: the worker finishes it on its receipt.
--
-- Paired Trail stops (trail_mixed_recoveries) are not covered by the 15 minutes or by the coordinator rule. Their own
-- rule is not ready for a number. A change of co-hosts does end the approvals and the handover of an unsent paired stop.
--
-- Switches: none of its own. Roam is off until shared_moments_enabled is on.
-- Queued jobs from before this file have no time of their own and none is invented: they are closed here, and the booker
-- hands over again. In the rollout window 4430 has closed them and told their people, so run this after 4428 to 4432.
-- Pause Roam, stop the Roam workers and wait 30 seconds for their last lease. It refuses unless Roam is paused, and while
-- a worker holds a job. Only a database that has neither the switch nor a single Roam review, so a new one, is let
-- through without a pause. When a lock is not free within three seconds nothing has changed: run it again. A second
-- install is refused and changes nothing. The steps are in docs/qualification/roam/apply-4428-4432.md.
-- Rollback: db/rollback/2026-12-27-4434-roam-unsent-expiry-rollback.sql, before those of 4429, 4391 and 4363.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.roam_core_claim(uuid,uuid)'))
     IS DISTINCT FROM 'a304c43d17c569466d98c381fda75f42' THEN
    RAISE EXCEPTION 'roam_core_claim is not the 4283 body';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_core_enqueue(uuid,uuid,jsonb)') AND md5(prosrc)='4005e19e36caad7870f41eeca5a463d4') THEN
    RAISE EXCEPTION 'roam_core_enqueue is not the 4244 body';
  END IF;
  IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NULL THEN
    RAISE EXCEPTION 'Install 4391 before the expiry of unsent requests';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_host_invites(uuid,uuid,jsonb)') AND md5(prosrc)='f8a9ca5aa4071b39483fa76602dbe19d') THEN
    RAISE EXCEPTION 'roam_host_invites is not the 4391 body';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
      AND position('roam=x.roam,roam_dispatch_digest=NULL' IN prosrc)>0) THEN
    RAISE EXCEPTION 'Install 4429 before the expiry of unsent requests';
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
     AND (EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled') OR EXISTS (SELECT FROM public.roam_trip_links)) THEN
    RAISE EXCEPTION 'Pause the Roam owner before the expiry of unsent requests';
  END IF;
  LOCK TABLE public.roam_trip_links, public.roam_core_jobs IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.roam_core_jobs WHERE state='queued' AND lease IS NOT NULL AND due>clock_timestamp()) THEN
    RAISE EXCEPTION 'A worker still holds an unsent request. Stop the Roam workers and wait 30 seconds';
  END IF;
END
$pre$;

ALTER TABLE public.roam_core_jobs ADD COLUMN enqueued_at timestamptz,
 ADD COLUMN unsent_reason text CHECK (unsent_reason IN ('expired','revoked'));
ALTER TABLE public.roam_core_jobs ALTER COLUMN enqueued_at SET DEFAULT clock_timestamp();

-- Private to the owners below, which call it with their own rights. 2973 wants every SECURITY DEFINER function here to be
-- open to service_role, and nobody may call this one.
CREATE FUNCTION public.roam_end_unsubmitted(target uuid,stop_reason text DEFAULT NULL) RETURNS boolean
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $end$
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
 -- No worker takes this job again, so nobody else would record that its operation is over. As 4309 does at a worker's
 -- finish: the rollbacks of 4331 and 4332 count a job without that record as still open.
 INSERT INTO public.roam_coord_operations AS o(principal,operation,link,review,state,receipt)
 VALUES(j.principal,target,j.link,j.review,'fenced',NULL)
 ON CONFLICT(principal,operation) DO UPDATE SET state='fenced'
  WHERE o.link=excluded.link AND o.review=excluded.review AND o.state='reserved';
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
DECLARE j public.roam_core_jobs; spent uuid;
BEGIN
 -- Close what ran out, then take a handover that still counts, so that none waits behind the old ones. '{}' tells the
 -- worker that nothing is left to do now, and it rests. After a long outage each claim closes a hundred. A request that
 -- was sent stays for the worker, however old it is.
 FOREACH spent IN ARRAY ARRAY(SELECT c.operation FROM public.roam_core_jobs c JOIN public.roam_trip_links l ON l.id=c.link
  WHERE NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
  AND NOT EXISTS(SELECT FROM public.roam_coord_operations z WHERE z.principal=c.principal AND z.operation=c.operation AND z.state='submitted')
  AND c.principal=worker_principal AND c.state='queued' AND c.due<=clock_timestamp()
  AND (c.enqueued_at IS NULL OR c.enqueued_at+interval '15 minutes'<=clock_timestamp())
  ORDER BY c.due,c.operation LIMIT 100 FOR UPDATE OF l,c SKIP LOCKED) LOOP
   PERFORM public.roam_end_unsubmitted(spent,(SELECT 'expired' FROM public.roam_core_jobs WHERE operation=spent AND enqueued_at IS NOT NULL));
 END LOOP;
 SELECT c.* INTO j FROM public.roam_core_jobs c JOIN public.roam_trip_links l ON l.id=c.link
 WHERE NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
 AND c.principal=worker_principal AND c.state='queued' AND c.due<=clock_timestamp()
 AND (c.enqueued_at+interval '15 minutes'>clock_timestamp()
  OR EXISTS(SELECT FROM public.roam_coord_operations z WHERE z.principal=c.principal AND z.operation=c.operation AND z.state='submitted'))
 ORDER BY c.due,c.operation LIMIT 1 FOR UPDATE OF l,c SKIP LOCKED;
 IF NOT FOUND OR EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation) THEN RETURN '{}'; END IF;
 UPDATE public.roam_core_jobs SET lease=claim,due=clock_timestamp()+interval '30 seconds' WHERE operation=j.operation;
 RETURN jsonb_build_object('operation',j.operation,'review',j.review,'link',j.link);
END $claim$;

-- 4244 with one step before it. The same party, coordinator and meeting give the same review, so without that step a
-- booker who hands over again gets the handover back that ran out, and it is closed instead of sent. The old one ends
-- here, and the booker's new one is a new operation with its own 15 minutes. Its scope moves with the ended grant, so
-- what the booker reviewed is compared before that.
CREATE OR REPLACE FUNCTION public.roam_core_enqueue(actor uuid,link_key uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $enqueue$
DECLARE grant_result jsonb; j public.roam_core_jobs; spent uuid;
BEGIN
 SELECT c.operation INTO spent FROM public.roam_core_jobs c JOIN public.roam_trip_links l ON l.id=c.link
  JOIN public.roam_delegations d ON d.link=c.link AND d.principal=c.principal AND d.review=c.review
 WHERE c.link=link_key AND l.booker=actor AND c.state='queued' AND c.enqueued_at+interval '15 minutes'<=clock_timestamp()
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation);
 IF FOUND AND public.roam_coordinate(actor,link_key,'proposal','{}')->>'scope'=terms->>'scope' THEN
  IF public.roam_end_unsubmitted(spent,'expired') THEN
   terms:=terms||jsonb_build_object('scope',public.roam_coordinate(actor,link_key,'proposal','{}')->'scope');
  END IF;
 END IF;
 grant_result:=public.roam_coordinate(actor,link_key,'delegate',terms);
 IF grant_result?'error' THEN RETURN grant_result; END IF;
 INSERT INTO public.roam_core_jobs(link,principal,review) SELECT link,principal,review FROM public.roam_delegations WHERE link=link_key
 ON CONFLICT(link,principal,review) DO NOTHING;
 SELECT * INTO STRICT j FROM public.roam_core_jobs WHERE link=link_key AND review=grant_result->>'review';
 RETURN jsonb_build_object('operation',j.operation,'state',j.state);
END $enqueue$;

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
CREATE FUNCTION public.roam_review_changed_hosts() RETURNS trigger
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
       -- Without the paired expiry the pair keeps its row. The fence below ends its operation as a withdrawal
       -- does, and 4429 lets it go on once everyone has approved the new hosts.
       IF to_regprocedure('public.trail_stop_pair(uuid,boolean,boolean)') IS NOT NULL THEN
         PERFORM public.trail_stop_pair((SELECT id FROM public.trail_mixed_recoveries WHERE roam=j.operation),true,true);
       END IF;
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

-- That new checkpoint also comes from accepting an invitation. A person whose answer was lost and who sends the same
-- acceptance again is a co-host by then, and hears that instead of having to look at the outing again.
DO $invites$
DECLARE
  body text:=pg_get_functiondef('public.roam_host_invites(uuid,uuid,jsonb)'::regprocedure);
  old_text text:=$a$ IF o.checkpoint<>(terms->>'checkpoint')::integer THEN$a$;
  new_text text:=$b$ IF op='accept' AND actor=ANY(o.cohosts) AND EXISTS(SELECT FROM public.roam_cohost_invites done
  WHERE done.id=(terms->>'id')::uuid AND done.outing=o.id AND done.recipient=actor AND done.state='accepted') THEN RETURN '{"state":"accepted"}';END IF;
 IF o.checkpoint<>(terms->>'checkpoint')::integer THEN$b$;
BEGIN
  IF length(body)-length(replace(body,old_text,''))<>length(old_text) THEN RAISE EXCEPTION 'Unexpected text in roam_host_invites'; END IF;
  EXECUTE replace(body,old_text,new_text);
END
$invites$;

DO $post$
DECLARE f text; t text;
BEGIN
  FOR f,t IN VALUES ('public.roam_core_claim(uuid,uuid)','3eeb68acbdda5521d09a18d4cf08e776'),
      ('public.roam_core_enqueue(uuid,uuid,jsonb)','dfceb6764838dc79edc0b9d3372f4823'),
      ('public.roam_host_invites(uuid,uuid,jsonb)','ed953494bc31eb8772f75ee3af61bbc2') LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(f) AND prosecdef AND md5(prosrc)=t)
       OR NOT has_function_privilege('service_role',f,'EXECUTE') OR has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4434): % was not changed as reviewed, or a client may call it',f;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid='public.roam_core_jobs'::regclass AND attname IN ('enqueued_at','unsent_reason') AND NOT attisdropped)<>2
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_core_jobs'::regclass AND attname='enqueued_at' AND atthasdef) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4434): a queued job would have no time of its own';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.roam_end_unsubmitted(uuid,text)','public.roam_end_removed_permission()','public.roam_refuse_late_submission()',
      'public.roam_close_expired_review()','public.roam_review_changed_hosts()'] LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(f) AND prosecdef=(prorettype='trigger'::regtype) AND proconfig=ARRAY['search_path=pg_catalog, public'])
     OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_function_privilege(r,to_regprocedure(f),'EXECUTE')) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4434): % is missing or can be called directly',f;
    END IF;
  END LOOP;
  FOR f,t IN VALUES ('roam_end_removed_permission','public.roam_trip_coordinators'),('roam_refuse_late_submission','public.roam_coord_operations'),
      ('roam_close_expired_review','public.roam_core_jobs'),('roam_review_changed_hosts','public.roam_occurrences') LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname=f AND tgrelid=t::regclass AND NOT tgisinternal AND tgenabled='O'
        AND tgfoid=to_regprocedure('public.'||f||'()')) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4434): the trigger % is missing or off',f;
    END IF;
  END LOOP;
END
$post$;
COMMIT;
