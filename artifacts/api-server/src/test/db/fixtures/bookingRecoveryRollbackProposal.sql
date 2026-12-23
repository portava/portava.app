-- PROPOSAL for review. Not a rollback file: no number, not in the rollback directory, loaded only into a
-- disposable bookingOwnerWorld by bookingRecoveryRollbackProposal.db.test.ts.
--
-- What it rolls back, newest first:
--   2. fixtures/bookingRoamExpiryRehearsal.sql (expiry, permission removal and co-host reconfirmation)
--   1. fixtures/bookingBuddyReleaseRehearsal.sql       (standalone Buddy release)
-- It does not touch the paired rehearsal (bookingPairedExpiryRehearsal.sql) or the capture rehearsal
-- (bookingCaptureRehearsal.sql). Those have their own owners and need their own rollback.
--
-- Run this file on its own. Its transaction protects every step even when
-- the client continues after a refusal. Retry lock timeouts after draining.
BEGIN;
SET LOCAL lock_timeout='10s';
--
-- Before running it:
--   * Remove the Roam notice layer first. Its worker trigger consumes unsent_reason.
--   * Stop the Roam coordinator workers and wait 30 seconds, the length of a lease. A job a worker
--     still holds refuses the rollback.
--   * Let every dispatched Roam job be reconciled first (one worker pass with the forward change
--     installed). A queued job whose request was already submitted refuses the rollback.
--   * Roll back the application that expects the forward behaviour before this, not after: clients
--     that were told to confirm again keep working on the installed owner either way.
--
-- What it never does:
--   * It restores no approval, delegation, job, reservation or party. Everything the forward change
--     ended stays ended: jobs in needs_review, fenced delegations, Buddy holds marked no_effect,
--     cleared consents, moved checkpoints and running reconfirmation deadlines.
--   * It writes no receipt and no financial row. roam_admission_receipts, roam_trip_links.receipt,
--     rab_owner_operations.receipt and every payment table are left as they are.
--   * It lets nothing that had already run out continue under the old rules. Before the expiry rules
--     are removed they are applied one last time (step 1): every queued standalone Roam job is closed
--     for review, because its original enqueue time cannot be carried across the rollback, and every
--     standalone Buddy hold whose ten minutes have passed is released.

-- Writers wait here; the checks below then see a still picture.
LOCK TABLE public.roam_occurrences, public.roam_trip_coordinators, public.roam_core_jobs, public.roam_coord_operations,
  public.rab_source_contracts, public.rent_buddy_bookings, public.rab_owner_operations IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
DECLARE src text; n bigint;
BEGIN
 IF to_regprocedure('public.roam_notice_unsent_job()') IS NOT NULL THEN
   RAISE EXCEPTION 'booking_recovery_rollback_refused'
     USING DETAIL='Remove the Roam notice layer before rolling back recovery.';
 END IF;
 -- Order: this script removes all three layers, so all three must be there, and nobody may have
 -- amended the co-host function since the proposal (restoring over an amendment would lose it).
 IF to_regprocedure('public.roam_end_unsubmitted(uuid,text)') IS NULL
    OR to_regprocedure('public.rab_expire_standalone_hold()') IS NULL
    OR to_regprocedure('public.roam_review_changed_hosts()') IS NULL
 THEN RAISE EXCEPTION 'booking_recovery_rollback_refused'
   USING DETAIL='A layer this rollback removes is not installed.'; END IF;
 SELECT prosrc INTO src FROM pg_proc WHERE oid='public.roam_review_changed_hosts()'::regprocedure;
 IF md5(src) IS DISTINCT FROM '5dac846d43fbb1f4123e7d53715202a4' THEN RAISE EXCEPTION 'booking_recovery_rollback_refused'
   USING DETAIL='roam_review_changed_hosts() is not the proposed version: it was amended or never replaced.'; END IF;
 -- A worker is between its claim and its finish.
 SELECT count(*) INTO n FROM public.roam_core_jobs WHERE state='queued' AND lease IS NOT NULL AND due>clock_timestamp();
 IF n>0 THEN RAISE EXCEPTION 'booking_recovery_rollback_refused'
   USING DETAIL=format('%s Roam job(s) are leased to a worker. Stop the workers and wait for the leases to end.',n); END IF;
 -- A request already went to the admission owner and its job has not recorded the answer. Closing
 -- that job here would expire a dispatched operation without reconciling it.
 SELECT count(*) INTO n FROM public.roam_core_jobs j WHERE j.state='queued'
   AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation)
   AND EXISTS (SELECT FROM public.roam_coord_operations z WHERE z.principal=j.principal AND z.operation=j.operation AND z.state='submitted');
 IF n>0 THEN RAISE EXCEPTION 'booking_recovery_rollback_refused'
   USING DETAIL=format('%s dispatched Roam job(s) await reconciliation. Let a worker finish them first.',n); END IF;
END $guard$;

-- 1. Apply the expiry rules one last time.
DO $last$
DECLARE j record;
BEGIN
 FOR j IN SELECT c.operation FROM public.roam_core_jobs c WHERE c.state='queued'
          AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)
          ORDER BY c.link,c.operation LOOP
   IF NOT public.roam_end_unsubmitted(j.operation) THEN RAISE EXCEPTION 'booking_recovery_rollback_refused'
     USING DETAIL='A queued Roam job could not be closed for review.'; END IF;
 END LOOP;
END $last$;
UPDATE public.rab_owner_operations o SET state='no_effect'
FROM public.rent_buddy_bookings b
WHERE o.booking_id=b.id AND o.state='held'
  AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.rab=o.id)
  AND least(o.valid_until,b.expires_at)+interval '10 minutes'<=public.rab_rescue_now();

-- 2. Layer 3 and layer 2: the Roam triggers, their functions, the claim and the enqueue time.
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
DROP FUNCTION public.roam_end_unsubmitted(uuid,text);
-- Reapplying the forward change adds this column again, empty, and its installation step then closes
-- whatever is queued: an enqueue time is never invented.
ALTER TABLE public.roam_core_jobs DROP COLUMN enqueued_at, DROP COLUMN unsent_reason;

-- 3. Layer 1: the Buddy release triggers and their functions.
DROP TRIGGER rab_expire_standalone_hold ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_expire_standalone_hold();
DROP TRIGGER rab_retire_cancelled_holds ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_retire_cancelled_holds();
DROP TRIGGER rab_retire_coordinator_holds ON public.rab_source_contracts;
DROP FUNCTION public.rab_retire_coordinator_holds();
COMMIT;
