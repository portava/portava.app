-- PROPOSAL for review. No migration number, loaded only into disposable databases by
-- bookingCoordinatorCycle.db.test.ts. Install it after 4434_roam_unsent_expiry.sql and, where
-- pairs are used, bookingPairedExpiryRehearsal.sql. Those decide when approvals end. This layer
-- records it, tells the members, and refuses an approval that was given for an earlier coordinator.
--
-- Drain the Roam API and the workers first, and stop trip edits. A first approval still in flight would
-- be stored without a coordinator and count for whoever appears later. A withdrawal or a stop deletion
-- takes its locks in the opposite order, so it or this installation could end in a deadlock (40P01).
--
-- bookingCoordinatorCycleRollbackProposal.sql removes it, and runs before the rollback of 4434.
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
 ended_members uuid[] NOT NULL,
 changed_at timestamptz NOT NULL);
-- The coordinator a member was shown when they approved, NULL for none. Only the row of
-- somebody whose approval stands on an unsent review means anything.
CREATE TABLE public.roam_approvals_shown(
 link uuid REFERENCES public.roam_trip_links ON DELETE CASCADE,
 person uuid,
 coordinator uuid,
 PRIMARY KEY(link,person));
ALTER TABLE public.roam_approval_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_approvals_shown ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_approval_cycles,public.roam_approvals_shown FROM PUBLIC,anon,authenticated,service_role;

-- The cycle moves even when nobody had approved: an approval may be waiting for this very lock.
-- With only_people, it ends those members' approvals and leaves the cycle, and with it everybody else's.
CREATE FUNCTION public.roam_end_approvals(target uuid,only_people uuid[] DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $end$
DECLARE l public.roam_trip_links; s public.trip_plan_items; gone uuid[]; t timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO l FROM public.roam_trip_links WHERE id=target AND receipt IS NULL AND retired_by_request IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 gone:=ARRAY(SELECT x FROM unnest(l.consented) x WHERE only_people IS NULL OR x=ANY(only_people));
 UPDATE public.roam_trip_links SET consented=ARRAY(SELECT x FROM unnest(l.consented) x WHERE NOT x=ANY(gone)),
  roster_revision=gen_random_uuid() WHERE id=l.id;
 INSERT INTO public.roam_approval_cycles AS c VALUES(l.id,gen_random_uuid(),gone,t)
 ON CONFLICT(link) DO UPDATE SET cycle=CASE WHEN only_people IS NULL THEN excluded.cycle ELSE c.cycle END,changed_at=excluded.changed_at,
  ended_members=ARRAY(SELECT DISTINCT unnest(c.ended_members||excluded.ended_members));
 -- A review its members can no longer open gets no notice, nor does a trip that is being deleted.
 IF NOT public.roam_trip_scope(l) THEN RETURN; END IF;
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id;
 -- As in 4391: a row in the app's own list and no push, none for somebody who turned those off, and a
 -- locked account row is skipped, because a notice must not stop a permission from being removed.
 INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,created_at,metadata)
 SELECT p.id,'plans','roam.approval_ended','normal','Please confirm your place again',
  format('The coordinator arrangement for "%s" changed, so your approval ended. Open the trip to see who the coordinator is now, then confirm again.',s.title),
  '/trip/'||s.trip_id,'trip',s.trip_id::text,t,jsonb_build_object('tripId',s.trip_id,'reviewId',l.id)
 FROM public.profiles p WHERE p.id=ANY(gone)
  AND NOT EXISTS(SELECT FROM public.notification_preferences n WHERE n.user_id=p.id AND NOT n.in_app_enabled)
  AND NOT EXISTS(SELECT FROM public.notification_category_preferences n WHERE n.user_id=p.id AND n.category='plans' AND NOT n.in_app_enabled)
 FOR KEY SHARE OF p SKIP LOCKED;
END $end$;

