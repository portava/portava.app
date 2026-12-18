BEGIN;
-- PROPOSAL, not a migration. No number is claimed; Codex owns numbering. It belongs after 4386.
-- A. A member can always withdraw consent and a booker can always withdraw a request. A guest who withdraws from a
--    submitted party is no longer committed to that outing, and is checked for overlap again before re-approving.
-- B. After a withdrawal from an approved party its places are held for roam_withdrawal_hold_seconds(), then released.
-- C. A block between two members, or the host and a member, ends an unsent coordinator delegation for good.
-- D. The reviewed city panel also issues cards for public outings that have not started.
-- A hold after a withdrawal is state='reconfirm' with the party already on the outing's CURRENT checkpoint. A host
-- move leaves the party on an older checkpoint, so no other path makes that pair. Every existing reader already
-- stops counting 'reconfirm' at its deadline, so release needs no job.
-- Lock order is unchanged: link, stop, outing, then the person's 4059 lock.
SET LOCAL lock_timeout='3s';
LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links, public.blocks IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE item record;
BEGIN
 -- The second digest is the standalone Roam installation, without 4334 (trip action) or 4348 (admission).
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
   THEN RAISE EXCEPTION 'Unexpected installed definition for %',item.signature; END IF;
 END LOOP;
 -- A lapsed row left by an earlier installation is harmless. Only a live one is ambiguous.
 IF EXISTS(SELECT FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id
   WHERE o.active AND p.state='reconfirm' AND p.checkpoint=o.checkpoint AND p.deadline>clock_timestamp())
  THEN RAISE EXCEPTION 'A party already has the state reserved for a withdrawal hold'; END IF;
END $guard$;

-- The one place the length of the hold is set. The owner has not decided it; 600 is the recommended default.
CREATE FUNCTION public.roam_withdrawal_hold_seconds() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 600 $$;

CREATE TABLE public.roam_consent_withdrawals (
 link uuid NOT NULL REFERENCES public.roam_trip_links ON DELETE CASCADE,
 person uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(link,person)
);
CREATE INDEX roam_consent_withdrawals_person ON public.roam_consent_withdrawals(person);
ALTER TABLE public.roam_consent_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_consent_withdrawals FROM PUBLIC,anon,authenticated,service_role;
-- Every new block looks up unsent reviews by person.
CREATE INDEX roam_unsent_review_people ON public.roam_trip_links USING gin(people) WHERE receipt IS NULL AND retired_by_request IS NULL;

CREATE FUNCTION public.roam_person_freed(link_key uuid,who uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.roam_consent_withdrawals w WHERE w.link=link_key AND w.person=who)
$$;

