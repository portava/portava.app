-- An earlier design of the Buddy reviews that a database may carry beside 4210: anonymous reviews, a deadline and a rating
-- kept by triggers. For src/test/db/rabReviewOneReleaseRule.db.test.ts, which shows what the two do together and that 4472
-- reconciles them. Its scheduled job is left out: the scheduler runs in one database of a server only, so the suite runs the
-- statement of the job itself.
ALTER TABLE public.rent_buddy_reviews ADD COLUMN anonymous_public_id uuid, ADD CONSTRAINT rb_anonymous_review_private_row CHECK (anonymous_public_id IS NULL OR NOT is_public);
CREATE UNIQUE INDEX rb_anonymous_public_id_idx ON public.rent_buddy_reviews (anonymous_public_id) WHERE anonymous_public_id IS NOT NULL;
CREATE POLICY rb_anonymous_review_read ON public.rent_buddy_reviews AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (anonymous_public_id IS NULL OR reviewer_id = (SELECT auth.uid()));
ALTER TABLE public.rent_buddy_reviews ADD COLUMN rating_release_pending boolean NOT NULL DEFAULT false;
CREATE INDEX rb_rating_deadlines ON public.rent_buddy_reviews (blind_until) WHERE rating_release_pending;
CREATE VIEW public.rb_visible_review_ratings WITH (security_invoker=true) AS
 SELECT reviewee_id,
    round(avg(rating), 2) AS average_rating,
    (count(*))::integer AS review_count
   FROM rent_buddy_reviews
  WHERE ((role = 'traveler'::text) AND (moderation_status = ANY (ARRAY['approved'::text, 'auto_approved'::text])) AND (is_public OR (anonymous_public_id IS NOT NULL)) AND (blind_until <= statement_timestamp()))
  GROUP BY reviewee_id;
REVOKE ALL ON public.rb_visible_review_ratings FROM PUBLIC, anon, authenticated; GRANT ALL ON public.rb_visible_review_ratings TO service_role;
CREATE OR REPLACE FUNCTION public.rb_cache_visible_review_rating(recipient uuid)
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
END $function$;
CREATE OR REPLACE FUNCTION public.rb_mark_review_rating_deadline()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  NEW.rating_release_pending := NEW.role='traveler' AND NEW.moderation_status IN ('approved','auto_approved')
    AND (NEW.is_public OR NEW.anonymous_public_id IS NOT NULL) AND coalesce(NEW.blind_until > statement_timestamp(),false);
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.rb_review_rating_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.role='traveler' AND OLD.moderation_status IN ('approved','auto_approved') THEN
    PERFORM public.rb_cache_visible_review_rating(OLD.reviewee_id);
    IF TG_OP='DELETE' OR NEW.reviewee_id=OLD.reviewee_id THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.role='traveler' AND NEW.moderation_status IN ('approved','auto_approved') THEN
    PERFORM public.rb_cache_visible_review_rating(NEW.reviewee_id);
  END IF;
  RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.rb_set_review_deadline()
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
END $function$;
CREATE TRIGGER rb_set_review_deadline BEFORE INSERT ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION rb_set_review_deadline();
CREATE TRIGGER rb_track_review_rating BEFORE INSERT OR UPDATE ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION rb_mark_review_rating_deadline();
CREATE TRIGGER rb_update_public_rating AFTER INSERT OR DELETE OR UPDATE ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION rb_review_rating_changed();
REVOKE ALL ON FUNCTION public.rb_cache_visible_review_rating(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rb_cache_visible_review_rating(uuid) TO service_role;
