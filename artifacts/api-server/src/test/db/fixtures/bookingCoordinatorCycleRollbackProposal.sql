-- PROPOSAL for review. Removes bookingCoordinatorCycleProposal.sql, and nothing else. Loaded only into
-- disposable databases by bookingCoordinatorCycle.db.test.ts.
--
-- Run it BEFORE that of 4434, which does not know this layer.
-- It gives no approval back: whatever a coordinator change ended stays ended, and notices stay in the
-- members' lists. The record of earlier cycles goes, so an approval sent before a change counts again
-- if it arrives after this rollback. Drain the API and the
-- workers first, and stop trip edits: dropping the triggers locks their tables against every reader.
BEGIN;
SET LOCAL lock_timeout='10s';
LOCK TABLE public.roam_trip_coordinators, public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DO $patch$
DECLARE e record; src text;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  (1,'public.roam_end_removed_permission()',true,
   $a$UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid() WHERE id=j.id;$a$,
   $b$PERFORM public.roam_end_approvals(j.id);$b$),
  (2,'public.trail_pair_revoke()',false,
   $a$UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid()
     WHERE id=target AND receipt IS NULL;$a$,
   $b$PERFORM public.roam_end_approvals(target);$b$),
  (3,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$  INSERT INTO public.roam_trip_links(id,stop_id,$a$,
   $b$  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended((SELECT trip_id FROM public.trip_plan_items WHERE id=l.stop_id)::text,4240)) THEN
   RETURN '{"error":"review_selection_again"}';
  END IF;
  INSERT INTO public.roam_trip_links(id,stop_id,$b$),
  (4,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$  IF NOT public.roam_review_open(l,o) THEN RETURN '{"error":"review_selection_again"}'; END IF;$a$,
   $b$  IF NOT public.roam_review_open(l,o) THEN RETURN '{"error":"review_selection_again"}'; END IF;
  IF NOT public.roam_accept_approval(l,actor,terms->>'cycle') THEN RETURN '{"error":"coordinator_changed"}'; END IF;$b$),
  (5,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$ ELSIF op='revoke' THEN$a$,
   $b$  PERFORM public.roam_approval_given(l.id,actor);
 ELSIF op='revoke' THEN$b$),
  (6,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$ 'consentCount',cardinality(l.consented),$a$,
   $b$ 'approvalCycle',public.roam_approval_token(l),
 'approvalEndedAt',(SELECT c.changed_at FROM public.roam_approval_cycles c WHERE c.link=l.id AND l.receipt IS NULL AND actor=ANY(c.ended_members) AND NOT actor=ANY(l.consented)),
 'coordinator',public.roam_review_coordinator(l),
 'consentCount',cardinality(l.consented),$b$),
  (7,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$ l:=public.roam_apply_block_endings(l);$a$,
   $b$ l:=public.roam_apply_block_endings(l);
 l:=public.roam_settle_shown(l);$b$),
  (8,'public.roam_coordinate(uuid,uuid,text,jsonb)',true,
   $a$ IF op='undelegate' AND actor=l.booker THEN$a$,
   $b$ l:=public.roam_settle_shown(l);
 IF op='undelegate' AND actor=l.booker THEN$b$),
  (9,'public.roam_coordinate(uuid,uuid,text,jsonb)',true,
   $a$  IF scope_review IS DISTINCT FROM args->>'scope' OR $a$,
   $b$  IF l.receipt IS NULL AND EXISTS(SELECT FROM public.roam_approvals_shown a WHERE a.link=l.id AND a.person=ANY(l.people)
    AND a.coordinator IS DISTINCT FROM grant_row.principal) THEN RETURN '{"error":"party_review_required"}'; END IF;
  IF scope_review IS DISTINCT FROM args->>'scope' OR $b$)
 ) v(n,fn,required,a,b) ORDER BY n DESC LOOP
  -- The layer below may already be gone, and with it the two functions that ended approvals.
  IF to_regprocedure(e.fn) IS NULL THEN CONTINUE; END IF;
  src:=pg_get_functiondef(e.fn::regprocedure);
  IF e.n=2 AND position('roam_end_approvals' IN src)=0 THEN CONTINUE; END IF;
  IF (length(src)-length(replace(src,e.b,'')))/length(e.b)<>1 THEN
   RAISE EXCEPTION 'coordinator_cycle_rollback_refused' USING DETAIL=format('edit %s is not in %s',e.n,e.fn); END IF;
  EXECUTE replace(src,e.b,e.a);
 END LOOP;
END $patch$;
DROP TRIGGER aa_roam_coordinator_turn ON public.roam_trip_coordinators;
DROP TRIGGER zz_roam_coordinator_cycle ON public.roam_trip_coordinators;
DROP TRIGGER roam_dismiss_retired_notice ON public.roam_trip_links;
DROP TRIGGER roam_dismiss_deleted_notice ON public.roam_trip_links;
DROP TRIGGER roam_dismiss_stop_notice ON public.trip_plan_items;
DROP TRIGGER roam_dismiss_recorded_notice ON public.roam_review_endings;
DROP TRIGGER roam_forget_tombstone ON public.profiles;
DROP TRIGGER roam_forget_profile ON public.profiles;
DROP FUNCTION public.roam_forget_account();
DROP FUNCTION public.roam_coordinator_turn();
DROP FUNCTION public.roam_coordinator_cycle();
DROP FUNCTION public.roam_dismiss_ended_notice();
DROP FUNCTION public.roam_settle_shown(public.roam_trip_links);
DROP FUNCTION public.roam_accept_approval(public.roam_trip_links,uuid,text);
DROP FUNCTION public.roam_approval_token(public.roam_trip_links);
DROP FUNCTION public.roam_end_approvals(uuid,uuid[]);
DROP FUNCTION public.roam_approval_given(uuid,uuid);
DROP FUNCTION public.roam_review_coordinator(public.roam_trip_links);
DROP TABLE public.roam_approvals_shown;
DROP TABLE public.roam_approval_cycles;
COMMIT;