-- Called by roam_trip_action('revoke') BEFORE the consent is removed, with the link and the outing locked.
CREATE FUNCTION public.roam_record_withdrawal(l public.roam_trip_links,o public.roam_occurrences,actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE entry public.roam_parties; t timestamptz:=clock_timestamp(); due timestamptz; fresh boolean; mins integer;
BEGIN
 SELECT * INTO entry FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=l.booker AND p.request_id=l.id;
 IF NOT FOUND OR NOT o.active OR t>=o.ends_at THEN RETURN; END IF;
 IF NOT (entry.state IN ('approved','checked_in') OR (entry.state IN ('pending','waitlisted','held','reconfirm') AND entry.deadline>t)) THEN RETURN; END IF;
 IF actor=l.booker THEN fresh:=actor=ANY(l.consented);
 ELSE INSERT INTO public.roam_consent_withdrawals(link,person) VALUES(l.id,actor) ON CONFLICT DO NOTHING; fresh:=FOUND; END IF;
 -- A pending or waitlisted party holds no places. An unanswered offer already has its own limit.
 IF NOT fresh OR entry.state NOT IN ('approved','reconfirm') THEN RETURN; END IF;
 -- A limit that is already running is never extended.
 due:=least(t+make_interval(secs=>public.roam_withdrawal_hold_seconds()),o.meet_until,o.ends_at,
   CASE WHEN entry.state='reconfirm' THEN entry.deadline END);
 UPDATE public.roam_parties SET state='reconfirm',deadline=due WHERE outing_id=o.id AND booker_id=l.booker;
 mins:=greatest(0,ceil(extract(epoch FROM due-t)/60))::integer;
 -- The notice never says who withdrew. One notice per person and request in a hold length, so nobody can flood the host.
 INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,created_at,metadata)
 SELECT r.who,'plans','roam.party_places_held','normal',
  CASE WHEN mins>0 THEN r.held_title ELSE r.released_title END,
  CASE WHEN mins>0 THEN r.held ELSE r.released END,
  '/roam/outing/'||o.id,'outing',o.id::text,t,jsonb_build_object('outingId',o.id,'requestId',l.id,'heldUntil',due)
 FROM (VALUES
  (l.booker,'Your group''s places are on hold','Your group''s places were released',
   format('Someone in your group withdrew. Your %s places are held for up to %s min, then released unless everyone confirms again.',entry.party,mins),
   format('Someone in your group withdrew, and your %s places were released.',entry.party)),
  (o.host_id,'A group''s places are on hold','A group''s places were released',
   format('Someone in a party of %s withdrew. Their places are held for up to %s min, then released unless the whole party confirms again.',entry.party,mins),
   format('Someone in a party of %s withdrew, and their places were released.',entry.party))
 ) AS r(who,held_title,released_title,held,released)
 WHERE r.who<>actor AND NOT EXISTS(SELECT FROM public.notifications n WHERE n.user_id=r.who
  AND n.created_at>t-make_interval(secs=>public.roam_withdrawal_hold_seconds())
  AND n.event_type='roam.party_places_held' AND n.metadata->>'requestId'=l.id::text);
END $$;
REVOKE ALL ON FUNCTION public.roam_withdrawal_hold_seconds(),public.roam_person_freed(uuid,uuid),
 public.roam_record_withdrawal(public.roam_trip_links,public.roam_occurrences,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE change record; body text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  -- The rollback file repeats this list.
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
  -- Lock competing reviews in id order, as the block and membership triggers do, so a withdrawal cannot deadlock with a block.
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
  -- A missing party review must not hide the actor's own stored result; the app refuses a withdrawal until it is read.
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
  -- Upcoming outings have their own room after the two live cards (2 for a city, 20 when a venue is named).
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
  IF length(body)-length(replace(body,change.old_text,''))<>length(change.old_text)
   THEN RAISE EXCEPTION 'Unexpected text in %',change.signature; END IF;
  EXECUTE replace(body,change.old_text,change.new_text);
 END LOOP;
END $patch$;

-- Closing a hold that already lapsed must not cancel reviews people made after their places were released.
CREATE OR REPLACE TRIGGER roam_retire_alternates AFTER UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed')
  AND NOT (NEW.state='withdrawn' AND OLD.state='reconfirm' AND OLD.deadline<=clock_timestamp()))
 EXECUTE FUNCTION public.roam_release_review_authority();

-- What a person can still withdraw when the ordinary screens no longer show it. No meeting, title or other person.
CREATE FUNCTION public.roam_my_withdrawals(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('kind',x.kind,'id',x.id,'outing',x.outing,
  'checkpoint',x.checkpoint,'startsAt',x.starts_at) ORDER BY x.starts_at,x.id),'[]'::jsonb))
 FROM (SELECT * FROM (
  SELECT 'consent' AS kind,l.id,o.id AS outing,l.checkpoint,o.starts_at
  FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
  WHERE actor=ANY(l.people) AND l.retired_by_request IS NULL AND o.active AND o.ends_at>statement_timestamp()
   AND NOT (l.booker=actor AND l.receipt IS NOT NULL)
   -- A guest can lose the approval (a moved meeting, a changed trip) and still be counted in the party.
   AND (actor=ANY(l.consented) OR (l.receipt IS NOT NULL AND NOT public.roam_person_freed(l.id,actor)))
   AND public.roam_review_open(l,o) AND NOT public.roam_trip_scope(l)
  UNION ALL
  SELECT 'request',p.request_id,o.id,p.checkpoint,o.starts_at
  FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id
  LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
  WHERE p.booker_id=actor AND o.active AND o.ends_at>statement_timestamp()
   AND (p.state IN ('approved','checked_in') OR (p.state IN ('pending','waitlisted','held','reconfirm') AND p.deadline>statement_timestamp()))
   AND (NOT public.roam_can_view(o,actor) OR (l.id IS NOT NULL AND NOT public.roam_trip_scope(l)))
 ) own ORDER BY own.starts_at,own.id LIMIT 50) x
