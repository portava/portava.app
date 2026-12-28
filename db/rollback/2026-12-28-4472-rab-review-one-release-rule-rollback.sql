-- Rollback of artifacts/api-server/src/migrations/4472_rab_review_one_release_rule.sql.
--
-- It puts back the functions of 4210 and 4310 and, on a database that carries the earlier design of the reviews, the trigger
-- rb_set_review_deadline and the older count of the stars. With them come the faults that 4472 describes: the review of a
-- disputed or unconfirmed booking is refused, and one approved anonymous review stops every publication. Close Rent a
-- Buddy for the time in between (rent_buddy_enabled off).
--
-- It refuses there while any review policy is on record: with the trigger back, the second review would end the blind
-- period of the first before anybody has looked at it. There is no way back from that point; repair forward instead. A
-- policy that is being stored at that moment is waited for, at most three seconds, and one that comes later waits until
-- this is done. Nor can a policy be approved there afterwards: a trigger refuses it until 4472 is applied again.
-- It also refuses when a function or the view is no longer the text of 4472: a later migration changed it, undo that one first.
--
-- Not undone: the deadlines and stars that 4472 corrected. They are what the policy says, and right under either text.
-- 4472 knows the earlier design as a whole or not at all, and so does this file.
-- Without the earlier design this only swaps the functions, and the two faults of 4310 that 4472 names come back.
-- Afterwards 4472 can be applied again; it corrects what the earlier design wrote in between.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.rab_review_policies IN SHARE ROW EXCLUSIVE MODE; -- no policy may arrive between the question and the end
DO $guard$
DECLARE known record; installed text; path text := current_setting('search_path');
BEGIN
  IF to_regprocedure('public.rab_set_public_rating(uuid)') IS NULL THEN
    RAISE EXCEPTION '4472 is not installed';
  END IF;
  IF to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NOT NULL AND EXISTS (SELECT FROM public.rab_review_policies) THEN
    RAISE EXCEPTION 'a review policy is on record: the earlier trigger would publish reviews before both are approved. Repair forward';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.rab_refresh_review_release(uuid)',true,'07c669cbdb7f347e8a693ec6a5706a68'),
      ('public.rab_release_due_reviews()',true,'98c96680ce6d7df6af729f9c89a5bd6c'),
      ('public.rab_review_anonymous(public.rent_buddy_reviews)',true,'ce9c761bde3c8338849ec0c8be77e4fe'),
      ('public.rab_review_counts(public.rent_buddy_reviews)',true,'35a6c20c841f50d164ef7173a9472d26'),
      ('public.rab_set_public_rating(uuid)',true,'d7f5d894bb21ac03bee3bc0cc90a4626'),
      ('public.rab_review_right(uuid,uuid)',true,'9b1e3ae810c7d587f655c9e32e15fe76'),
      ('public.rab_hold_review(uuid,uuid,text,text)',true,'bc373dcdde8f6342897c48383df03b5a'),
      ('public.rb_cache_visible_review_rating(uuid)',false,'37c14463c93a65893995f189efbcff08')) v(name,required,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NULL AND NOT known.required THEN CONTINUE; END IF; -- only the earlier design has it
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION '% is not the text of 4472 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
  PERFORM set_config('search_path','pg_catalog',true); -- the view is compared with every name written out
  SELECT md5(pg_get_viewdef(to_regclass('public.rb_visible_review_ratings'))) INTO installed;
  PERFORM set_config('search_path',path,true);
  IF installed<>'ea5369a10c206f51db39529854904d41' THEN
    RAISE EXCEPTION 'public.rb_visible_review_ratings is not the text of 4472 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.rab_refresh_review_release(p_booking uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; paired boolean; cleared_pair boolean; changed integer;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  PERFORM 1 FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR UPDATE;
  SELECT count(DISTINCT role)=2 INTO paired FROM public.rent_buddy_reviews
    WHERE booking_id=p_booking AND rab_served_until IS NOT NULL;
  -- An approval received later may explicitly cover the original service date.
  UPDATE public.rent_buddy_reviews r SET rab_policy_id=p.id,
    blind_until=coalesce(r.rab_served_until+make_interval(secs=>p.delay_seconds),'infinity'::timestamptz)
    FROM public.rab_review_policies p WHERE r.booking_id=p_booking AND r.rab_policy_id IS NULL
    AND p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until;
  SELECT count(DISTINCT r.role)=2 INTO cleared_pair FROM public.rent_buddy_reviews r
    JOIN public.rab_review_policies p ON p.id=r.rab_policy_id
    WHERE r.booking_id=p_booking AND p.version='rab-review-v1.0'
      AND r.rab_served_until IS NOT NULL AND r.moderation_status IN ('approved','auto_approved')
      AND NOT public.rab_review_under_hold(r.id,true);
  WITH eligible AS (
    SELECT r.id,r.moderation_status IN ('approved','auto_approved')
      AND NOT public.rab_review_under_hold(r.id,coalesce(p.version='rab-review-v1.0',false))
      AND CASE WHEN r.rab_served_until IS NULL THEN r.blind_until<=now()
        ELSE p.id IS NOT NULL AND (r.blind_until<=now() OR p.release_on_pair AND
          CASE WHEN p.version='rab-review-v1.0' THEN cleared_pair ELSE paired END) END AS visible
    FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_policies p ON p.id=r.rab_policy_id WHERE r.booking_id=p_booking
  ) UPDATE public.rent_buddy_reviews r SET is_public=coalesce(e.visible,false),
    blind_until=CASE WHEN e.visible THEN least(now(),r.blind_until) ELSE r.blind_until END
    FROM eligible e WHERE r.id=e.id AND r.is_public IS DISTINCT FROM coalesce(e.visible,false);
  SELECT count(*) INTO changed FROM public.rent_buddy_reviews WHERE booking_id=p_booking;
  IF changed>0 THEN
    UPDATE public.rent_buddy_profiles bp SET average_rating=q.avg,review_count=q.n FROM (
      SELECT coalesce(round(avg(rating),2),0) avg,count(*) n FROM public.rent_buddy_reviews r
      JOIN public.rent_buddy_profiles owner ON owner.user_id=r.reviewee_id
      WHERE owner.id=b.buddy_id AND r.role='traveler' AND r.is_public AND r.blind_until<=now()
      AND r.moderation_status IN ('approved','auto_approved')) q WHERE bp.id=b.buddy_id;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.rab_release_due_reviews() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE row record; n integer:=0;
BEGIN
  FOR row IN SELECT b.id FROM public.rent_buddy_bookings b WHERE EXISTS(
    SELECT FROM public.rent_buddy_reviews r WHERE r.booking_id=b.id AND NOT r.is_public AND r.moderation_status IN ('approved','auto_approved')
    AND (r.blind_until<=now() OR r.rab_served_until IS NOT NULL AND r.rab_policy_id IS NULL AND EXISTS(
      SELECT FROM public.rab_review_policies p WHERE p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until))
    AND NOT public.rab_review_under_hold(r.id,EXISTS(SELECT FROM public.rab_review_policies policy WHERE policy.id=r.rab_policy_id AND policy.version='rab-review-v1.0')))
    ORDER BY b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED LOOP
    PERFORM public.rab_refresh_review_release(row.id); n:=n+1;
  END LOOP; RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.rab_review_right(p_actor uuid,p_booking uuid)
RETURNS TABLE(subject_id uuid,direction text,began_at timestamptz,ended_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN p_actor=b.traveler_id THEN bp.user_id ELSE b.traveler_id END,
    CASE WHEN p_actor=b.traveler_id THEN 'traveler' ELSE 'buddy' END, meet.verified_at,coalesce(s.ended_at,b.completed_at)
  FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
  JOIN public.rab_rescue_meetups meet ON meet.offer_id=b.id AND meet.generation=b.rab_generation AND meet.verified_at=b.started_at
  LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id AND s.buddy_id=b.buddy_id AND s.began_at=meet.verified_at
  WHERE b.id=p_booking AND p_actor IN (bp.user_id,b.traveler_id) AND bp.user_id<>b.traveler_id
    AND b.status IN ('completed','completed_pending_traveler_confirmation','disputed')
    AND coalesce(s.ended_at,b.completed_at)>meet.verified_at;
$$;
CREATE OR REPLACE FUNCTION public.rab_hold_review(p_actor uuid,p_review uuid,p_basis text,p_reason text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE booking uuid; held public.rab_review_appeals;
BEGIN
 IF p_actor IS NULL OR p_basis IS NULL OR p_basis NOT IN ('attendance','delivered_segment','eligibility')
    OR nullif(trim(p_reason),'') IS NULL OR length(p_reason)>2000 THEN RAISE EXCEPTION 'invalid_decision'; END IF;
 SELECT b.id INTO STRICT booking FROM public.rent_buddy_reviews r JOIN public.rent_buddy_bookings b ON b.id=r.booking_id
   JOIN public.rab_review_policies p ON p.id=r.rab_policy_id
   WHERE r.id=p_review AND p.version='rab-review-v1.0' FOR UPDATE OF b;
 INSERT INTO public.rab_review_appeals(review_id,appellant,reason,hold_basis)
   VALUES(p_review,p_actor,p_reason,p_basis) ON CONFLICT(review_id,appellant) DO NOTHING;
 SELECT * INTO STRICT held FROM public.rab_review_appeals WHERE review_id=p_review AND appellant=p_actor;
 IF (held.hold_basis,held.reason) IS DISTINCT FROM (p_basis,p_reason) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
 PERFORM public.rab_refresh_review_release(booking);
 RETURN held.id;
END $$;

DO $earlier$
BEGIN
  IF to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $text$CREATE OR REPLACE FUNCTION public.rb_set_review_deadline()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  session_end timestamptz;
  traveler uuid;
  buddy uuid;
  peer_role text;
BEGIN
  SELECT coalesce(b.completed_at, b.booking_date::timestamp AT TIME ZONE 'UTC'), b.traveler_id, p.user_id
    INTO STRICT session_end, traveler, buddy
    FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id
    WHERE b.id=NEW.booking_id AND b.status='completed' FOR UPDATE OF b;
  IF NEW.role='traveler' AND NEW.reviewer_id=traveler AND NEW.reviewee_id=buddy AND traveler<>buddy THEN
    peer_role := 'buddy';
  ELSIF NEW.role='buddy' AND NEW.reviewer_id=buddy AND NEW.reviewee_id=traveler AND traveler<>buddy THEN
    peer_role := 'traveler';
  ELSE
    RAISE EXCEPTION 'Review must belong to the completed booking participants';
  END IF;
  NEW.blind_until := session_end + interval '168 hours';
  UPDATE public.rent_buddy_reviews SET blind_until=least(blind_until,statement_timestamp())
    WHERE booking_id=NEW.booking_id AND reviewer_id=NEW.reviewee_id AND reviewee_id=NEW.reviewer_id AND role=peer_role;
  IF FOUND THEN NEW.blind_until := least(NEW.blind_until,statement_timestamp()); END IF;
  RETURN NEW;
END $function$;$text$;
  EXECUTE $text$CREATE OR REPLACE FUNCTION public.rb_cache_visible_review_rating(recipient uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1 FROM public.rent_buddy_profiles WHERE user_id=recipient FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.rent_buddy_profiles p SET (average_rating, review_count) = (
    SELECT coalesce(max(v.average_rating),0),coalesce(max(v.review_count),0)
    FROM public.rb_visible_review_ratings v WHERE v.reviewee_id=recipient
  ) WHERE p.user_id=recipient;
END $function$;$text$;
  CREATE OR REPLACE VIEW public.rb_visible_review_ratings WITH (security_invoker=true) AS
   SELECT reviewee_id,round(avg(rating),2) AS average_rating,(count(*))::integer AS review_count
     FROM public.rent_buddy_reviews
    WHERE role='traveler' AND moderation_status IN ('approved','auto_approved') AND (is_public OR anonymous_public_id IS NOT NULL)
      AND blind_until<=statement_timestamp()
    GROUP BY reviewee_id;
  CREATE TRIGGER rb_set_review_deadline BEFORE INSERT ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION public.rb_set_review_deadline();
  EXECUTE $text$CREATE OR REPLACE FUNCTION public.rab_policy_waits_for_4472() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
BEGIN RAISE EXCEPTION '4472 has to be applied again before a review policy is approved: the earlier trigger would publish reviews too early'; END $function$;$text$;
  REVOKE ALL ON FUNCTION public.rab_policy_waits_for_4472() FROM PUBLIC,anon,authenticated;
  CREATE TRIGGER rab_policy_waits_for_4472 BEFORE INSERT OR UPDATE ON public.rab_review_policies FOR EACH ROW EXECUTE FUNCTION public.rab_policy_waits_for_4472();
END
$earlier$;
DROP INDEX public.rab_reviews_subject;
DROP FUNCTION public.rab_set_public_rating(uuid);
DROP FUNCTION public.rab_review_counts(public.rent_buddy_reviews);
DROP FUNCTION public.rab_review_anonymous(public.rent_buddy_reviews);

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4472_rab_review_one_release_rule.sql';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_refresh_review_release(uuid)'::regprocedure)<>'e9eebb602acd8f15996760a011ab7808'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_release_due_reviews()'::regprocedure)<>'2a5d1772b69bb74d140379bf05313c9d'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_review_right(uuid,uuid)'::regprocedure)<>'17ee4ebf263616850d8e501555f24802'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_hold_review(uuid,uuid,text,text)'::regprocedure)<>'19099202cd5f9453f5ce1ded95f8a30a'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rb_set_review_deadline()'))<>'c97c40be9727bfd509962dd75677e3cb'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rb_cache_visible_review_rating(uuid)'))<>'2aab172a72d3f4bc403e30e9fde45ac3' THEN
    RAISE EXCEPTION 'the rollback of 4472 did not put the earlier texts back';
  END IF;
END
$post$;
COMMIT;
