-- PROPOSAL for review (D13-2). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by roamApprovalRestart.db.test.ts.
--
-- Before 4343 nothing recorded that a member lost the trip and came back, so an approval from before that loss still
-- counts. Old rows cannot show who is affected. The owner decided on 2026-12-22 that at the rollout everyone on an
-- unsent Roam request approves again. This ends every approval and every handover on those reviews, once.
--
-- Unsent: no receipt, not replaced, and the outing is still to come. The owner stores the receipt in the transaction
-- that sends, so a request whose reply was lost counts as sent. Requests that were sent or refused, their parties,
-- places and receipts, and every Buddy booking and payment stay as they are.
--
-- Run it in the paused window of the rollout, before Roam is resumed. Order: 4343, 4363, 4369, 4391,
-- trailPairedReapprovalProposal.sql, this file, roamFreshHandoverProposal.sql. That last step ends handovers and leaves
-- no trace of them: if it ran first, the bookers are asked to approve again but not told to ask for the places again.
-- Nothing dates an approval: run later, this file would also end valid new ones. It needs the pause only if there is
-- something to end.
-- Stop the Roam workers first, not only the flag, and wait 30 seconds for their leases. If this file ends with a lock
-- timeout or a deadlock, nothing was changed. Look for the open transaction and run the file again.
--
-- A paired stop keeps its Buddy booking and its payment while its Roam approvals start again, so a traveler can hold a
-- paid booking without a Roam place. The last notice counts those stops. Before Roam resumes this must return no row,
-- or somebody must have reviewed each one with its travelers:
--      SELECT m.id,m.trip,m.stop,m.rab,r.link FROM public.roam_approval_restarts r JOIN public.roam_core_jobs j ON j.link=r.link JOIN public.trail_mixed_recoveries m ON m.roam=j.operation WHERE m.status<>'completed';
--
-- roam_approval_restarts is also the mark that this was done. The rollback keeps it, and with it a new installation ends
-- nothing. Never drop it by hand. It holds no person.
--
-- The md5 below was computed from the text of 4235 with the edits of 4330 and 4343.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.roam_trip_panel(uuid,uuid)'))
     IS DISTINCT FROM 'b9e3a461dfbfd0bf17b5c14bd6e1a697' THEN
    RAISE EXCEPTION 'roam_trip_panel is not the 4343 body';
  END IF;
  IF to_regprocedure('public.roam_fence_delegation(uuid)') IS NULL
     OR to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NULL
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass
                    AND tgname='roam_revoke_member' AND tgenabled='O') THEN
    RAISE EXCEPTION 'Install 4343, 4363 and 4391 before approvals start again';
  END IF;
END
$guard$;

DO $restart$
DECLARE
  item record;
  l public.roam_trip_links;
  affected uuid[];
  restart_clock timestamptz:=clock_timestamp();
  told integer;
  ended_approvals integer:=0;
  ended_handovers integer:=0;
  sent_notices integer:=0;
  paired integer;
