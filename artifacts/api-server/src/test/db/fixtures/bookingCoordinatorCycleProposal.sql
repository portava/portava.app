-- PROPOSAL for review. No migration number, loaded only into disposable databases by
-- bookingCoordinatorCycle.db.test.ts. Install it after bookingRoamExpiryRehearsal.sql and, where
-- pairs are used, bookingPairedExpiryRehearsal.sql. Those decide when approvals end. This layer
-- records it, tells the members, and refuses an approval that was given for an earlier coordinator.
--
-- bookingCoordinatorCycleRollbackProposal.sql removes it, and runs before bookingRecoveryRollbackProposal.sql.
BEGIN;
SET LOCAL lock_timeout='10s';
LOCK TABLE public.roam_trip_coordinators, public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;

-- One row per review whose approvals a coordinator change has ended. A review without one has had
-- the same coordinator arrangement since it was proposed. roster_revision cannot serve as the
-- cycle: it also moves when a member revokes or the booker withdraws, which ends nobody else's approval.
CREATE TABLE public.roam_approval_cycles(
 link uuid PRIMARY KEY REFERENCES public.roam_trip_links ON DELETE CASCADE,
 cycle uuid NOT NULL,
 -- Members whose approval ended and who have not approved again.
 ended uuid[] NOT NULL,
 changed_at timestamptz NOT NULL);
ALTER TABLE public.roam_approval_cycles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_approval_cycles FROM PUBLIC,anon,authenticated,service_role;

-- The cycle moves even when nobody had approved: an approval may be waiting for this very lock.
CREATE FUNCTION public.roam_end_approvals(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $end$
DECLARE l public.roam_trip_links; s public.trip_plan_items; t timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO l FROM public.roam_trip_links WHERE id=target AND receipt IS NULL AND retired_by_request IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE public.roam_trip_links SET consented='{}',roster_revision=gen_random_uuid() WHERE id=l.id;
 INSERT INTO public.roam_approval_cycles AS c VALUES(l.id,gen_random_uuid(),l.consented,t)
 ON CONFLICT(link) DO UPDATE SET cycle=excluded.cycle,changed_at=excluded.changed_at,
  ended=ARRAY(SELECT DISTINCT unnest(c.ended||excluded.ended));
 -- A review its members can no longer open gets no notice, nor does a trip that is being deleted.
 IF NOT public.roam_trip_scope(l) THEN RETURN; END IF;
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id;
 -- As in 4391: a row in the app's own list and no push, none for somebody who turned those off, and a
 -- locked account row is skipped, because a notice must not stop a permission from being removed.
 INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,created_at,metadata)
 SELECT p.id,'plans','roam.approval_ended','normal','Please confirm your place again',
  format('The coordinator arrangement for "%s" changed, so your approval ended. Open the trip to see who the coordinator is now, then confirm again.',s.title),
  '/trip/'||s.trip_id,'trip',s.trip_id::text,t,jsonb_build_object('tripId',s.trip_id,'reviewId',l.id)
 FROM public.profiles p WHERE p.id=ANY(l.consented)
  AND NOT EXISTS(SELECT FROM public.notification_preferences n WHERE n.user_id=p.id AND NOT n.in_app_enabled)
  AND NOT EXISTS(SELECT FROM public.notification_category_preferences n WHERE n.user_id=p.id AND n.category='plans' AND NOT n.in_app_enabled)
 FOR KEY SHARE OF p SKIP LOCKED;
END $end$;

