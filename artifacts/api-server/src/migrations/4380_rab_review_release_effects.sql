-- 4380_rab_review_release_effects.sql — rollback: db/rollback/2026-12-16-4380-rab-review-release-effects-rollback.sql
-- number, registers the contract (v2MigrationContracts / v2SchemaCapability)
-- and the schema inventory. Rollback: rab_review_release_effects.rollback.sql.
--
-- Released Rent-a-Buddy reviews carry two authorized effects owned by the API:
-- the reviewer's trust event (TrustEventService.recordTrustEvent) and the
-- reviewee's top_rated_buddy stamp (StampAwardEngine.awardStamp). Before this
-- file only the admin-approve route applied them, and only for reviews that
-- were already disclosed at that instant. Disclosure by the blind-period
-- timer (rab_release_due_reviews), an upheld appeal or a cleared hold applied
-- neither, so the common case (approve first, deadline later) lost both.
--
-- This adds no trust ledger: trust_events and stamp_award_events remain the
-- only records of credit. rab_review_effects is the delivery receipt the
-- sweeper drains, in the shape of rab_claim_rescue_finance: claim one row with
-- a lease (retry_at), act, acknowledge each stage. Eligibility is re-read at
-- every claim, so a review hidden, held or rejected before (re)delivery is not
-- delivered, and becomes deliverable again only if it is disclosed again.
BEGIN;

CREATE TABLE public.rab_review_effects (
  review_id uuid PRIMARY KEY REFERENCES public.rent_buddy_reviews(id),
  trust_at timestamptz,
  passport_at timestamptz,
  completed_at timestamptz,
  retry_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- A short classification only; never review content or identifiers.
  last_outcome text CHECK (last_outcome ~ '^[a-z_]{1,48}$'),
  CHECK (completed_at IS NULL OR (trust_at IS NOT NULL AND passport_at IS NOT NULL))
);
CREATE INDEX rab_review_effects_due ON public.rab_review_effects(retry_at) WHERE completed_at IS NULL;
ALTER TABLE public.rab_review_effects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_review_effects FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.rab_review_effects TO service_role;

-- No historical backfill: reviews already disclosed when this applies are
-- recorded as delivered under the rules that disclosed them.
INSERT INTO public.rab_review_effects(review_id, trust_at, passport_at, completed_at, last_outcome)
  SELECT id, now(), now(), now(), 'preexisting' FROM public.rent_buddy_reviews
  WHERE is_public AND blind_until <= now() AND moderation_status IN ('approved','auto_approved');

-- One reviewer credit per review, whatever the number of concurrent workers or
-- lease expiries. recordTrustEvent already reports 23505 as a dedup skip.
DO $$ DECLARE dupes integer; BEGIN
  SELECT count(*) INTO dupes FROM (
    SELECT 1 FROM public.trust_events
    WHERE event_type = 'rent_buddy_positive_review' AND source_type = 'review' AND source_id IS NOT NULL
    GROUP BY user_id, event_type, source_type, source_id HAVING count(*) > 1) d;
  IF dupes > 0 THEN
    RAISE EXCEPTION 'precondition: % duplicate rent_buddy_positive_review keys exist — resolve them before applying', dupes;
  END IF;
END $$;
CREATE UNIQUE INDEX trust_events_rab_review_once ON public.trust_events (user_id, event_type, source_type, source_id)
  WHERE event_type = 'rent_buddy_positive_review' AND source_type = 'review' AND source_id IS NOT NULL;

-- The disclosure predicate is the one applyReleasedBuddyReviews and the public
-- policy rb_review_own use, plus the hold rule rab_refresh_review_release uses.
CREATE FUNCTION public.rab_review_effect_eligible(r public.rent_buddy_reviews) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT r.is_public AND r.blind_until <= now() AND r.moderation_status IN ('approved','auto_approved')
    AND NOT public.rab_review_under_hold(r.id, EXISTS(SELECT FROM public.rab_review_policies p
      WHERE p.id = r.rab_policy_id AND p.version = 'rab-review-v1.0'))
$$;

