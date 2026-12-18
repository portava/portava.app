BEGIN;
-- Rollback of the roam_withdrawal_hold proposal. Run it before any rollback of 4363, 4348, 4343, 4334 or 4330.
-- Ended delegations stay ended, and notices already sent stay sent.
SET LOCAL lock_timeout='3s';
LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links, public.blocks IN SHARE ROW EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
  THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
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
   $b$subject=ANY(l.people) AND l.booker<>subject AND NOT public.roam_person_freed(l.id,subject)$b$),
  ('public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)',
   $a$actor=ANY(l.people) AND l.booker<>actor$a$,
   $b$actor=ANY(l.people) AND l.booker<>actor AND NOT public.roam_person_freed(l.id,actor)$b$),
  ('public.roam_host_invites(uuid,uuid,jsonb)',
   $a$l.id=party.request_id AND actor=ANY(l.people)$a$,
   $b$l.id=party.request_id AND actor=ANY(l.people) AND NOT public.roam_person_freed(l.id,actor)$b$),
  ('public.roam_retire_competing_reviews(uuid,uuid,uuid)',
   $a$UPDATE public.roam_trip_links candidate SET retired_by_request=prior.id$a$,
   $b$PERFORM 1 FROM public.roam_trip_links prior
   JOIN public.roam_occurrences original ON original.id=prior.outing_id
   JOIN public.roam_trip_links candidate ON candidate.stop_id=prior.stop_id AND candidate.id<>prior.id AND candidate.people && prior.people
   JOIN public.roam_occurrences alternate ON alternate.id=candidate.outing_id AND alternate.starts_at<original.ends_at AND original.starts_at<alternate.ends_at
  WHERE prior.id=$1 AND prior.outing_id=$2 AND prior.booker=$3 AND prior.receipt IS NOT NULL
    AND candidate.receipt IS NULL AND candidate.retired_by_request IS NULL
  ORDER BY candidate.id FOR NO KEY UPDATE OF candidate;
 UPDATE public.roam_trip_links candidate SET retired_by_request=prior.id$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$authorized:=public.roam_trip_scope(l);
 IF NOT authorized AND (op IS DISTINCT FROM 'revoke' OR l.retired_by_request IS NOT NULL) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;$a$,
   $b$IF public.roam_person_freed(l.id,actor) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,4059));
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
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',
   $a$IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$IF NOT FOUND OR NOT (public.roam_can_view(o,p_actor) OR (op='withdraw' AND subject=p_actor AND EXISTS(
    SELECT FROM public.roam_parties own WHERE own.outing_id=p_outing AND own.booker_id=p_actor))) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',
   $a$entry.state NOT IN ('approved','checked_in') AND entry.deadline<=t$a$,
   $b$entry.state NOT IN ('approved','checked_in') AND entry.deadline<=t
      AND NOT (entry.state='reconfirm' AND entry.checkpoint=o.checkpoint)$b$),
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
  ('public.roam_consume_review(public.roam_occurrences,uuid,jsonb,uuid,timestamptz)',
   $a$(c.lane IN ('city','final') AND o.started AND o.starts_at<=t)$a$,
   $b$(c.lane IN ('city','final') AND o.started AND o.starts_at<=t)
  OR (c.lane='city' AND NOT o.started AND t<o.starts_at)$b$),
  ('public.roam_ranked_city_panel(uuid,text,integer,uuid,boolean)',
   $a$RETURN jsonb_build_object('cards',cards);$a$,
   $b$WITH upcoming AS MATERIALIZED (
   SELECT o.id,o.checkpoint,o.venue,v.city,v.name,o.meeting,o.starts_at,o.ends_at,o.activity,
    w.request_until AS rq,w.meet_until AS mt,w.remaining
   FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue JOIN public.posts post ON post.id=o.source_post
   CROSS JOIN LATERAL public.roam_panel_window(o,t) w
   WHERE lower(v.city)=city_name AND (place_key IS NULL OR v.id=place_key) AND o.published AND public.roam_can_view(o,actor)
   AND NOT EXISTS(SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts'])
   AND o.host_id<>actor AND NOT actor=ANY(o.cohosts) AND o.active AND NOT o.started AND t<o.starts_at AND o.admissions_open
   AND w.grant_id IS NULL AND t<least(w.request_until,w.meet_until,o.ends_at) AND qty<=w.remaining
   AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
    (p.state IN ('approved','checked_in') OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>t)))
   ORDER BY o.starts_at,o.id LIMIT (CASE WHEN place_key IS NULL THEN 2 ELSE 20 END)
  ), issued AS (
   INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
   SELECT u.id,actor,qty,u.checkpoint,u.venue,u.city,least(u.rq,u.mt),'city' FROM upcoming u RETURNING token,outing_id)
  SELECT cards||coalesce(jsonb_agg(jsonb_build_object('id',u.id,'card',i.token,'party',qty,'checkpoint',u.checkpoint,'meeting',u.meeting,
   'meetUntil',u.mt,'requestUntil',u.rq,'venue',u.venue,'place',u.name,'city',u.city,'remaining',u.remaining,
   'startsAt',u.starts_at,'endsAt',u.ends_at,'activity',u.activity) ORDER BY u.starts_at,u.id),'[]'::jsonb)
   INTO cards FROM upcoming u JOIN issued i ON i.outing_id=u.id;
 RETURN jsonb_build_object('cards',cards);$b$)
 ) AS edits(signature,old_text,new_text) LOOP
  body:=pg_get_functiondef(change.signature::regprocedure);
  IF length(body)-length(replace(body,change.new_text,''))<>length(change.new_text)
   THEN RAISE EXCEPTION 'Unexpected text in %',change.signature; END IF;
  EXECUTE replace(body,change.new_text,change.old_text);
 END LOOP;
 FOR item IN SELECT * FROM (VALUES
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',true,'16079361e5d0829e7d7c409adfff47a822ca2711c716a07847e0fce01099738c','67b700e477edec3cf3f31441ceaac5ca5444e1281fea67bb31d730148cbe30bf'),
  ('public.roam_admission_command(uuid,uuid,uuid,jsonb)',true,'0c81b15f49838534d2184a51aa2bc2b0069b241a819507f7240df634c57a4c17','53d5a84fca9c414b3c8db6b8e453be49055937d023c313f1c4915f257b1320eb'),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',true,'c9d6eefe96bc46b0eb3ef72a08d6846f019e3101a0830ef6347d4b209c79d23c',NULL),
  ('public.roam_host_invites(uuid,uuid,jsonb)',true,'d020f59502dfd3e1a4b406db1495f93c8a3206d1a4005c2815f0d917a320a647',NULL),
  ('public.roam_ranked_city_panel(uuid,text,integer,uuid,boolean)',true,'8115dba712a5695267b902a7b1afc2cccd9aba0bc6a0b1ab7f25cce52e70ce8a',NULL),
  ('public.roam_consume_review(public.roam_occurrences,uuid,jsonb,uuid,timestamptz)',false,'641dcd7e9e8c9e2203fdcc9ea9c53dad5d0f00ed1a6a1f814ac7eea51c41393f',NULL),
  ('public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz)',false,'91c6af498d6d9884c04a79fc13cbc768058b9467a6cf48b8c8b6c0f1df8b31ca',NULL),
  ('public.roam_party_conflict(public.roam_occurrences,uuid,uuid)',false,'7e795943ba7227f623bd9855014c62ea92aa5457c3110c98f2478b19da11aecd',NULL),
  ('public.roam_transition_guard(public.roam_occurrences,text,uuid,jsonb,uuid)',false,'a3dcac875207b7de1e766958ace07702fbfe670b0f455af7c83082a85e35273d',NULL),
  ('public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)',false,'c209300a68d2c6c4967bb094024c6708de771591377a092791c698ff2528ebd0',NULL),
  ('public.roam_retire_competing_reviews(uuid,uuid,uuid)',false,'f2e82be7f47d2f69ee2cc5e1e8ecb51e894671d9a5c3ad7979844b1cdafe65f9',NULL)
 ) AS owners(signature,definer,digest,standalone) LOOP
  IF NOT EXISTS(SELECT FROM pg_proc WHERE oid=item.signature::regprocedure AND prosecdef=item.definer
    AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') IN (item.digest,coalesce(item.standalone,item.digest)))
   THEN RAISE EXCEPTION 'Could not restore %',item.signature; END IF;
 END LOOP;
END $patch$;
DROP FUNCTION public.roam_record_withdrawal(public.roam_trip_links,public.roam_occurrences,uuid);
DROP FUNCTION public.roam_person_freed(uuid,uuid);
DROP FUNCTION public.roam_withdrawal_hold_seconds();
DROP TABLE public.roam_consent_withdrawals;
DROP INDEX public.roam_unsent_review_people;
COMMIT;
