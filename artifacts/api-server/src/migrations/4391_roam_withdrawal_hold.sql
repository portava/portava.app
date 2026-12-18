BEGIN;
-- Roam: withdrawing, places held after a withdrawal, and blocks. Runs after 4390. Asking to join before the start is 4388.
-- A. A member can always withdraw consent and a booker can always withdraw a request. A guest who withdraws from a
--    submitted party is no longer committed to that outing, and is checked for overlap again before re-approving.
-- B. After a withdrawal from an approved party its places are held for roam_withdrawal_hold_seconds(), then released.
-- C. A block that keeps a member out of the outing ends an unsent coordinator delegation for good: between two members,
--    or between a member and the host or, for a shared moment, the moment's owner.
--    While the block stands nobody can send the request, not even a booker whose own submission was already waiting.
-- The saved calendar (4389) says confirmed only while check-in and the trip review accept the whole party.
-- A hold after a withdrawal is state='reconfirm' with the party already on the outing's CURRENT checkpoint. A host
-- move leaves the party on an older checkpoint, so no other path makes that pair. Every existing reader already
-- stops counting 'reconfirm' at its deadline, so release needs no job.
-- Locks keep the earlier order: link, stop, outing, then the person's 4059 lock. Withdrawing consent holds its own link
-- and the outing, so it must not wait for another review or for the stop's 4330 lock. It records the reviews it ends in
-- roam_review_endings. roam_trip_scope honours that record at once, and the review's own lock holder stores it later.
SET LOCAL lock_timeout='3s';
LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links, public.blocks IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE item record;
BEGIN
 -- The second digest is the same owner in a standalone Roam installation: trip_action and coordinate without 4334,
 -- admission_command without 4348. The other owners are the same in both.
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
  ('public.roam_trip_scope(public.roam_trip_links)',false,'845c162dda4b6e42228c40e2f193ed713560046e49068ba61304f8d04ccf964b',NULL)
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

-- Reviews a withdrawal ended, and the request that ended them. No foreign key and no unique key: either could make a
-- withdrawal wait for a session that holds one of those reviews. A review that was sent in the meantime ignores its record.
CREATE TABLE public.roam_review_endings (review uuid NOT NULL,ended_by uuid NOT NULL);
CREATE INDEX roam_review_endings_review ON public.roam_review_endings(review);
CREATE INDEX roam_review_endings_ended_by ON public.roam_review_endings(ended_by);
ALTER TABLE public.roam_review_endings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_review_endings FROM PUBLIC,anon,authenticated,service_role;
-- Stores those endings on the reviews themselves, under each review's own lock, and removes the records.
CREATE FUNCTION public.roam_store_review_endings(reviews uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF coalesce(cardinality(reviews),0)=0 THEN RETURN; END IF;
 PERFORM 1 FROM public.roam_trip_links l WHERE l.id=ANY(reviews) ORDER BY l.id FOR NO KEY UPDATE;
 WITH gone AS (DELETE FROM public.roam_review_endings e WHERE e.review=ANY(reviews) RETURNING e.review,e.ended_by)
 UPDATE public.roam_trip_links l SET retired_by_request=gone.ended_by FROM gone
  WHERE l.id=gone.review AND l.receipt IS NULL AND l.retired_by_request IS NULL;
END $$;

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
 -- The release starts here and may end with nobody acting. Reviews approved before it end now, as they do when a
 -- booker withdraws. Reviews made from now on survive the lapse. The same reviews as in roam_retire_competing_reviews,
 -- but only recorded: this call must not wait for them. None of them can be sent meanwhile, because whoever ties it to
 -- this party is still counted in it.
 IF l.receipt IS NOT NULL AND (entry.state='approved' OR entry.checkpoint<>o.checkpoint) THEN
  INSERT INTO public.roam_review_endings(review,ended_by)
  SELECT candidate.id,l.id FROM public.roam_trip_links candidate JOIN public.roam_occurrences alternate ON alternate.id=candidate.outing_id
  WHERE candidate.stop_id=l.stop_id AND candidate.id<>l.id AND candidate.receipt IS NULL AND candidate.retired_by_request IS NULL
   AND candidate.people && ARRAY(SELECT person FROM unnest(l.people) person WHERE NOT public.roam_person_freed(l.id,person))
   AND alternate.starts_at<o.ends_at AND o.starts_at<alternate.ends_at
   AND NOT EXISTS(SELECT FROM public.roam_review_endings e WHERE e.review=candidate.id);
 END IF;
 mins:=greatest(0,ceil(extract(epoch FROM due-t)/60))::integer;
 -- The notice never says who withdrew. There is one per person and request in a hold length, so nobody can flood
 -- the host; a new limit renews it. An account row that is locked is skipped: a notice must not stop a withdrawal.
 -- It is a row in the app's own list and no push. Somebody who turned those off gets none, as in roam_inbox_delivery.
 WITH told AS (
  SELECT r.who,CASE WHEN mins>0 THEN r.held_title ELSE r.released_title END AS title,CASE WHEN mins>0 THEN r.held ELSE r.released END AS body
  FROM (VALUES
   (l.booker,'Your group''s places are on hold','Your group''s places were released',
    format('Someone in your group withdrew. Your %s places are held for up to %s min, then released unless everyone confirms again.',entry.party,mins),
    format('Someone in your group withdrew, and your %s places were released.',entry.party)),
   (o.host_id,'A group''s places are on hold','A group''s places were released',
    format('Someone in a party of %s withdrew. Their places are held for up to %s min, then released unless the whole party confirms again.',entry.party,mins),
    format('Someone in a party of %s withdrew, and their places were released.',entry.party))
  ) AS r(who,held_title,released_title,held,released)
  CROSS JOIN LATERAL (SELECT FROM public.profiles account WHERE account.id=r.who FOR KEY SHARE SKIP LOCKED) present
  WHERE r.who<>actor
   AND NOT EXISTS(SELECT FROM public.notification_preferences s WHERE s.user_id=r.who AND NOT s.in_app_enabled)
   AND NOT EXISTS(SELECT FROM public.notification_category_preferences s WHERE s.user_id=r.who AND s.category='plans' AND NOT s.in_app_enabled)
 ), earlier AS (
  SELECT n.id,told.title,told.body FROM told JOIN public.notifications n ON n.user_id=told.who
   AND n.created_at>t-make_interval(secs=>public.roam_withdrawal_hold_seconds())
   AND n.event_type='roam.party_places_held' AND n.metadata->>'requestId'=l.id::text
   AND (n.metadata->>'heldUntil')::timestamptz IS DISTINCT FROM due
  FOR NO KEY UPDATE OF n SKIP LOCKED
 ), renewed AS (
  UPDATE public.notifications n SET title=earlier.title,body=earlier.body,created_at=t,read_at=NULL,dismissed_at=NULL,
    metadata=n.metadata||jsonb_build_object('heldUntil',due)
  FROM earlier WHERE n.id=earlier.id
 )
 INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,created_at,metadata)
 SELECT told.who,'plans','roam.party_places_held','normal',told.title,told.body,
  '/roam/outing/'||o.id,'outing',o.id::text,t,jsonb_build_object('outingId',o.id,'requestId',l.id,'heldUntil',due)
 FROM told WHERE NOT EXISTS(SELECT FROM public.notifications n WHERE n.user_id=told.who
  AND n.created_at>t-make_interval(secs=>public.roam_withdrawal_hold_seconds())
  AND n.event_type='roam.party_places_held' AND n.metadata->>'requestId'=l.id::text);