-- Claim one deliverable review, optionally on one booking (the moderation
-- route). The ON CONFLICT … WHERE is the mutual-exclusion gate: it re-reads
-- the receipt under its row lock, so two workers whose snapshots both saw it
-- as due cannot both win it.
CREATE FUNCTION public.rab_claim_review_effects(p_booking uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE r public.rent_buddy_reviews; e public.rab_review_effects;
BEGIN
  FOR r IN SELECT rv.* FROM public.rent_buddy_reviews rv
      LEFT JOIN public.rab_review_effects x ON x.review_id = rv.id
      WHERE (p_booking IS NULL OR rv.booking_id = p_booking)
        AND rv.is_public AND rv.moderation_status IN ('approved','auto_approved') AND rv.blind_until <= now()
        AND (x.review_id IS NULL OR (x.completed_at IS NULL AND x.retry_at <= now()))
      ORDER BY coalesce(x.retry_at, rv.blind_until), rv.id
      LIMIT 20 FOR UPDATE OF rv SKIP LOCKED LOOP
    CONTINUE WHEN NOT public.rab_review_effect_eligible(r);
    -- One reviewee at a time: top_rated_buddy is non-repeatable but its live
    -- uniqueness (user_stamps_live_award_unique) is per source booking, so two
    -- bookings delivered at once could each award it. The profile lock orders
    -- concurrent claimers; the lease check (a fresh snapshot after the lock)
    -- sees a claim another worker has committed and still holds.
    IF r.role = 'traveler' AND EXISTS(SELECT FROM public.rent_buddy_profiles WHERE user_id = r.reviewee_id) THEN
      PERFORM 1 FROM public.rent_buddy_profiles WHERE user_id = r.reviewee_id FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      CONTINUE WHEN EXISTS(SELECT FROM public.rab_review_effects x JOIN public.rent_buddy_reviews o ON o.id = x.review_id
        WHERE o.reviewee_id = r.reviewee_id AND o.role = 'traveler' AND o.id <> r.id
          AND x.completed_at IS NULL AND x.lease_until > now());
    END IF;
    INSERT INTO public.rab_review_effects AS cur (review_id, retry_at, lease_until, attempts)
      VALUES (r.id, now() + interval '2 minutes', now() + interval '2 minutes', 1)
      ON CONFLICT (review_id) DO UPDATE SET retry_at = now() + interval '2 minutes',
        lease_until = now() + interval '2 minutes', attempts = cur.attempts + 1
      WHERE cur.completed_at IS NULL AND cur.retry_at <= now()
      RETURNING * INTO e;
    CONTINUE WHEN NOT FOUND;
    RETURN jsonb_build_object('reviewId', r.id, 'bookingId', r.booking_id, 'role', r.role,
      'reviewerId', r.reviewer_id, 'revieweeId', r.reviewee_id, 'rating', r.rating,
      'submittedAt', r.created_at, 'trustDone', e.trust_at IS NOT NULL,
      'passportDone', e.passport_at IS NOT NULL, 'attempts', e.attempts);
  END LOOP;
  RETURN NULL;
END $$;

-- Acknowledge one stage ('trust' | 'passport') or defer ('retry') with backoff.
-- Acknowledging is idempotent; a completed receipt never reopens.
CREATE FUNCTION public.rab_settle_review_effect(p_review uuid, p_stage text, p_outcome text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE e public.rab_review_effects;
BEGIN
  IF p_stage NOT IN ('trust','passport','retry') OR p_outcome !~ '^[a-z_]{1,48}$' THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  UPDATE public.rab_review_effects SET
    trust_at = CASE WHEN p_stage = 'trust' THEN coalesce(trust_at, now()) ELSE trust_at END,
    passport_at = CASE WHEN p_stage = 'passport' THEN coalesce(passport_at, now()) ELSE passport_at END,
    retry_at = CASE WHEN p_stage = 'retry'
      THEN now() + least(interval '1 hour', interval '30 seconds' * power(2, least(attempts, 7))) ELSE retry_at END,
    lease_until = CASE WHEN p_stage = 'retry' THEN NULL ELSE lease_until END,
    last_outcome = p_outcome
    WHERE review_id = p_review AND completed_at IS NULL RETURNING * INTO e;
  IF NOT FOUND THEN RETURN false; END IF;
  IF e.trust_at IS NOT NULL AND e.passport_at IS NOT NULL THEN
    UPDATE public.rab_review_effects SET completed_at = now(), lease_until = NULL WHERE review_id = p_review;
  END IF;
  RETURN true;
END $$;

-- Re-read immediately before a credit is written: a review withdrawn after its
-- claim is not credited (the claim re-checks it again before any redelivery).
CREATE FUNCTION public.rab_review_effect_due(p_review uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT public.rab_review_effect_eligible(r) FROM public.rent_buddy_reviews r WHERE r.id = p_review), false)
$$;

-- Monitoring: credits owed for disclosed reviews and how long the oldest has
-- waited, so a prolonged owner outage or disablement is a visible backlog.
-- Counts and classifications only.
CREATE FUNCTION public.rab_review_effects_backlog() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH owed AS (
    SELECT r.blind_until, x.last_outcome, x.lease_until FROM public.rent_buddy_reviews r
      LEFT JOIN public.rab_review_effects x ON x.review_id = r.id
    WHERE r.is_public AND r.blind_until <= now() AND r.moderation_status IN ('approved','auto_approved')
      AND (x.review_id IS NULL OR x.completed_at IS NULL) AND public.rab_review_effect_eligible(r)
  )
  SELECT jsonb_build_object(
    'owed', (SELECT count(*) FROM owed),
    'oldestSeconds', (SELECT floor(extract(epoch FROM now() - min(blind_until)))::bigint FROM owed),
    'outcomes', coalesce((SELECT jsonb_object_agg(o, n) FROM (SELECT coalesce(last_outcome, 'unclaimed') o, count(*) n
      FROM owed GROUP BY 1) g), '{}'::jsonb))
$$;

-- The credit itself re-verifies, under the review's row lock: a trust row for a
-- released RAB review is written only by its reviewer's delivery and only while
-- the review is still creditable. FOR SHARE makes the insert and a concurrent
-- moderation update take turns, so a withdrawal that commits after the worker's
-- last read cannot be credited (the insert fails, the worker retries, and its
-- next eligibility read records trust_withdrawn). Rows written before this
-- trigger existed are untouched; it never fires on UPDATE or DELETE.
CREATE FUNCTION public.rab_review_credit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE r public.rent_buddy_reviews;
BEGIN
  IF NEW.event_type <> 'rent_buddy_positive_review' OR NEW.source_type IS DISTINCT FROM 'review' THEN
    RETURN NEW;
  END IF;
  IF NEW.source_id IS NULL OR NEW.source_id !~ '^[0-9a-fA-F-]{36}$' THEN
    RAISE EXCEPTION 'rab_review_not_creditable' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM public.rent_buddy_reviews WHERE id = NEW.source_id::uuid FOR SHARE;
  IF NOT FOUND OR r.reviewer_id IS DISTINCT FROM NEW.user_id OR NOT public.rab_review_effect_eligible(r) THEN
    RAISE EXCEPTION 'rab_review_not_creditable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.rab_review_credit_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trust_events_rab_review_credit_guard BEFORE INSERT ON public.trust_events
  FOR EACH ROW WHEN (NEW.event_type = 'rent_buddy_positive_review')
  EXECUTE FUNCTION public.rab_review_credit_guard();

REVOKE ALL ON FUNCTION public.rab_review_effect_eligible(public.rent_buddy_reviews),
  public.rab_claim_review_effects(uuid), public.rab_settle_review_effect(uuid,text,text),
  public.rab_review_effect_due(uuid), public.rab_review_effects_backlog() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rab_review_effect_eligible(public.rent_buddy_reviews),
  public.rab_claim_review_effects(uuid), public.rab_settle_review_effect(uuid,text,text),
  public.rab_review_effect_due(uuid), public.rab_review_effects_backlog() TO service_role;
COMMIT;