$$;
REVOKE ALL ON FUNCTION public.roam_my_withdrawals(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_my_withdrawals(uuid) TO service_role;

CREATE FUNCTION public.roam_block_ends_delegation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item record;
BEGIN
 -- The link lock settles it against execute: a request already made stays, an unsent permission ends. Rotating the
 -- revision also refuses a first delegation still in transit. Removing the block restores neither.
 FOR item IN SELECT l.id FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
  WHERE l.receipt IS NULL AND l.retired_by_request IS NULL AND l.people && ARRAY[NEW.blocker_id,NEW.blocked_id]
   AND o.active AND o.ends_at>clock_timestamp()
   AND NEW.blocker_id=ANY(l.people||o.host_id) AND NEW.blocked_id=ANY(l.people||o.host_id)
  ORDER BY l.id FOR UPDATE OF l LOOP
  UPDATE public.roam_trip_links SET roster_revision=gen_random_uuid() WHERE id=item.id;
  PERFORM public.roam_fence_delegation(item.id);
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.roam_block_ends_delegation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_block_ends_delegation AFTER INSERT ON public.blocks
 FOR EACH ROW EXECUTE FUNCTION public.roam_block_ends_delegation();

-- Blocks that stand at installation. One that was already removed left no record.
DO $standing$
DECLARE item record;
BEGIN
 FOR item IN SELECT l.id FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
  WHERE l.receipt IS NULL AND l.retired_by_request IS NULL AND o.active AND o.ends_at>clock_timestamp()
   AND EXISTS(SELECT FROM public.blocks b WHERE b.blocker_id=ANY(l.people||o.host_id) AND b.blocked_id=ANY(l.people||o.host_id))
  ORDER BY l.id FOR UPDATE OF l LOOP
  UPDATE public.roam_trip_links SET roster_revision=gen_random_uuid() WHERE id=item.id;
  PERFORM public.roam_fence_delegation(item.id);
 END LOOP;
END $standing$;

-- Members who withdrew before this change. Nothing else would free them or release the places: the app hides the
-- withdrawal button once consent is gone. At the checkpoint the party was admitted on, everyone had approved, so a
-- missing approval is treated as a withdrawal. People removed from the trip are left alone; that decision is open.
DO $earlier$
DECLARE item record; l public.roam_trip_links; o public.roam_occurrences;
BEGIN
 FOR item IN SELECT k.id AS link,k.outing_id AS outing,person FROM public.roam_trip_links k
  JOIN public.trip_plan_items s ON s.id=k.stop_id JOIN public.roam_occurrences x ON x.id=k.outing_id
  JOIN public.roam_parties p ON p.outing_id=k.outing_id AND p.booker_id=k.booker AND p.request_id=k.id AND p.checkpoint=k.checkpoint
  CROSS JOIN LATERAL unnest(k.people) person
  WHERE x.active AND x.ends_at>clock_timestamp() AND NOT person=ANY(k.consented) AND public.trip_reservation_participant(person,s.trip_id)
  ORDER BY k.id,person LOOP
  SELECT * INTO l FROM public.roam_trip_links WHERE id=item.link;
  SELECT * INTO o FROM public.roam_occurrences WHERE id=item.outing;
  l.consented:=l.people;  -- as it stood before that person withdrew
  PERFORM public.roam_record_withdrawal(l,o,item.person);
 END LOOP;
END $earlier$;
COMMIT;