BEGIN
  IF to_regclass('public.roam_approval_restarts') IS NOT NULL THEN
    RAISE NOTICE 'approvals started again before: nothing ended now';
    RETURN;
  END IF;
  LOCK TABLE public.trail_mixed_recoveries, public.roam_trip_links, public.roam_delegations,
    public.roam_coord_operations, public.roam_core_jobs IN SHARE ROW EXCLUSIVE MODE;
  CREATE TABLE public.roam_approval_restarts(
    link uuid PRIMARY KEY REFERENCES public.roam_trip_links ON DELETE CASCADE,
    approvals integer NOT NULL,
    handed_over boolean NOT NULL,
    restarted_at timestamptz NOT NULL);
  ALTER TABLE public.roam_approval_restarts ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.roam_approval_restarts FROM PUBLIC,anon,authenticated,service_role;

  affected:=ARRAY(SELECT k.id FROM public.roam_trip_links k JOIN public.roam_occurrences o ON o.id=k.outing_id
    WHERE k.receipt IS NULL AND k.retired_by_request IS NULL AND o.active AND o.ends_at>restart_clock
      AND (cardinality(k.consented)>0
        OR EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=k.id)
        OR EXISTS (SELECT FROM public.roam_coord_operations z WHERE z.link=k.id AND z.state='reserved'))
    ORDER BY k.id);
  IF cardinality(affected)=0 THEN
    RAISE NOTICE 'unsent reviews: 0, approvals ended: 0, handovers ended: 0, notices: 0, paired stops to review: 0';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
    RAISE EXCEPTION 'Pause the Roam owner before approvals start again';
  END IF;
  IF EXISTS (SELECT FROM public.roam_core_jobs j LEFT JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
      WHERE j.link=ANY(affected) AND ((j.state='queued' AND j.lease IS NOT NULL AND j.due>clock_timestamp())
        OR (m.status<>'completed' AND m.lease IS NOT NULL AND m.due>clock_timestamp()))) THEN
    RAISE EXCEPTION 'A worker still holds an unsent request'
      USING HINT='Stop the workers, wait 30 seconds, then retry.';
  END IF;
  IF EXISTS (SELECT FROM public.roam_core_jobs j WHERE j.link=ANY(affected) AND j.state='submitted')
     OR EXISTS (SELECT FROM public.roam_coord_operations z WHERE z.link=ANY(affected) AND z.state='submitted') THEN
    RAISE EXCEPTION 'A review without a receipt has a submitted operation'
      USING HINT='Reconcile it with its owner first.';
  END IF;
  IF EXISTS (SELECT FROM public.roam_core_jobs j JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
      WHERE j.link=ANY(affected) AND m.status<>'completed')
     AND NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
      AND position('UPDATE public.trail_mixed_recoveries SET id=x.id,roam=x.roam' IN prosrc)>0) THEN
    RAISE EXCEPTION 'Install the paired reapproval step first'
      USING HINT='Without it a confirmed Buddy booking could not be completed after the new approvals.';
  END IF;

  SELECT count(DISTINCT m.id) INTO paired FROM public.roam_core_jobs j JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
    WHERE j.link=ANY(affected) AND m.status<>'completed';

  FOR item IN SELECT k.id,k.consented,EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=k.id) AS handed_over
    FROM public.roam_trip_links k WHERE k.id=ANY(affected) ORDER BY k.id FOR UPDATE OF k
  LOOP
    -- The new revision makes every scope, review and operation from before this moment useless.
    UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid()
      WHERE id=item.id AND receipt IS NULL AND retired_by_request IS NULL RETURNING * INTO STRICT l;
    PERFORM public.roam_fence_delegation(item.id);
    INSERT INTO public.roam_approval_restarts(link,approvals,handed_over,restarted_at)
      VALUES(item.id,cardinality(item.consented),item.handed_over,restart_clock);
    ended_approvals:=ended_approvals+cardinality(item.consented);
    ended_handovers:=ended_handovers+item.handed_over::integer;
    -- A review its members cannot open now gets no notice. The trip says it when they can.
    CONTINUE WHEN NOT public.roam_trip_scope(l);
    -- As in 4391: a row in the app's own list and no push, and none for somebody who turned those off.
    INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,created_at,metadata)
    SELECT p.id,'plans','roam.approval_ended','normal','Please confirm your place again',
      format('Earlier approvals for "%s" no longer count. Open the trip and confirm your place again if you still want to join.',s.title)
        ||CASE WHEN p.id=l.booker AND item.handed_over THEN ' When everyone has confirmed, you need to ask for the places again.' ELSE '' END,
      '/trip/'||s.trip_id,'trip',s.trip_id::text,restart_clock,jsonb_build_object('tripId',s.trip_id,'reviewId',l.id)
    FROM public.trip_plan_items s CROSS JOIN public.profiles p
    WHERE s.id=l.stop_id AND p.id=ANY(item.consented) AND p.id=ANY(l.people)
      AND NOT EXISTS (SELECT FROM public.notification_preferences n WHERE n.user_id=p.id AND NOT n.in_app_enabled)
      AND NOT EXISTS (SELECT FROM public.notification_category_preferences n WHERE n.user_id=p.id AND n.category='plans' AND NOT n.in_app_enabled)
    FOR KEY SHARE OF p SKIP LOCKED;
    GET DIAGNOSTICS told=ROW_COUNT;
    sent_notices:=sent_notices+told;
  END LOOP;

  IF EXISTS (SELECT FROM public.roam_trip_links k WHERE k.id=ANY(affected) AND (cardinality(k.consented)>0
      OR EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=k.id)
      OR EXISTS (SELECT FROM public.roam_coord_operations z WHERE z.link=k.id AND z.state='reserved'))) THEN
    RAISE EXCEPTION 'An unsent approval or handover is left';
  END IF;
  RAISE NOTICE 'unsent reviews: %, approvals ended: %, handovers ended: %, notices: %, paired stops to review: %',
    cardinality(affected),ended_approvals,ended_handovers,sent_notices,paired;
END
$restart$;

-- The trip panel names the reviews whose reader has to approve again. One added field, nothing else.
DO $panel$
DECLARE
  body text:=pg_get_functiondef('public.roam_trip_panel(uuid,uuid)'::regprocedure);
  old_text text:=$a$'links',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_trip_links l$a$;
  new_text text:=$b$'approveAgain',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_approval_restarts r JOIN public.roam_trip_links l ON l.id=r.link
 JOIN public.trip_plan_items s ON s.id=l.stop_id WHERE s.trip_id=trip_key AND actor=ANY(l.people) AND NOT actor=ANY(l.consented)
 AND l.receipt IS NULL AND public.roam_trip_scope(l)),'[]'),
 'links',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_trip_links l$b$;
BEGIN
  IF length(body)-length(replace(body,old_text,''))<>length(old_text) THEN
    RAISE EXCEPTION 'Unexpected text in roam_trip_panel';
  END IF;
  EXECUTE replace(body,old_text,new_text);
END
$panel$;
COMMIT;
