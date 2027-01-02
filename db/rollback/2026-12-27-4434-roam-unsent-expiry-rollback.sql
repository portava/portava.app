-- Takes back 4434. Run it before the rollback of 4363, whose functions it calls.
--
-- Before it: pause Roam, stop the Roam workers and wait 30 seconds for their last lease. It refuses while a worker holds a
-- job, and while a sent request has not been recorded on its job. For the second case let a worker run once with 4434
-- installed. When a lock is not free in time nothing has changed: run it again.
--
-- It gives nothing back: closed jobs, ended handovers and approvals, moved checkpoints and running reconfirmations stay
-- as they are, and a party that confirms again finishes on the installed owner. No receipt is written. Queued jobs are
-- closed one last time, because the time they were queued cannot be kept: the booker hands over again.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $pause$ BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
    RAISE EXCEPTION 'Pause the Roam owner before rollback';
  END IF;
END $pause$;
-- Writers wait here; the checks below then see a still picture.
LOCK TABLE public.roam_occurrences, public.roam_trip_coordinators, public.roam_core_jobs, public.roam_coord_operations IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF to_regprocedure('public.roam_end_unsubmitted(uuid,text)') IS NULL THEN RAISE EXCEPTION '4434 is not installed here'; END IF;
  IF to_regprocedure('public.roam_notice_unsent_job()') IS NOT NULL THEN
    RAISE EXCEPTION 'Remove the Roam notice layer before rolling back 4434';
  END IF;
  -- Nobody may have changed the co-host rule since: restoring over a change would lose it.
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.roam_review_changed_hosts()'))
     IS DISTINCT FROM 'b19820a69f4f5d52dec41e9ae263b2fc' THEN
    RAISE EXCEPTION 'roam_review_changed_hosts is not the 4434 body';
  END IF;
  -- Nor the handover, which goes back to its earlier text below.
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_core_enqueue(uuid,uuid,jsonb)') AND md5(prosrc)='dfceb6764838dc79edc0b9d3372f4823') THEN
    RAISE EXCEPTION 'roam_core_enqueue is not the 4434 body';
  END IF;
  IF EXISTS (SELECT FROM public.roam_core_jobs WHERE state='queued' AND lease IS NOT NULL AND due>clock_timestamp()) THEN
    RAISE EXCEPTION 'A worker still holds an unsent request. Stop the Roam workers and wait 30 seconds';
  END IF;
  -- The request went to the admission owner and its job has not recorded the answer. Closing that job here would end a
  -- sent request without looking at its outcome.
  IF EXISTS (SELECT FROM public.roam_core_jobs j WHERE j.state='queued'
      AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation)
      AND EXISTS (SELECT FROM public.roam_coord_operations z WHERE z.principal=j.principal AND z.operation=j.operation AND z.state='submitted')) THEN
    RAISE EXCEPTION 'A sent request is not recorded on its job yet. Let a worker finish it first';
  END IF;
END $guard$;

-- Every queued job is closed for review one last time.
DO $last$
DECLARE j record;
BEGIN
 FOR j IN SELECT c.operation FROM public.roam_core_jobs c WHERE c.state='queued'
          AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
          ORDER BY c.link,c.operation LOOP
   IF NOT public.roam_end_unsubmitted(j.operation) THEN RAISE EXCEPTION 'A queued Roam job could not be closed for review'; END IF;
 END LOOP;
END $last$;

DROP TRIGGER roam_review_changed_hosts ON public.roam_occurrences;
DROP FUNCTION public.roam_review_changed_hosts();
DROP TRIGGER roam_close_expired_review ON public.roam_core_jobs;
DROP FUNCTION public.roam_close_expired_review();
DROP TRIGGER roam_refuse_late_submission ON public.roam_coord_operations;
DROP FUNCTION public.roam_refuse_late_submission();
DROP TRIGGER roam_end_removed_permission ON public.roam_trip_coordinators;
DROP FUNCTION public.roam_end_removed_permission();
-- The claim as 4283_trail_mixed_recovery.sql defines it, with its grants.
CREATE OR REPLACE FUNCTION public.roam_core_claim(worker_principal uuid,claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j record;
BEGIN
 SELECT c.* INTO j FROM public.roam_core_jobs c WHERE NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation) AND  principal=worker_principal AND state='queued' AND due<=clock_timestamp()
 ORDER BY due,operation LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND OR EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation) THEN RETURN '{}'; END IF;
 UPDATE public.roam_core_jobs SET lease=claim,due=clock_timestamp()+interval '30 seconds' WHERE operation=j.operation;
 RETURN jsonb_build_object('operation',j.operation,'review',j.review,'link',j.link);
END $$;
REVOKE ALL ON FUNCTION public.roam_core_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_core_claim(uuid,uuid) TO service_role;
-- The handover as 4244_roam_core_jobs.sql defines it. Its grants stay.
CREATE OR REPLACE FUNCTION public.roam_core_enqueue(actor uuid,link_key uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE grant_result jsonb; j public.roam_core_jobs;
BEGIN
 grant_result:=public.roam_coordinate(actor,link_key,'delegate',terms);
 IF grant_result?'error' THEN RETURN grant_result; END IF;
 INSERT INTO public.roam_core_jobs(link,principal,review) SELECT link,principal,review FROM public.roam_delegations WHERE link=link_key
 ON CONFLICT(link,principal,review) DO NOTHING;
 SELECT * INTO STRICT j FROM public.roam_core_jobs WHERE link=link_key AND review=grant_result->>'review';
 RETURN jsonb_build_object('operation',j.operation,'state',j.state);
END $$;
-- The invitations as 4391 leaves them.
DO $invites$
DECLARE
  body text:=pg_get_functiondef('public.roam_host_invites(uuid,uuid,jsonb)'::regprocedure);
  new_text text:=$b$ IF op='accept' AND actor=ANY(o.cohosts) AND EXISTS(SELECT FROM public.roam_cohost_invites done
  WHERE done.id=(terms->>'id')::uuid AND done.outing=o.id AND done.recipient=actor AND done.state='accepted') THEN RETURN '{"state":"accepted"}';END IF;
$b$;
BEGIN
  EXECUTE replace(body,new_text,'');
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid='public.roam_host_invites(uuid,uuid,jsonb)'::regprocedure AND md5(prosrc)='f8a9ca5aa4071b39483fa76602dbe19d') THEN
    RAISE EXCEPTION 'roam_host_invites is not the 4434 body';
  END IF;
END
$invites$;
DROP FUNCTION public.roam_end_unsubmitted(uuid,text);
ALTER TABLE public.roam_core_jobs DROP COLUMN enqueued_at, DROP COLUMN unsent_reason;
DELETE FROM public.schema_migration_ledger WHERE filename='4434_roam_unsent_expiry.sql';
COMMIT;
