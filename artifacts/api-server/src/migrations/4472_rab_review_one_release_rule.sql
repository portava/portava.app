-- One rule decides who may review a Buddy booking, when a review becomes readable and what a Buddy's stars are.
-- Tested by src/test/db/rabReviewOneReleaseRule.db.test.ts. Applied nowhere.
--
-- A database may also carry an earlier design of the reviews: a trigger rb_set_review_deadline, anonymous reviews
-- (rent_buddy_reviews.anonymous_public_id) and a rating that is kept by triggers. No file here makes those. Beside 4210 and
-- 4310 they contradict each other in four ways:
--
--   1  rb_set_review_deadline runs after rab_bind_review and wants status 'completed'. The review of a disputed booking, or
--      of one that waits for the traveler, was offered to both people and refused with P0002.
--   2  It also ends the blind period of both reviews when the second one arrives. Under a policy that waits for both to be
--      approved, the first was then published while the second still waited for moderation.
--   3  rab_refresh_review_release published every approved review through is_public. An anonymous one may never have that
--      (rb_anonymous_review_private_row), so one of them made rab_release_due_reviews fail for every other booking.
--   4  The refresh counted the stars without the anonymous reviews, the triggers counted them with.
--
-- Two faults of 4310 go as well, on every database. The stars were counted with the time at which a transaction began, so
-- a decision that had begun earlier and ended later left out a review that had come out in between. And an approved review
-- with an open objection from before the policy was never found by the worker, although an objection hides nothing.
--
-- And two answers that were wrong, on every database. A session that was disputed while it ran has no end on record, because
-- the two may still be together, so nobody could review it, not even after the decision: the moment of the dispute is now the
-- end of what is proven, as it is for a booking in a plan (4406). And a hold that had been decided was answered as if it
-- held the review again: that is a conflict now. One administrator holds a review once; another one can, or reject it.
--
-- What rb_set_review_deadline did, and what does it from here:
--   who may write, and in which role     rab_bind_review (4210), for each status with a verified served segment
--   the lock on the booking              rab_bind_review
--   the deadline, 168 hours after it     rab_bind_review, from the approved policy; without a policy nothing is published
--   the early end when both have written the policy: rab-review-v1.0 waits until both are approved (4310)
--
-- Anonymous reviews keep what they had: the text and its author stay private, the stars count. Their deadline is still
-- watched by rating_release_pending and its job. A review under a hold counts nowhere, also an anonymous one.
--
-- Apply it before the server that asks rab_review_right by itself: only the database ends the refusals of 1.
--
-- Rows: a deadline that the trigger had moved forward goes back to the one of the policy. A review that was published
-- before its time that way is withheld again until it is due, unless the decisions on record allow the early end. A decision
-- that was never recorded cannot be seen if a later one hides it. A trust credit that was given stays, and is not given twice.
-- A review from before 4210 keeps its deadline. The stars of a Buddy with anonymous reviews are counted again.
-- On a database without the earlier design no row changes. Safe to run again.
-- Rollback: db/rollback/2026-12-28-4472-rab-review-one-release-rule-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  installed text;
  there integer;
  path text := current_setting('search_path');
  again boolean := to_regprocedure('public.rab_set_public_rating(uuid)') IS NOT NULL;
