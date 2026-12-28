-- Rollback of artifacts/api-server/src/migrations/4472_rab_review_one_release_rule.sql.
--
-- It puts back the functions of 4310 and, on a database that carries the earlier design of the reviews, the trigger
-- rb_set_review_deadline and the older count of the stars. With them come the faults that 4472 describes: the review of a
-- disputed or unconfirmed booking is refused, and one approved anonymous review stops every publication. Close Rent a
-- Buddy for the time in between (rent_buddy_enabled off).
--
-- It refuses there while any review policy is on record: with the trigger back, the second review would end the blind
-- period of the first before anybody has looked at it. There is no way back from that point; repair forward instead.
--
-- Not undone: the deadlines and stars that 4472 corrected. They are what the policy says, and right under either text.
-- 4472 knows the earlier design as a whole or not at all, and so does this file.
-- Without the earlier design this only swaps the functions, and the two faults of 4310 that 4472 names come back.
-- Afterwards 4472 can be applied again; it corrects what the earlier design wrote in between.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.rab_set_public_rating(uuid)') IS NULL THEN
    RAISE EXCEPTION '4472 is not installed';
  END IF;
  IF to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NOT NULL AND EXISTS (SELECT FROM public.rab_review_policies) THEN
    RAISE EXCEPTION 'a review policy is on record: the earlier trigger would publish reviews before both are approved. Repair forward';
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
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rb_set_review_deadline()'))<>'c97c40be9727bfd509962dd75677e3cb'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rb_cache_visible_review_rating(uuid)'))<>'2aab172a72d3f4bc403e30e9fde45ac3' THEN
    RAISE EXCEPTION 'the rollback of 4472 did not put the earlier texts back';
  END IF;
END
$post$;
COMMIT;