CREATE FUNCTION public.roam_approval_given(target uuid,person uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $given$
 UPDATE public.roam_approval_cycles SET ended=array_remove(ended,person) WHERE link=target AND person=ANY(ended);
 UPDATE public.notifications SET dismissed_at=clock_timestamp() WHERE id IN (SELECT n.id FROM public.notifications n
  WHERE n.user_id=person AND n.event_type='roam.approval_ended' AND n.metadata->>'reviewId'=target::text AND n.dismissed_at IS NULL
  FOR NO KEY UPDATE SKIP LOCKED);
$given$;

-- Who the members are approving. A block between the coordinator and anybody in the party stops
-- that coordinator, so roam_coordinate treats the trip as having none, and so does this.
CREATE FUNCTION public.roam_review_coordinator(l public.roam_trip_links) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $who$
 SELECT jsonb_build_object('id',c.principal,'handle',p.handle,'expiresAt',c.expires_at)
 FROM public.trip_plan_items s JOIN public.roam_trip_coordinators c ON c.trip=s.trip_id JOIN public.profiles p ON p.id=c.principal
 WHERE s.id=l.stop_id AND c.expires_at>clock_timestamp() AND NOT EXISTS(SELECT FROM public.blocks b
  WHERE (b.blocker_id=c.principal AND b.blocked_id=ANY(l.people)) OR (b.blocked_id=c.principal AND b.blocker_id=ANY(l.people)));
$who$;

-- Sorts before the other triggers of this table. The lock makes a proposal and a coordinator change
-- wait their turn, so no review can appear that the change did not see. An appointment is a change
-- too: whoever approved while the trip had no coordinator, or an earlier one, did not approve this one.
CREATE FUNCTION public.roam_coordinator_cycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $cycle$
DECLARE k uuid;
BEGIN
 FOR k IN SELECT DISTINCT x FROM unnest(ARRAY[OLD.trip,NEW.trip]) x WHERE x IS NOT NULL ORDER BY x LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended(k::text,4240));
 END LOOP;
 IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NEW.trip<>OLD.trip) THEN
  FOR k IN SELECT l.id FROM public.roam_trip_links l JOIN public.trip_plan_items s ON s.id=l.stop_id
    WHERE s.trip_id=NEW.trip AND l.receipt IS NULL AND l.retired_by_request IS NULL ORDER BY l.id FOR UPDATE OF l LOOP
   PERFORM public.roam_end_approvals(k);
   PERFORM public.roam_fence_delegation(k);
  END LOOP;
 END IF;
 RETURN NULL;
END $cycle$;
CREATE TRIGGER aa_roam_coordinator_cycle AFTER INSERT OR UPDATE OR DELETE ON public.roam_trip_coordinators
 FOR EACH ROW EXECUTE FUNCTION public.roam_coordinator_cycle();
REVOKE ALL ON FUNCTION public.roam_end_approvals(uuid),public.roam_approval_given(uuid,uuid),
 public.roam_review_coordinator(public.roam_trip_links),public.roam_coordinator_cycle() FROM PUBLIC,anon,authenticated,service_role;

-- Exact replacements in functions other files own. Each text must occur once, or nothing is installed.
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
  -- The review is locked here, and a change moves the cycle under that lock. An approval sent before the
  -- change names the earlier cycle or none. After the request was sent the admission owner decides.
  (4,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$  IF NOT public.roam_review_open(l,o) THEN RETURN '{"error":"review_selection_again"}'; END IF;$a$,
   $b$  IF NOT public.roam_review_open(l,o) THEN RETURN '{"error":"review_selection_again"}'; END IF;
  IF l.receipt IS NULL AND EXISTS(SELECT FROM public.roam_approval_cycles c WHERE c.link=l.id AND c.cycle::text IS DISTINCT FROM terms->>'cycle') THEN RETURN '{"error":"coordinator_changed"}'; END IF;$b$),
  (5,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$ ELSIF op='revoke' THEN$a$,
   $b$  PERFORM public.roam_approval_given(l.id,actor);
 ELSIF op='revoke' THEN$b$),
  (6,'public.roam_trip_action(uuid,uuid,text,jsonb)',true,
   $a$ 'consentCount',cardinality(l.consented),$a$,
   $b$ 'approvalCycle',(SELECT c.cycle FROM public.roam_approval_cycles c WHERE c.link=l.id),
 'approvalEndedAt',(SELECT c.changed_at FROM public.roam_approval_cycles c WHERE c.link=l.id AND l.receipt IS NULL AND actor=ANY(c.ended) AND NOT actor=ANY(l.consented)),
 'coordinator',public.roam_review_coordinator(l),
 'consentCount',cardinality(l.consented),$b$)
 ) v(n,fn,required,a,b) ORDER BY n LOOP
  IF to_regprocedure(e.fn) IS NULL AND NOT e.required THEN CONTINUE; END IF;
  src:=pg_get_functiondef(e.fn::regprocedure);
  IF (length(src)-length(replace(src,e.a,'')))/length(e.a)<>1 THEN
   RAISE EXCEPTION 'coordinator_cycle_refused' USING DETAIL=format('edit %s does not fit %s',e.n,e.fn); END IF;
  EXECUTE replace(src,e.a,e.b);
 END LOOP;
END $patch$;
COMMIT;