BEGIN
  IF to_regclass('public.rab_review_effects') IS NULL OR to_regprocedure('public.rab_review_under_hold(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4472): install 4210, 4310 and 4380 first';
  END IF;
  PERFORM set_config('search_path','pg_catalog',true); -- the definitions below are compared with every name written out
  -- Nothing is replaced, removed or relied on that is not the text this file was written for.
  FOR known IN SELECT * FROM (VALUES
      ('public.rab_refresh_review_release(uuid)',true,ARRAY['e9eebb602acd8f15996760a011ab7808','07c669cbdb7f347e8a693ec6a5706a68']),
      ('public.rab_release_due_reviews()',true,ARRAY['2a5d1772b69bb74d140379bf05313c9d','98c96680ce6d7df6af729f9c89a5bd6c']),
      ('public.rab_bind_review()',true,ARRAY['4338da2756d5af66a8cb7eb5737455ef']),
      ('public.rab_review_right(uuid,uuid)',true,ARRAY['17ee4ebf263616850d8e501555f24802','9b1e3ae810c7d587f655c9e32e15fe76']),
      ('public.rab_review_changed()',true,ARRAY['97eab0863b7fc50cc2851935ac6b71eb']),
      ('public.rab_review_under_hold(uuid,boolean)',true,ARRAY['e3652353db709251458b3fee901c70d5']),
      ('public.rab_hold_review(uuid,uuid,text,text)',true,ARRAY['19099202cd5f9453f5ce1ded95f8a30a','bc373dcdde8f6342897c48383df03b5a']),
      ('public.rab_appeal_review(uuid,uuid,text)',true,ARRAY['b71f745de1451b3e25ea338ea3b7b3da']),
      ('public.rab_decide_review_appeal(uuid,uuid,boolean,text)',true,ARRAY['dc30007ae2f0d6be1e86ccc67e5c0f61']),
      ('public.rab_review_effect_eligible(public.rent_buddy_reviews)',true,ARRAY['08403d044ae7440bf78048ecbafeb856']),
      ('public.rb_set_review_deadline()',false,ARRAY['c97c40be9727bfd509962dd75677e3cb']),
      ('public.rb_mark_review_rating_deadline()',false,ARRAY['6518e6b83c1de5ebaa8c7d86c7e65018']),
      ('public.rb_review_rating_changed()',false,ARRAY['bf08dd2da0035235651672aed234570e']),
      ('public.rb_cache_visible_review_rating(uuid)',false,ARRAY['2aab172a72d3f4bc403e30e9fde45ac3','37c14463c93a65893995f189efbcff08'])) v(name,required,texts) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NULL AND NOT known.required THEN CONTINUE; END IF;
    IF installed IS NULL OR installed<>ALL(known.texts) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4472): % is not a text this file knows (found %)',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
  SELECT string_agg(tgname||' '||tgenabled::text||' '||md5(pg_get_triggerdef(oid)),', ' ORDER BY tgname) INTO installed FROM pg_trigger
    WHERE tgrelid='public.rent_buddy_reviews'::regclass AND NOT tgisinternal AND tgname IN ('rab_bind_review','rab_review_changed');
  IF installed IS DISTINCT FROM 'rab_bind_review O 376c2a2b8ba3806913cb57d0930188e6, rab_review_changed O 5b1dcdbf3e940a6cf121fdeb593f50f3' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4472): the triggers of 4210 are not as it made them (%)',coalesce(installed,'none');
  END IF;
  -- The earlier design is there as a whole or not at all: this file and its rollback know no other state.
  SELECT (SELECT count(*) FROM pg_attribute WHERE attrelid='public.rent_buddy_reviews'::regclass AND attname IN ('anonymous_public_id','rating_release_pending') AND NOT attisdropped)
    +(SELECT count(*) FROM pg_trigger WHERE tgrelid='public.rent_buddy_reviews'::regclass AND tgenabled='O' AND (tgname,md5(pg_get_triggerdef(oid))) IN
      (('rb_track_review_rating','7d71f65b99bf71710c0e68ce008fd95c'),('rb_update_public_rating','5381ee5a63f52a62b300e32d6d15ceee'),('rb_set_review_deadline','905a8c55c93ada0ebb64bd0b7b041226')))
    +(SELECT count(*) FROM pg_class WHERE oid=to_regclass('public.rb_visible_review_ratings') AND relkind='v' AND md5(pg_get_viewdef(oid)) IN ('99217360066ba4599964a4f4e9709b4c','ea5369a10c206f51db39529854904d41'))
    +(SELECT count(*) FROM pg_constraint WHERE conrelid='public.rent_buddy_reviews'::regclass AND conname='rb_anonymous_review_private_row' AND convalidated AND md5(pg_get_constraintdef(oid))='469272143e425c878fa3533171e0a85b')
    +(SELECT count(*) FROM pg_policy WHERE polrelid='public.rent_buddy_reviews'::regclass AND polname='rb_anonymous_review_read' AND NOT polpermissive AND polcmd='r')
    +(to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NOT NULL)::int
    +(to_regprocedure('public.rb_mark_review_rating_deadline()') IS NOT NULL)::int
    +(to_regprocedure('public.rb_review_rating_changed()') IS NOT NULL)::int
    +(to_regprocedure('public.rb_set_review_deadline()') IS NOT NULL)::int INTO there;
  IF there<>ALL(CASE WHEN again THEN ARRAY[0,10] ELSE ARRAY[0,12] END) OR there=0 AND to_regclass('public.rb_visible_review_ratings') IS NOT NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4472): the earlier design of the reviews is incomplete or changed (% of 12 known parts)',there;
  END IF;
  PERFORM set_config('search_path',path,true);
END
$guard$;
LOCK TABLE public.rent_buddy_reviews IN ACCESS EXCLUSIVE MODE;
-- The index of the published reviews does not hold the anonymous ones.
CREATE INDEX IF NOT EXISTS rab_reviews_subject ON public.rent_buddy_reviews (reviewee_id) WHERE role='traveler';

