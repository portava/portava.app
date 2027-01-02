BEGIN;
-- Rollback of 4391. Pause the Roam owner first. Run it after the rollback of 4429 and before any rollback of 4389, 4369, 4368, 4363, 4353, 4348, 4343, 4334,
-- 4332, 4331 or 4330. Approvals and delegations that ended stay ended, and notices already sent stay sent.
SET LOCAL lock_timeout='3s';
LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links, public.blocks IN SHARE ROW EXCLUSIVE MODE;
DO $order$ BEGIN
 -- 4434 needs what this script takes away, and changed roam_host_invites after 4391.
 IF to_regprocedure('public.roam_end_unsubmitted(uuid,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4434 before 4391'; END IF;
END $order$;
DO $guard$ BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
  THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 -- 4429 changed trail_retire_unsubmitted after 4391.
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
  AND position('UPDATE public.trail_mixed_recoveries SET id=x.id,roam=x.roam' IN prosrc)>0)
  THEN RAISE EXCEPTION 'Roll back 4429 before 4391'; END IF;
 -- The earlier owner cannot finish a running hold: nobody could confirm it, and a freed guest would be committed again.
 IF EXISTS(SELECT FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id
  WHERE o.active AND p.state='reconfirm' AND p.deadline>clock_timestamp()
   AND (p.checkpoint=o.checkpoint OR EXISTS(SELECT FROM public.roam_consent_withdrawals w WHERE w.link=p.request_id)))
  THEN RAISE EXCEPTION 'A withdrawal hold is still running' USING HINT='Wait for roam_withdrawal_hold_seconds(), then retry.'; END IF;
 -- The previous conflict reader counts every linked guest, even if their
 -- consent has gone. Match its live-party predicate before dropping the ledger.
 IF EXISTS(SELECT FROM public.roam_consent_withdrawals w
  JOIN public.roam_trip_links l ON l.id=w.link AND w.person=ANY(l.people)
  JOIN public.roam_parties p ON p.request_id=l.id AND p.outing_id=l.outing_id AND p.booker_id=l.booker
  JOIN public.roam_occurrences o ON o.id=p.outing_id
  WHERE o.active AND o.ends_at>clock_timestamp()
   AND (p.state IN ('approved','checked_in') OR
        (p.state IN ('pending','waitlisted','held','reconfirm') AND p.deadline>clock_timestamp())))
  THEN RAISE EXCEPTION 'A withdrawn guest would be counted again'
   USING HINT='Wait for the affected requests to close, expire or regain consent, then retry.'; END IF;
END $guard$;
DROP TRIGGER roam_block_ends_delegation ON public.blocks;
DROP FUNCTION public.roam_block_ends_delegation();
-- What a block ended, and nobody has looked at since, ends now.
DO $ended$
DECLARE item public.roam_trip_links;
BEGIN
 FOR item IN SELECT l.* FROM public.roam_trip_links l WHERE l.receipt IS NULL
  AND EXISTS(SELECT FROM public.roam_block_endings e WHERE e.link=l.id) ORDER BY l.id FOR UPDATE LOOP
  PERFORM public.roam_apply_block_endings(item);
 END LOOP;
 -- Reviews a withdrawal ended stay ended too. The earlier owner reads that on the review itself.
 PERFORM public.roam_store_review_endings(ARRAY(SELECT review FROM public.roam_review_endings));
END $ended$;
DROP TRIGGER roam_settle_withdrawal ON public.roam_parties;
DROP FUNCTION public.roam_settle_withdrawal();
DROP FUNCTION public.roam_my_withdrawals(uuid);
CREATE OR REPLACE TRIGGER roam_retire_alternates AFTER UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed'))
 EXECUTE FUNCTION public.roam_release_review_authority();