END $$;
-- A party that is approved again no longer needs its notice. One that closes stores the endings it caused, which a
-- paired replacement looks for. The name sorts after roam_retire_alternates, so the stop's 4330 lock still comes first.
CREATE FUNCTION public.roam_settle_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.state='approved' THEN
  UPDATE public.notifications SET dismissed_at=clock_timestamp() WHERE id IN (SELECT n.id FROM public.notifications n
   WHERE n.user_id IN (NEW.booker_id,(SELECT host_id FROM public.roam_occurrences WHERE id=NEW.outing_id))
    AND n.event_type='roam.party_places_held' AND n.metadata->>'requestId'=NEW.request_id::text AND n.dismissed_at IS NULL
   FOR NO KEY UPDATE SKIP LOCKED);
 ELSE
  PERFORM public.roam_store_review_endings(ARRAY(SELECT e.review FROM public.roam_review_endings e WHERE e.ended_by=OLD.request_id));
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER roam_settle_withdrawal AFTER UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN ((OLD.state='reconfirm' AND NEW.state='approved')
  OR (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed')))
 EXECUTE FUNCTION public.roam_settle_withdrawal();
REVOKE ALL ON FUNCTION public.roam_withdrawal_hold_seconds(),public.roam_person_freed(uuid,uuid),
 public.roam_store_review_endings(uuid[]),public.roam_settle_withdrawal(),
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
  -- Lock competing reviews in id order, as the membership trigger does. Someone who was freed no longer ties their own
  -- newer review to the old party.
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
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;$a$,
   $b$authorized:=public.roam_trip_scope(l);
 IF NOT authorized AND (op IS DISTINCT FROM 'revoke' OR l.retired_by_request IS NOT NULL) THEN RETURN '{"error":"not_found"}'; END IF;$b$),
  ('public.roam_trip_action(uuid,uuid,text,jsonb)',
   $a$UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;$a$,
   $b$IF public.roam_person_freed(l.id,actor) THEN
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
  -- A missing party review must not hide the actor's own stored result; the app refuses a withdrawal until it is read.
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',
   $a$IF authorized IS NOT NULL THEN RETURN authorized; END IF;$a$,
   $b$IF authorized IS NOT NULL AND authorized->>'error' IS DISTINCT FROM 'party_review_required' THEN RETURN authorized; END IF;$b$),
  ('public.roam_resolve_interruption(uuid,uuid,uuid)',
   $a$detail:=public.roam_read_admission(o.id,p_actor,NULL);$a$,
   $b$IF NOT public.roam_can_view(o,p_actor) THEN RETURN jsonb_build_object('receipt',saved.outcome,'current',NULL::jsonb); END IF;
 detail:=public.roam_read_admission(o.id,p_actor,NULL);$b$),
  -- A block only records which unsent reviews it ends. The coordinator applies that here, under the review's own lock.
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',
   $a$IF op='undelegate' AND actor=l.booker THEN$a$,
   $b$DELETE FROM public.roam_block_endings WHERE link=l.id;
 IF FOUND AND l.receipt IS NULL THEN
  UPDATE public.roam_trip_links SET roster_revision=gen_random_uuid() WHERE id=l.id RETURNING * INTO l;
  PERFORM public.roam_fence_delegation(l.id);
 ELSIF FOUND AND op='review' THEN
  -- A submission proves its permission through this read before it commits.
  RETURN '{"error":"party_review_required"}';
 END IF;
 IF op='undelegate' AND actor=l.booker THEN$b$),
  ('public.roam_coordinate(uuid,uuid,text,jsonb)',
   $a$-- reserve and execute can wait again inside the native owner, including on$a$,
   $b$-- A block stored while this call waited ends the permission too, even if it has already been removed.
 IF op='execute' AND l.receipt IS NULL AND EXISTS(SELECT FROM public.roam_block_endings WHERE link=l.id) THEN RAISE SQLSTATE 'R4323'; END IF;
 -- reserve and execute can wait again inside the native owner, including on$b$),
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
   $b$WHEN entry.party<>qty THEN 'party_mismatch' WHEN entry.state='reconfirm' THEN 'approved' ELSE entry.state END$b$)
 ) AS edits(signature,old_text,new_text) LOOP
  body:=pg_get_functiondef(change.signature::regprocedure);
  IF length(body)-length(replace(body,change.old_text,''))<>length(change.old_text)
   THEN RAISE EXCEPTION 'Unexpected text in %',change.signature; END IF;
  EXECUTE replace(body,change.old_text,change.new_text);
 END LOOP;