-- The column may be missing, so it is read by name.
CREATE OR REPLACE FUNCTION public.rab_review_anonymous(r public.rent_buddy_reviews) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT to_jsonb(r)->>'anonymous_public_id' IS NOT NULL $$;

-- Whether a review's stars count: approved, past its blind period, under no hold, and published or anonymous. By the clock:
-- who counts holds the profile, so everything that is out by then came out before this moment, whoever began first.
CREATE OR REPLACE FUNCTION public.rab_review_counts(r public.rent_buddy_reviews) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(r.moderation_status IN ('approved','auto_approved') AND r.blind_until<=clock_timestamp()
    AND (r.is_public OR public.rab_review_anonymous(r))
    AND NOT public.rab_review_under_hold(r.id,EXISTS(SELECT FROM public.rab_review_policies p
      WHERE p.id=r.rab_policy_id AND p.version='rab-review-v1.0')),false)
$$;

CREATE OR REPLACE FUNCTION public.rab_set_public_rating(p_user uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.rent_buddy_profiles WHERE user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.rent_buddy_profiles bp SET average_rating=q.avg,review_count=q.n FROM (
    SELECT coalesce(round(avg(r.rating),2),0) avg,count(*) n FROM public.rent_buddy_reviews r
    WHERE r.reviewee_id=p_user AND r.role='traveler' AND public.rab_review_counts(r)) q WHERE bp.user_id=p_user;
END $$;

CREATE OR REPLACE FUNCTION public.rab_refresh_review_release(p_booking uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; owner uuid; paired boolean; cleared_pair boolean;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT user_id INTO owner FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR UPDATE;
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
    SELECT r.id,public.rab_review_anonymous(r) AS anonymous,coalesce(r.moderation_status IN ('approved','auto_approved')
      AND NOT public.rab_review_under_hold(r.id,coalesce(p.version='rab-review-v1.0',false))
      AND CASE WHEN r.rab_served_until IS NULL THEN r.blind_until<=now()
        ELSE p.id IS NOT NULL AND (r.blind_until<=now() OR p.release_on_pair AND
          CASE WHEN p.version='rab-review-v1.0' THEN cleared_pair ELSE paired END) END,false) AS visible
    FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_policies p ON p.id=r.rab_policy_id WHERE r.booking_id=p_booking
  ) UPDATE public.rent_buddy_reviews r SET is_public=e.visible AND NOT e.anonymous,
    blind_until=CASE WHEN e.visible THEN least(now(),r.blind_until) ELSE r.blind_until END
    FROM eligible e WHERE r.id=e.id AND (r.is_public IS DISTINCT FROM (e.visible AND NOT e.anonymous)
      OR e.anonymous AND e.visible AND r.blind_until>now());
  IF EXISTS(SELECT FROM public.rent_buddy_reviews WHERE booking_id=p_booking) THEN PERFORM public.rab_set_public_rating(owner); END IF;
END $$;

-- Who may review, and from when to when the service is proven. The offer and rab_bind_review both ask this.
CREATE OR REPLACE FUNCTION public.rab_review_right(p_actor uuid,p_booking uuid)
RETURNS TABLE(subject_id uuid,direction text,began_at timestamptz,ended_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN p_actor=b.traveler_id THEN bp.user_id ELSE b.traveler_id END,
    CASE WHEN p_actor=b.traveler_id THEN 'traveler' ELSE 'buddy' END, meet.verified_at,served.until
  FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
  JOIN public.rab_rescue_meetups meet ON meet.offer_id=b.id AND meet.generation=b.rab_generation AND meet.verified_at=b.started_at
  LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id AND s.buddy_id=b.buddy_id AND s.began_at=meet.verified_at
  CROSS JOIN LATERAL (SELECT coalesce(s.ended_at,b.completed_at,(SELECT min(d.created_at) FROM public.rent_buddy_disputes d
    WHERE d.booking_id=b.id AND d.created_at>meet.verified_at)) AS until) served
  WHERE b.id=p_booking AND p_actor IN (bp.user_id,b.traveler_id) AND bp.user_id<>b.traveler_id
    AND b.status IN ('completed','completed_pending_traveler_confirmation','disputed')
    AND served.until>meet.verified_at;
$$;

-- A hold that somebody has decided holds nothing: the same request again is no success.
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
 IF held.decided_at IS NOT NULL OR (held.hold_basis,held.reason) IS DISTINCT FROM (p_basis,p_reason) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
 PERFORM public.rab_refresh_review_release(booking);
 RETURN held.id;
END $$;

-- An anonymous review has nothing to publish, and one without a policy is not due: neither may hold a place in the queue.
-- Who decides about a review holds its row and then wants the booking, so the worker does not wait for a row: the booking
-- stays due for the next run. Buddies come in one order, or two workers could wait for each other.
-- A review without a policy is asked about by the one that covers its service, because its holds follow that one.
CREATE OR REPLACE FUNCTION public.rab_release_due_reviews() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE row record; n integer:=0;
BEGIN
  FOR row IN SELECT b.id FROM public.rent_buddy_bookings b WHERE EXISTS(
    SELECT FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_policies p ON CASE WHEN r.rab_policy_id IS NOT NULL THEN p.id=r.rab_policy_id
      ELSE p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until END
    WHERE r.booking_id=b.id AND NOT r.is_public AND r.moderation_status IN ('approved','auto_approved')
    AND (r.blind_until<=now() AND (r.rab_served_until IS NULL OR r.rab_policy_id IS NOT NULL) AND NOT public.rab_review_anonymous(r)
      OR r.rab_served_until IS NOT NULL AND r.rab_policy_id IS NULL AND p.id IS NOT NULL)
    AND NOT public.rab_review_under_hold(r.id,coalesce(p.version='rab-review-v1.0',false)))
    ORDER BY b.buddy_id,b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED LOOP
    CONTINUE WHEN (SELECT count(*) FROM (SELECT FROM public.rent_buddy_reviews r WHERE r.booking_id=row.id FOR UPDATE SKIP LOCKED) free)
      <(SELECT count(*) FROM public.rent_buddy_reviews r WHERE r.booking_id=row.id);
    PERFORM public.rab_refresh_review_release(row.id); n:=n+1;
  END LOOP; RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.rab_review_anonymous(public.rent_buddy_reviews),public.rab_review_counts(public.rent_buddy_reviews),
  public.rab_set_public_rating(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_review_anonymous(public.rent_buddy_reviews),public.rab_review_counts(public.rent_buddy_reviews),
  public.rab_set_public_rating(uuid) TO service_role;

-- The earlier design, where it is.
DO $earlier$
BEGIN
  IF to_regclass('public.rb_visible_review_ratings') IS NOT NULL THEN
    CREATE OR REPLACE VIEW public.rb_visible_review_ratings WITH (security_invoker=true) AS
      SELECT r.reviewee_id,round(avg(r.rating),2) AS average_rating,count(*)::integer AS review_count
      FROM public.rent_buddy_reviews r WHERE r.role='traveler' AND public.rab_review_counts(r) GROUP BY r.reviewee_id;
  END IF;
  IF to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.rb_cache_visible_review_rating(recipient uuid) RETURNS void
      LANGUAGE plpgsql SET search_path TO '' AS $body$ BEGIN PERFORM public.rab_set_public_rating(recipient); END $body$;
  END IF;
END
$earlier$;

-- What that trigger wrote is put right while it is still there. Without it nobody moved a deadline and no row changes, so a
-- second run changes none either.
DO $rows$
DECLARE
  moved record;
  buddy uuid;
  bookings uuid[] := '{}';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_reviews'::regclass AND tgname='rb_set_review_deadline') THEN RETURN; END IF;
  -- due: what the policy says; the earlier trigger counted from another moment, so its deadline can be too late as well.
  -- early: whether that policy allowed an end before it. A pair that was cleared once and has since lost one of the two was
  -- still published rightly, so the decisions and holds on record are asked whether both were cleared at one moment. The
  -- record of a review whose last decision is not its present state is incomplete and proves nothing. Then, and where the
  -- other review is gone, nobody can tell, and the review waits for its deadline.
  FOR moved IN
    SELECT r.id,r.booking_id,d.due FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_policies p ON p.id=r.rab_policy_id
      CROSS JOIN LATERAL (SELECT coalesce(r.rab_served_until+make_interval(secs=>p.delay_seconds),'infinity'::timestamptz) AS due) d
      WHERE r.rab_served_until IS NOT NULL AND (r.blind_until IS NULL OR r.blind_until>d.due OR r.blind_until<d.due AND d.due>now() AND NOT coalesce(p.release_on_pair
        AND CASE WHEN p.version='rab-review-v1.0' THEN EXISTS(SELECT FROM (
            SELECT a.created_at FROM public.rent_buddy_reviews x JOIN public.rent_buddy_admin_actions a ON a.target_type='review' AND a.target_id=x.id::text AND a.action='review_approved' WHERE x.booking_id=r.booking_id
            UNION ALL SELECT h.decided_at FROM public.rent_buddy_reviews x JOIN public.rab_review_appeals h ON h.review_id=x.id WHERE x.booking_id=r.booking_id AND h.decided_at IS NOT NULL
            UNION ALL SELECT now()) moment(at)
          WHERE (SELECT count(DISTINCT x.role) FROM public.rent_buddy_reviews x
            CROSS JOIN LATERAL (SELECT x.moderation_status IN ('approved','auto_approved') AS approved) today
            CROSS JOIN LATERAL (SELECT array_agg(a.action='review_approved' ORDER BY a.created_at DESC,a.action DESC) AS ever,
                array_agg(a.action='review_approved' ORDER BY a.created_at DESC,a.action DESC) FILTER (WHERE a.created_at<=moment.at) AS by_then
              FROM public.rent_buddy_admin_actions a WHERE a.target_type='review' AND a.target_id=x.id::text AND a.action IN ('review_approved','review_rejected')) decided
            WHERE x.booking_id=r.booking_id AND x.rab_served_until IS NOT NULL
            AND CASE WHEN moment.at=now() THEN today.approved ELSE decided.by_then[1] AND decided.ever[1]=today.approved END
            AND NOT EXISTS(SELECT FROM public.rab_review_appeals h WHERE h.review_id=x.id AND h.opened_at<=moment.at
              AND (h.hold_basis IS NOT NULL AND coalesce(h.decided_at>moment.at,true) OR h.disposition='removed' AND h.decided_at<=moment.at)))=2)
          ELSE (SELECT count(DISTINCT x.role)=2 FROM public.rent_buddy_reviews x WHERE x.booking_id=r.booking_id AND x.rab_served_until IS NOT NULL) END,false))
  LOOP
    UPDATE public.rent_buddy_reviews SET blind_until=moved.due,is_public=false WHERE id=moved.id;
    bookings := bookings||moved.booking_id;
  END LOOP;
  PERFORM public.rab_refresh_review_release(b) FROM (SELECT DISTINCT unnest(bookings) AS b ORDER BY 1) t;
  FOR buddy IN SELECT DISTINCT r.reviewee_id FROM public.rent_buddy_reviews r WHERE r.role='traveler' AND r.reviewee_id IS NOT NULL
      AND public.rab_review_anonymous(r) ORDER BY 1 LOOP
    PERFORM public.rab_set_public_rating(buddy);
  END LOOP;
  RAISE NOTICE '4472: % deadline(s) put back',cardinality(bookings);
END
$rows$;
DROP TRIGGER IF EXISTS rb_set_review_deadline ON public.rent_buddy_reviews;
DROP FUNCTION IF EXISTS public.rb_set_review_deadline();
-- The rollback let nobody approve a policy beside that trigger.
DROP TRIGGER IF EXISTS rab_policy_waits_for_4472 ON public.rab_review_policies;
DROP FUNCTION IF EXISTS public.rab_policy_waits_for_4472();

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_refresh_review_release(uuid)'::regprocedure)<>'07c669cbdb7f347e8a693ec6a5706a68'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_release_due_reviews()'::regprocedure)<>'98c96680ce6d7df6af729f9c89a5bd6c'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_review_right(uuid,uuid)'::regprocedure)<>'9b1e3ae810c7d587f655c9e32e15fe76'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_hold_review(uuid,uuid,text,text)'::regprocedure)<>'bc373dcdde8f6342897c48383df03b5a'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rb_cache_visible_review_rating(uuid)'))<>'37c14463c93a65893995f189efbcff08' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4472): a function was not written as expected';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.rab_reviews_subject') AND indisvalid
       AND pg_get_indexdef(indexrelid) LIKE '% ON public.rent_buddy_reviews USING btree (reviewee_id) WHERE (role = ''traveler''::text)') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4472): rab_reviews_subject is another index';
  END IF;
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_reviews'::regclass AND tgname='rb_set_review_deadline')
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.rent_buddy_reviews'::regclass AND tgenabled='O' AND tgname IN ('rab_bind_review','rab_review_changed'))<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4472): the deadline of a review must come from rab_bind_review alone';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('rab_review_anonymous','rab_review_counts','rab_set_public_rating',
         'rab_refresh_review_release','rab_release_due_reviews','rab_review_right','rab_hold_review') AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4472): only the server may run the review functions';
  END IF;
  -- Whatever made the row: before the policy's date only an allowed early end may show a review.
  IF EXISTS (SELECT FROM public.rent_buddy_reviews WHERE rab_served_until IS NOT NULL AND rab_policy_id IS NULL AND (is_public OR blind_until<>'infinity')) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4472): a review without a policy has a deadline or is published';
  END IF;
END
$post$;
COMMIT;