DO $patch$
DECLARE change record; item record; body text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  -- The same list as the installation.
  ('public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz)',
   $a$WHEN p.state IN ('pending','held','waitlisted','reconfirm') AND t>=p.deadline THEN 'expired'$a$,
   $b$WHEN p.state IN ('pending','held','waitlisted','reconfirm') AND t>=p.deadline THEN 'expired'
         WHEN p.state='reconfirm' AND p.checkpoint=o.checkpoint THEN 'approved'$b$),
  ('public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz)',
   $a$ELSE p.state END)$a$,
   $b$ELSE p.state END)||CASE WHEN p.state='reconfirm' AND p.checkpoint=o.checkpoint
    THEN jsonb_build_object('heldUntil',p.deadline) ELSE '{}'::jsonb END$b$),
  ('public.roam_party_conflict(public.roam_occurrences,uuid,uuid)',
   $a$person=ANY(link.people)$a$,
   $b$(person=ANY(link.people) AND NOT public.roam_person_freed(link.id,person))$b$),
  ('public.roam_transition_guard(public.roam_occurrences,text,uuid,jsonb,uuid)',
   $a$subject=ANY(l.people) AND l.booker<>subject$a$,
   $b$subject=ANY(l.people) AND l.booker<>subject AND p.booker_id=l.booker AND NOT public.roam_person_freed(l.id,subject)$b$),
  ('public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)',
   $a$actor=ANY(l.people) AND l.booker<>actor$a$,
   $b$actor=ANY(l.people) AND l.booker<>actor AND linked.booker_id=l.booker AND NOT public.roam_person_freed(l.id,actor)$b$),
  ('public.roam_host_invites(uuid,uuid,jsonb)',
   $a$l.id=party.request_id AND actor=ANY(l.people)$a$,
   $b$l.id=party.request_id AND l.outing_id=party.outing_id AND l.booker=party.booker_id AND actor=ANY(l.people) AND NOT public.roam_person_freed(l.id,actor)$b$),
  ('public.roam_retire_competing_reviews(uuid,uuid,uuid)',
   $a$UPDATE public.roam_trip_links candidate SET retired_by_request=prior.id$a$,
   $b$PERFORM 1 FROM public.roam_trip_links prior
   JOIN public.roam_occurrences original ON original.id=prior.outing_id
   JOIN public.roam_trip_links candidate ON candidate.stop_id=prior.stop_id AND candidate.id<>prior.id AND candidate.people && ARRAY(
    SELECT person FROM unnest(prior.people) person WHERE NOT public.roam_person_freed(prior.id,person))
   JOIN public.roam_occurrences alternate ON alternate.id=candidate.outing_id AND alternate.starts_at<original.ends_at AND original.starts_at<alternate.ends_at
  WHERE prior.id=$1 AND prior.outing_id=$2 AND prior.booker=$3 AND prior.receipt IS NOT NULL
    AND candidate.receipt IS NULL AND candidate.retired_by_request IS NULL
  ORDER BY candidate.id FOR NO KEY UPDATE OF candidate;
 UPDATE public.roam_trip_links candidate SET retired_by_request=prior.id$b$),
  ('public.roam_retire_competing_reviews(uuid,uuid,uuid)',
   $a$AND candidate.stop_id=prior.stop_id AND candidate.id<>prior.id AND candidate.people && prior.people$a$,
   $b$AND candidate.stop_id=prior.stop_id AND candidate.id<>prior.id AND candidate.people && ARRAY(
    SELECT person FROM unnest(prior.people) person WHERE NOT public.roam_person_freed(prior.id,person))$b$),
  -- A review that a withdrawal ended is out of scope for every reader from the moment that withdrawal commits.
  ('public.roam_trip_scope(public.roam_trip_links)',
   $a$link.retired_by_request IS NULL$a$,
   $b$link.retired_by_request IS NULL AND (link.receipt IS NOT NULL OR NOT EXISTS(SELECT FROM public.roam_review_endings e WHERE e.review=link.id))$b$),
  -- An ended review must not keep the place of a new one for the same stop, outing and booker.
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF NOT pg_try_advisory_xact_lock_shared($a$,
   $b$PERFORM public.roam_store_review_endings(ARRAY(SELECT k.id FROM public.roam_trip_links k JOIN public.roam_review_endings e ON e.review=k.id
   WHERE k.stop_id=l.stop_id AND k.stop_version=l.stop_version AND k.outing_id=l.outing_id AND k.booker=l.booker AND k.checkpoint=l.checkpoint));
  IF NOT pg_try_advisory_xact_lock_shared($b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;$a$,
   $b$IF EXISTS(SELECT FROM public.roam_review_endings e WHERE e.review=l.id) THEN
  PERFORM public.roam_store_review_endings(ARRAY[l.id]);
  SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key;
 END IF;
 l:=public.roam_apply_block_endings(l);
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;$b$),
  -- After a host move an approval puts this review in the place of another one. An ended one must give it up first.
  -- All of them are locked in id order and before the outing.
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key FOR UPDATE;$a$,
   $b$IF op='consent' THEN
  SELECT array_agg(k.id) INTO selected FROM public.roam_trip_links mine JOIN public.roam_trip_links k ON k.id<>mine.id
    AND k.stop_id=mine.stop_id AND k.stop_version=mine.stop_version AND k.outing_id=mine.outing_id AND k.booker=mine.booker
   JOIN public.roam_review_endings e ON e.review=k.id WHERE mine.id=link_key AND actor=ANY(mine.people);
  IF selected IS NOT NULL THEN
   PERFORM 1 FROM public.roam_trip_links k WHERE k.id=ANY(selected||link_key) ORDER BY k.id FOR UPDATE;
   PERFORM public.roam_store_review_endings(selected);
  END IF;
 END IF;
 SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key FOR UPDATE;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$authorized:=public.roam_trip_scope(l);
 IF NOT authorized AND (op IS DISTINCT FROM 'revoke' OR l.retired_by_request IS NOT NULL) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;$a$,
   $b$IF EXISTS(SELECT FROM public.roam_consent_withdrawals w WHERE w.link=l.id AND w.person=actor) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,4059));
   -- That wait can be long too. A block stored during it ends this approval.
   IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;
   IF public.roam_party_conflict(o,actor,l.id) THEN RETURN '{"error":"other_commitment"}'; END IF;
   DELETE FROM public.roam_consent_withdrawals WHERE link=l.id AND person=actor;
  END IF;
  UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;
  -- The whole party approved again inside the hold. A moved meeting still needs accept_move.
  IF l.receipt IS NOT NULL AND l.checkpoint=o.checkpoint AND l.people<@l.consented THEN
   UPDATE public.roam_parties SET state='approved',deadline=least(o.decision_until,o.meet_until,o.ends_at)
    WHERE outing_id=o.id AND booker_id=l.booker AND request_id=l.id AND state='reconfirm'
      AND checkpoint=o.checkpoint AND deadline>clock_timestamp();
  END IF;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF l.receipt IS NULL AND actor=ANY(l.consented) THEN$a$,
   $b$PERFORM public.roam_record_withdrawal(l,o,actor);
  IF l.receipt IS NULL AND actor=ANY(l.consented) THEN$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$roster_revision=l.roster_revision WHERE id=l.id RETURNING * INTO l;$a$,
   $b$roster_revision=l.roster_revision WHERE id=l.id RETURNING * INTO l;
  IF NOT authorized THEN RETURN jsonb_build_object('id',l.id,'myConsent',false,'revoked',true); END IF;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$'memberDeadline',$a$,
   $b$'heldUntil',CASE WHEN member->>'requestId'=l.id::text THEN member->'heldUntil' END,
 'stillCounted',actor<>l.booker AND l.receipt IS NOT NULL AND NOT actor=ANY(l.consented) AND public.roam_review_open(l,o) AND NOT public.roam_person_freed(l.id,actor),
 'memberDeadline',$b$),
  -- The calendar wait can be long. A booker's own submission must not go out after a block was stored during it.
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF EXISTS(SELECT FROM unnest(l.people) person WHERE public.roam_party_conflict(o,person,NULL)) THEN$a$,
   $b$IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;
   IF EXISTS(SELECT FROM unnest(l.people) person WHERE public.roam_party_conflict(o,person,NULL)) THEN$b$),
  -- The admission can wait too. Look once more after the last write and take the whole request back if the permission is gone.
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF o.venue IS NOT NULL THEN
    INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
    SELECT o.id,actor,cardinality(l.people),l.checkpoint,o.venue,v.city,least(o.meet_until,o.request_until),'trip' FROM public.places v WHERE v.id=o.venue RETURNING roam_reviewed_cards.token INTO token;
   END IF;
   result:=public.roam_admission_command(o.id,actor,l.id,jsonb_strip_nulls(jsonb_build_object('action','request','checkpoint',l.checkpoint,'party',cardinality(l.people),'card',token)));
   IF result?'error' THEN RETURN result; END IF;
   UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;$a$,
   $b$BEGIN
   IF o.venue IS NOT NULL THEN
    INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
    SELECT o.id,actor,cardinality(l.people),l.checkpoint,o.venue,v.city,least(o.meet_until,o.request_until),'trip' FROM public.places v WHERE v.id=o.venue RETURNING roam_reviewed_cards.token INTO token;
   END IF;
   result:=public.roam_admission_command(o.id,actor,l.id,jsonb_strip_nulls(jsonb_build_object('action','request','checkpoint',l.checkpoint,'party',cardinality(l.people),'card',token)));
   IF result?'error' THEN RETURN result; END IF;
   UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;
   IF NOT public.roam_trip_scope(l) OR EXISTS(SELECT FROM public.roam_block_endings e WHERE e.link=l.id AND e.approvals) THEN RAISE SQLSTATE 'R4391'; END IF;
   EXCEPTION WHEN SQLSTATE 'R4391' THEN
    IF public.roam_trip_scope(l) THEN RETURN '{"error":"party_review_required"}'; END IF;
    RETURN '{"error":"not_found"}';
   END;$b$),
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',
   $a$IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$IF NOT FOUND OR NOT (public.roam_can_view(o,p_actor) OR (op='withdraw' AND subject=p_actor AND EXISTS(
    SELECT FROM public.roam_parties own WHERE own.outing_id=p_outing AND own.booker_id=p_actor))) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',
   $a$entry.state NOT IN ('approved','checked_in') AND entry.deadline<=t$a$,
   $b$entry.state NOT IN ('approved','checked_in','reconfirm') AND entry.deadline<=t$b$),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',
   $a$IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$IF NOT FOUND OR NOT (public.roam_can_view(o,p_actor) OR EXISTS(
  SELECT FROM public.roam_parties own WHERE own.outing_id=o.id AND own.booker_id=p_actor)) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',
   $a$IF authorized IS NOT NULL THEN RETURN authorized; END IF;$a$,
   $b$IF authorized IS NOT NULL AND authorized->>'error' IS DISTINCT FROM 'party_review_required' THEN RETURN authorized; END IF;$b$),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',
   $a$detail:=public.roam_read_admission(o.id,p_actor,NULL);$a$,
   $b$IF NOT public.roam_can_view(o,p_actor) THEN RETURN jsonb_build_object('receipt',saved.outcome,'current',NULL::jsonb); END IF;
 detail:=public.roam_read_admission(o.id,p_actor,NULL);$b$),
  -- A block only records which unsent reviews it ends. That is applied here, under the review's own lock.
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',
   $a$IF op='undelegate' AND actor=l.booker THEN$a$,
   $b$IF EXISTS(SELECT FROM public.roam_block_endings WHERE link=l.id) THEN
  l:=public.roam_apply_block_endings(l);
  -- A submission proves its permission through this read before it commits.
  IF op='review' AND l.receipt IS NOT NULL THEN RETURN '{"error":"party_review_required"}'; END IF;
 END IF;
 IF op='undelegate' AND actor=l.booker THEN$b$),
  -- While a member and the coordinator have a block this coordinator is given nothing and sends nothing, as if the trip
  -- had none. What was already sent can still be read and closed.
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',
   $a$IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"review_selection_again"}';END IF;$a$,
   $b$IF (op IN ('proposal','delegate','review') OR (op IN ('reserve','execute') AND l.receipt IS NULL)) AND EXISTS(SELECT FROM public.blocks b
   WHERE (b.blocker_id=grant_row.principal AND b.blocked_id=ANY(l.people)) OR (b.blocked_id=grant_row.principal AND b.blocker_id=ANY(l.people))) THEN RETURN '{"error":"forbidden"}'; END IF;
 IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"review_selection_again"}';END IF;$b$),
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',
   $a$-- reserve and execute can wait again inside the native owner, including on$a$,
   $b$-- A block stored while this call waited ends the permission too, even if it has already been removed.
 -- The submission applies the record itself if it was already there. Then the permission is gone and no record is left.
 IF op='execute' AND l.receipt IS NULL AND (EXISTS(SELECT FROM public.roam_block_endings WHERE link=l.id)
  OR NOT EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id AND principal=actor AND review=digest)) THEN RAISE SQLSTATE 'R4323'; END IF;
 -- reserve and execute can wait again inside the native owner, including on$b$),
  -- A booker can also make a request by hand under the id of a review nobody sent. It counts nobody but the booker, and
  -- no guest's calendar was checked for it, so a host cannot admit it. The booker can withdraw it.
  ('public.roam_command_access(public.roam_occurrences,uuid,text,uuid)',
   $a$OR NOT public.roam_trip_scope(l)) THEN RETURN '{"error":"party_review_required"}'; END IF;$a$,
   $b$OR NOT public.roam_trip_scope(l) OR l.receipt IS NULL) THEN RETURN '{"error":"party_review_required"}'; END IF;$b$),
  -- The saved calendar. Check-in's own rule decides whether the party review is valid. Trips' reader of finished
  -- approvals adds a party that checked in before the host moved, which that rule does not cover.
  ('public.roam_calendar(uuid,text,uuid)',
   $a$'confirmed',coalesce(v.state IN ('approved','checked_in'),false),$a$,
   $b$'confirmed',coalesce(v.state IN ('approved','checked_in') AND v.held IS NULL AND v.reviewed,false),
   'heldUntil',v.held,
   'needsPartyReview',coalesce(v.state IN ('pending','waitlisted','held','reconfirm','approved','checked_in') AND NOT v.reviewed,false),
   'guestInParty',EXISTS(SELECT FROM public.roam_parties q JOIN public.roam_trip_links g
     ON g.id=q.request_id AND g.outing_id=q.outing_id AND g.booker=q.booker_id
     WHERE q.outing_id=o.id AND q.booker_id<>actor AND actor=ANY(g.people) AND NOT public.roam_person_freed(g.id,actor)
      AND public.roam_party_view(q,o,t)->>'state' IN ('approved','checked_in') AND public.roam_trip_scope(g)),$b$),
  ('public.roam_calendar(uuid,text,uuid)',
   $a$CROSS JOIN LATERAL (SELECT CASE WHEN p.booker_id IS NOT NULL THEN
   public.roam_party_view(p,o,t)->>'state' END AS state) v$a$,
   $b$CROSS JOIN LATERAL (SELECT mine.seen->>'state' AS state,
   CASE WHEN mine.seen->>'state'='approved' THEN mine.seen->'heldUntil' END AS held,
   public.roam_command_access(o,actor,'checkin',actor) IS NULL OR
    public.roam_compass_outings(actor)->'outings' @> jsonb_build_array(jsonb_build_object('id',p.request_id)) AS reviewed
   FROM (SELECT CASE WHEN p.booker_id IS NOT NULL THEN public.roam_party_view(p,o,t) END AS seen) mine) v$b$),
  -- During a hold the booker still reads the party as approved.
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',
   $a$WHEN entry.party<>qty THEN 'party_mismatch' ELSE entry.state END$a$,
   $b$WHEN entry.party<>qty THEN 'party_mismatch' WHEN entry.state='reconfirm' THEN 'approved' ELSE entry.state END$b$),
  -- A paired replacement waits for the original party. Somebody who was freed, or whose other party ran out of time, is
  -- not taken by that other party.
  ('public.trail_mixed_native(public.trail_mixed_recoveries)',
   $a$AND other.state IN ('pending','approved','checked_in','held','reconfirm','waitlisted')
 AND (other.booker_id=ANY(l.people) OR linked.people&&l.people)),$a$,
   $b$AND (other.state IN ('approved','checked_in') OR (other.state IN ('pending','held','reconfirm','waitlisted') AND other.deadline>clock_timestamp()))
 AND (other.booker_id=ANY(l.people) OR EXISTS(SELECT FROM unnest(linked.people) person WHERE linked.booker=other.booker_id AND person=ANY(l.people) AND NOT public.roam_person_freed(linked.id,person)))),$b$),
  -- Its unused review can be ended and only recorded so far. It is stored here, under the lock this call already takes.
  ('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)',
   $a$AND l.retired_by_request=(original->>'link')::uuid FOR UPDATE OF l,j NOWAIT;$a$,
   $b$AND (l.retired_by_request=(original->>'link')::uuid OR (l.retired_by_request IS NULL AND EXISTS(
  SELECT FROM public.roam_review_endings e WHERE e.review=l.id AND e.ended_by=(original->>'link')::uuid))) FOR UPDATE OF l,j NOWAIT;$b$),
  ('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)',
   $a$PERFORM public.roam_fence_delegation(link_id);$a$,
   $b$PERFORM public.roam_store_review_endings(ARRAY[link_id]);
 PERFORM public.roam_fence_delegation(link_id);$b$)
 ) AS edits(signature,old_text,new_text) LOOP
  body:=pg_get_functiondef(change.signature::regprocedure);
  IF length(body)-length(replace(body,change.new_text,''))<>length(change.new_text)
   THEN RAISE EXCEPTION 'Unexpected text in %',change.signature; END IF;
  EXECUTE replace(body,change.new_text,change.old_text);
 END LOOP;
 FOR item IN SELECT * FROM (VALUES
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',true,'16079361e5d0829e7d7c409adfff47a822ca2711c716a07847e0fce01099738c','67b700e477edec3cf3f31441ceaac5ca5444e1281fea67bb31d730148cbe30bf'),
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',true,'0c81b15f49838534d2184a51aa2bc2b0069b241a819507f7240df634c57a4c17','53d5a84fca9c414b3c8db6b8e453be49055937d023c313f1c4915f257b1320eb'),
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',true,'ffd887545be42fde12cdb080e1be282a636f5e57a353119f7c725cf2929af512','4ef07d659979cd860cdc0b082cab0f4ee7d46de908fd2663281618307d793f3b'),
  ('public.roam_calendar(uuid,text,uuid)',true,'a9ac680886cbf0270e30bc5a8347215a21e9d05222e42adf48a6cb370466245e',NULL),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',true,'c9d6eefe96bc46b0eb3ef72a08d6846f019e3101a0830ef6347d4b209c79d23c',NULL),
  ('public.roam_host_invites(uuid,uuid,jsonb)',true,'d020f59502dfd3e1a4b406db1495f93c8a3206d1a4005c2815f0d917a320a647',NULL),
  ('public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz)',false,'91c6af498d6d9884c04a79fc13cbc768058b9467a6cf48b8c8b6c0f1df8b31ca',NULL),
  ('public.roam_party_conflict(public.roam_occurrences,uuid,uuid)',false,'7e795943ba7227f623bd9855014c62ea92aa5457c3110c98f2478b19da11aecd',NULL),
  ('public.roam_transition_guard(public.roam_occurrences,text,uuid,jsonb,uuid)',false,'a3dcac875207b7de1e766958ace07702fbfe670b0f455af7c83082a85e35273d',NULL),
  ('public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)',false,'c209300a68d2c6c4967bb094024c6708de771591377a092791c698ff2528ebd0',NULL),
  ('public.roam_retire_competing_reviews(uuid,uuid,uuid)',false,'f2e82be7f47d2f69ee2cc5e1e8ecb51e894671d9a5c3ad7979844b1cdafe65f9',NULL),
  ('public.trail_mixed_native(public.trail_mixed_recoveries)',true,'201dca05aafc5cf2444f730d504162799927cf7f676edbeee2062367a061cae1',NULL),
  ('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)',false,'e6e625c812bf62f6f763cee5927cc8d942aff4a0a4ed35b5079ed01220bcf91a',NULL),
  ('public.roam_command_access(public.roam_occurrences,uuid,text,uuid)',false,'16a875e56d201aa1fcfda2cad7821bf2cc75e75c92bd5da39e79dc5884905d7b',NULL),
  ('public.roam_trip_scope(public.roam_trip_links)',false,'845c162dda4b6e42228c40e2f193ed713560046e49068ba61304f8d04ccf964b',NULL)
 ) AS owners(signature,definer,digest,standalone) LOOP
  IF NOT EXISTS(SELECT FROM pg_proc WHERE oid=item.signature::regprocedure AND prosecdef=item.definer
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') IN (item.digest,coalesce(item.standalone,item.digest)))
   THEN RAISE EXCEPTION 'Could not restore %',item.signature; END IF;
 END LOOP;
END $patch$;
DROP FUNCTION public.roam_record_withdrawal(public.roam_trip_links,public.roam_occurrences,uuid);
DROP FUNCTION public.roam_person_freed(uuid,uuid);
DROP FUNCTION public.roam_store_review_endings(uuid[]);
DROP FUNCTION public.roam_apply_block_endings(public.roam_trip_links);
DROP FUNCTION public.roam_block_reach(public.roam_trip_links,uuid,uuid);
DROP FUNCTION public.roam_withdrawal_hold_seconds();
DROP TABLE public.roam_consent_withdrawals;
DROP TABLE public.roam_block_endings;
DROP TABLE public.roam_review_endings;
DROP INDEX public.roam_unsent_review_people;
DO $ledger$ BEGIN
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4391_roam_withdrawal_hold.sql';
 END IF;
END $ledger$;
COMMIT;