END $patch$;

-- Closing a hold that already lapsed, by the booker or the host, must not cancel reviews people made after their places were released.
CREATE OR REPLACE TRIGGER roam_retire_alternates AFTER UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed')
  AND NOT (OLD.state='reconfirm' AND OLD.deadline<=clock_timestamp()))
 EXECUTE FUNCTION public.roam_release_review_authority();

-- What a person can still withdraw when the ordinary screens no longer show it. No meeting, title or other person.
CREATE FUNCTION public.roam_my_withdrawals(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('kind',x.kind,'id',x.id,'outing',x.outing,
  'checkpoint',x.checkpoint,'startsAt',x.starts_at) ORDER BY x.starts_at,x.id),'[]'::jsonb))
 FROM (SELECT * FROM (
  SELECT 'consent' AS kind,l.id,o.id AS outing,l.checkpoint,o.starts_at
  FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
  WHERE actor=ANY(l.people) AND l.retired_by_request IS NULL
   AND (l.receipt IS NOT NULL OR NOT EXISTS(SELECT FROM public.roam_review_endings e WHERE e.review=l.id)) AND o.active AND o.ends_at>statement_timestamp()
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

-- A block must never wait for a booking or fail because of one. So it only records the unsent reviews it ends, and takes
-- no lock on a review, an outing or an account. No foreign key: checking it would wait for the review. Removing the
-- block does not remove the record. A request already made stays.
CREATE TABLE public.roam_block_endings (link uuid NOT NULL);
CREATE INDEX roam_block_endings_link ON public.roam_block_endings(link);
ALTER TABLE public.roam_block_endings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_block_endings FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_block_ends_delegation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.roam_block_endings(link)
 SELECT l.id FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
  -- A manager can host an outing in somebody else's moment. A block with its owner closes the outing just the same.
  LEFT JOIN public.shared_moments moment ON moment.id=o.moment_id
  -- One waiting record per review is enough. A record the coordinator is removing now is locked, skipped, and written again.
  LEFT JOIN LATERAL (SELECT true AS kept FROM public.roam_block_endings e WHERE e.link=l.id LIMIT 1 FOR KEY SHARE SKIP LOCKED) known ON true
  WHERE l.receipt IS NULL AND l.retired_by_request IS NULL AND l.people && ARRAY[NEW.blocker_id,NEW.blocked_id]
   AND o.active AND o.ends_at>clock_timestamp()
   AND NEW.blocker_id=ANY(l.people||o.host_id||moment.owner_id) AND NEW.blocked_id=ANY(l.people||o.host_id||moment.owner_id)
   AND known.kept IS NULL;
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
  LEFT JOIN public.shared_moments moment ON moment.id=o.moment_id
  WHERE l.receipt IS NULL AND l.retired_by_request IS NULL AND o.active AND o.ends_at>clock_timestamp()
   AND EXISTS(SELECT FROM public.blocks b WHERE l.people && ARRAY[b.blocker_id,b.blocked_id]
    AND b.blocker_id=ANY(l.people||o.host_id||moment.owner_id) AND b.blocked_id=ANY(l.people||o.host_id||moment.owner_id))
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