CREATE FUNCTION public.roam_approval_given(target uuid,person uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $given$
 UPDATE public.roam_approval_cycles SET ended_members=array_remove(ended_members,person) WHERE link=target AND person=ANY(ended_members);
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

-- What a member approves: the cycle and the coordinator on the screen. Every unsent review has one, so
-- only an app that knows no cycles sends none.
CREATE FUNCTION public.roam_approval_token(l public.roam_trip_links) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $token$
 SELECT CASE WHEN l.receipt IS NULL THEN md5(coalesce(c.cycle,l.id)::text||coalesce(w.id,'none'))::uuid END
 FROM (SELECT public.roam_review_coordinator(l)->>'id' AS id) w LEFT JOIN public.roam_approval_cycles c ON c.link=l.id;
$token$;

-- Compares and records in one statement, on one reading of who the coordinator is. The caller holds
-- the review. An app that sends nothing passes until a change, and is held to the coordinator in place now.
CREATE FUNCTION public.roam_accept_approval(l public.roam_trip_links,actor uuid,given text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $accept$
 WITH now AS MATERIALIZED (SELECT (public.roam_review_coordinator(l)->>'id')::uuid AS id,
   (SELECT c.cycle FROM public.roam_approval_cycles c WHERE c.link=l.id) AS cycle),
 fits AS MATERIALIZED (SELECT id FROM now WHERE CASE WHEN given IS NULL THEN cycle IS NULL
   ELSE given=md5(coalesce(cycle,l.id)::text||coalesce(id::text,'none'))::uuid::text END),
 saved AS (INSERT INTO public.roam_approvals_shown SELECT l.id,actor,id FROM fits WHERE l.receipt IS NULL
   ON CONFLICT(link,person) DO UPDATE SET coordinator=excluded.coordinator)
 SELECT l.receipt IS NOT NULL OR EXISTS(SELECT FROM fits);
$accept$;

-- A coordinator can appear without a change of person: an expired permission is extended, or a block
-- that hid them is removed. Whoever approved while shown nobody did not approve them. Everybody who
-- approved this same coordinator keeps their approval. The caller holds the review.
CREATE FUNCTION public.roam_settle_shown(l public.roam_trip_links) RETURNS public.roam_trip_links
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $settle$
DECLARE who uuid; stale uuid[];
BEGIN
 IF l.receipt IS NOT NULL OR l.retired_by_request IS NOT NULL OR l.consented='{}' THEN RETURN l; END IF;
 who:=(public.roam_review_coordinator(l)->>'id')::uuid;
 IF who IS NULL THEN RETURN l; END IF;
 stale:=ARRAY(SELECT a.person FROM public.roam_approvals_shown a
  WHERE a.link=l.id AND a.person=ANY(l.consented) AND a.coordinator IS DISTINCT FROM who);
 IF stale='{}' THEN RETURN l; END IF;
 PERFORM public.roam_end_approvals(l.id,stale);
 PERFORM public.roam_fence_delegation(l.id);
 SELECT * INTO l FROM public.roam_trip_links WHERE id=l.id;
 RETURN l;
END $settle$;

-- Sorts before the other triggers of this table. The lock makes a proposal and a coordinator change
-- wait their turn, so no review can appear that the change did not see.
CREATE FUNCTION public.roam_coordinator_turn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $turn$
DECLARE k uuid;
BEGIN
 FOR k IN SELECT DISTINCT x FROM unnest(ARRAY[OLD.trip,NEW.trip]) x WHERE x IS NOT NULL ORDER BY x LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended(k::text,4240));
 END LOOP;
 RETURN NULL;
END $turn$;
CREATE TRIGGER aa_roam_coordinator_turn AFTER INSERT OR UPDATE OR DELETE ON public.roam_trip_coordinators
 FOR EACH ROW EXECUTE FUNCTION public.roam_coordinator_turn();

-- Sorts after them, because the paired trigger locks its pairs before their reviews. An appointment is
-- a change: whoever approved while the trip had no coordinator, or an earlier one, did not approve this
-- one. An expired permission that is extended ends only the approvals of those who were shown nobody, and
-- gives the review a cycle, so that an app that shows no coordinator can no longer approve it.
CREATE FUNCTION public.roam_coordinator_cycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $cycle$
DECLARE l public.roam_trip_links; appointed boolean:=TG_OP='INSERT' OR NEW.trip<>OLD.trip;
BEGIN
 IF NOT appointed AND (NEW.principal<>OLD.principal OR OLD.expires_at>clock_timestamp()) THEN RETURN NULL; END IF;
 FOR l IN SELECT k.* FROM public.roam_trip_links k JOIN public.trip_plan_items s ON s.id=k.stop_id
   WHERE s.trip_id=NEW.trip AND k.receipt IS NULL AND k.retired_by_request IS NULL ORDER BY k.id FOR UPDATE OF k LOOP
  IF appointed THEN
   PERFORM public.roam_end_approvals(l.id);
   PERFORM public.roam_fence_delegation(l.id);
  ELSE
   PERFORM public.roam_settle_shown(l);
   INSERT INTO public.roam_approval_cycles VALUES(l.id,gen_random_uuid(),'{}',clock_timestamp()) ON CONFLICT DO NOTHING;
  END IF;
 END LOOP;
 RETURN NULL;
END $cycle$;
CREATE TRIGGER zz_roam_coordinator_cycle AFTER INSERT OR UPDATE ON public.roam_trip_coordinators
 FOR EACH ROW EXECUTE FUNCTION public.roam_coordinator_cycle();

-- A review that was replaced or retired, or whose stop was removed or edited, cannot be approved. Its
-- notice goes too, also while the ending is only recorded in roam_review_endings.
CREATE FUNCTION public.roam_dismiss_ended_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $dismiss$
DECLARE l public.roam_trip_links;
BEGIN
 FOR l IN
  SELECT * FROM public.roam_trip_links k WHERE TG_TABLE_NAME='trip_plan_items' AND k.stop_id=(to_jsonb(NEW)->>'id')::uuid
   AND k.receipt IS NULL AND k.retired_by_request IS NULL
   AND (k.stop_version<>(to_jsonb(NEW)->>'version')::bigint OR to_jsonb(NEW)->>'removed_at' IS NOT NULL)
  UNION ALL SELECT * FROM public.roam_trip_links k WHERE TG_TABLE_NAME='roam_review_endings' AND k.id=(to_jsonb(NEW)->>'review')::uuid
  UNION ALL SELECT (jsonb_populate_record(NULL::public.roam_trip_links,to_jsonb(OLD))).* WHERE TG_TABLE_NAME='roam_trip_links'
 LOOP
  UPDATE public.notifications SET dismissed_at=clock_timestamp() WHERE id IN (SELECT n.id FROM public.notifications n
   WHERE n.user_id=ANY(l.people) AND n.event_type='roam.approval_ended' AND n.metadata->>'reviewId'=l.id::text AND n.dismissed_at IS NULL
   FOR NO KEY UPDATE SKIP LOCKED);
 END LOOP;
 RETURN NULL;
END $dismiss$;
CREATE TRIGGER roam_dismiss_retired_notice AFTER UPDATE OF retired_by_request,stop_id ON public.roam_trip_links
 FOR EACH ROW WHEN ((OLD.retired_by_request IS NULL AND NEW.retired_by_request IS NOT NULL) OR (OLD.stop_id IS NOT NULL AND NEW.stop_id IS NULL))
 EXECUTE FUNCTION public.roam_dismiss_ended_notice();
CREATE TRIGGER roam_dismiss_deleted_notice AFTER DELETE ON public.roam_trip_links
 FOR EACH ROW EXECUTE FUNCTION public.roam_dismiss_ended_notice();
CREATE TRIGGER roam_dismiss_stop_notice AFTER UPDATE ON public.trip_plan_items
 FOR EACH ROW WHEN ((OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL) OR OLD.version<>NEW.version)
 EXECUTE FUNCTION public.roam_dismiss_ended_notice();
CREATE TRIGGER roam_dismiss_recorded_notice AFTER INSERT ON public.roam_review_endings
 FOR EACH ROW EXECUTE FUNCTION public.roam_dismiss_ended_notice();

-- A deleted account leaves no id in these records (owner, 2026-12-22). No role may write the two tables, so the
-- deletion service cannot do it. The approval goes first and in the same transaction: an approval without a row here
-- is not checked against the coordinator. An ended approval keeps its cycle, so nobody else has to approve again.
-- The service keeps a tombstone of the profile and then removes the identity, which can take the row with it. What
-- was approved in between names the account once more, so both moments clear. On a removed row this runs after the
-- cascades, whose own coordinator change writes here too. The list of people is cleared by the ruling in 4420.
CREATE FUNCTION public.roam_forget_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $forget$
BEGIN
 PERFORM 1 FROM public.roam_trip_links l WHERE OLD.id=ANY(l.consented) OR EXISTS(SELECT FROM public.roam_approvals_shown a WHERE a.link=l.id AND OLD.id IN (a.person,a.coordinator))
  OR EXISTS(SELECT FROM public.roam_approval_cycles c WHERE c.link=l.id AND OLD.id=ANY(c.ended_members)) ORDER BY l.id FOR UPDATE;
 UPDATE public.roam_trip_links SET consented=array_remove(consented,OLD.id) WHERE OLD.id=ANY(consented);
 DELETE FROM public.roam_approvals_shown WHERE person=OLD.id;
 UPDATE public.roam_approvals_shown SET coordinator=NULL WHERE coordinator=OLD.id;
 UPDATE public.roam_approval_cycles SET ended_members=array_remove(ended_members,OLD.id) WHERE OLD.id=ANY(ended_members);
 RETURN NULL;
END $forget$;
CREATE TRIGGER roam_forget_tombstone AFTER UPDATE OF account_status ON public.profiles
 FOR EACH ROW WHEN (NEW.account_status='deleted' AND OLD.account_status IS DISTINCT FROM NEW.account_status) EXECUTE FUNCTION public.roam_forget_account();
CREATE TRIGGER roam_forget_profile AFTER DELETE ON public.profiles
 FOR EACH ROW EXECUTE FUNCTION public.roam_forget_account();
REVOKE ALL ON FUNCTION public.roam_end_approvals(uuid,uuid[]),public.roam_approval_given(uuid,uuid),
 public.roam_review_coordinator(public.roam_trip_links),public.roam_approval_token(public.roam_trip_links),
 public.roam_accept_approval(public.roam_trip_links,uuid,text),public.roam_settle_shown(public.roam_trip_links),
 public.roam_coordinator_turn(),public.roam_coordinator_cycle(),public.roam_dismiss_ended_notice(),public.roam_forget_account() FROM PUBLIC,anon,authenticated,service_role;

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
  -- change names the earlier cycle or coordinator, or none. After the request was sent the admission owner decides.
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
  -- Again with the permission locked: a block can go between that look and this one. A request that was
  -- sent keeps its approvals, whoever the coordinator is.
  (9,'public.roam_coordinate(uuid,uuid,text,jsonb)',true,
   $a$  IF scope_review IS DISTINCT FROM args->>'scope' OR $a$,
   $b$  IF l.receipt IS NULL AND EXISTS(SELECT FROM public.roam_approvals_shown a WHERE a.link=l.id AND a.person=ANY(l.people)
    AND a.coordinator IS DISTINCT FROM grant_row.principal) THEN RETURN '{"error":"party_review_required"}'; END IF;
  IF scope_review IS DISTINCT FROM args->>'scope' OR $b$)
 ) v(n,fn,required,a,b) ORDER BY n LOOP
  IF to_regprocedure(e.fn) IS NULL AND NOT e.required THEN CONTINUE; END IF;
  src:=pg_get_functiondef(e.fn::regprocedure);
  IF (length(src)-length(replace(src,e.a,'')))/length(e.a)<>1 THEN
   RAISE EXCEPTION 'coordinator_cycle_refused' USING DETAIL=format('edit %s does not fit %s',e.n,e.fn); END IF;
  EXECUTE replace(src,e.a,e.b);
 END LOOP;
END $patch$;

-- Approvals that stand now were given for whoever can be seen now, or for nobody. Who was really shown
-- was never recorded, so an approval that cannot be tied to a coordinator does not count for a later one.
INSERT INTO public.roam_approvals_shown(link,person,coordinator)
SELECT l.id,x,(public.roam_review_coordinator(l)->>'id')::uuid FROM public.roam_trip_links l CROSS JOIN LATERAL (SELECT DISTINCT unnest(l.consented)) p(x)
WHERE l.receipt IS NULL AND l.retired_by_request IS NULL;
COMMIT;
