BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES('creator_booking_rate_publication',false)
ON CONFLICT (flag) DO NOTHING;

-- These designations are provisioned separately by an operator. A general admin
-- account, including one that manages creator holds, cannot appoint itself.
CREATE TABLE IF NOT EXISTS public.creator_rate_authorities (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  authority text NOT NULL CHECK(authority IN ('approve','publish')), PRIMARY KEY(user_id,authority)
);
CREATE TABLE IF NOT EXISTS public.creator_booking_rate_editions (
  id uuid PRIMARY KEY, effective_from timestamptz NOT NULL,
  buddy_commission_bps integer NOT NULL CHECK(buddy_commission_bps=1000),
  launch_cash_share_bps integer NOT NULL CHECK(launch_cash_share_bps=0),
  referral_net_commission_bps integer NOT NULL CHECK(referral_net_commission_bps IN (0,2000)),
  approved_by uuid NOT NULL, approved_at timestamptz NOT NULL,
  published_by uuid, published_at timestamptz,
  CHECK(isfinite(effective_from) AND approved_at<=effective_from AND
        (published_at IS NULL OR (published_at>=approved_at AND published_at<=effective_from))),
  CHECK((published_by IS NULL)=(published_at IS NULL)), CHECK(approved_by<>published_by)
);
CREATE UNIQUE INDEX IF NOT EXISTS published_creator_booking_rate_instant
  ON public.creator_booking_rate_editions(effective_from) WHERE published_at IS NOT NULL;
ALTER TABLE public.creator_rate_authorities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.creator_booking_rate_editions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.creator_rate_authorities,public.creator_booking_rate_editions FROM PUBLIC,anon,authenticated,service_role;
-- The previous service-role grant was a single-signer publishing path. Runtime
-- code only reads this table. Migrations and administrative fixtures retain ownership.
REVOKE INSERT ON public.creator_rule_versions FROM service_role;

CREATE OR REPLACE FUNCTION public.manage_creator_booking_rate(p_actor uuid,p_action text,p_id uuid,p_effective timestamptz,p_mode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE edition public.creator_booking_rate_editions%ROWTYPE; stamp timestamptz;
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='creator_booking_rate_publication' AND enabled) THEN
    RETURN jsonb_build_object('status','disabled');
  END IF;
  IF p_action NOT IN ('approve','publish') OR p_action IS NULL THEN RETURN jsonb_build_object('status','invalid'); END IF;
  PERFORM FROM public.creator_rate_authorities a JOIN public.profiles p ON p.id=a.user_id
    WHERE a.authority=p_action AND p.id=p_actor AND p.role::text IN ('admin','owner') AND p.account_status='active'
    FOR SHARE OF a,p;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','forbidden'); END IF;
  IF p_id IS NULL OR (p_action='approve' AND (p_mode IS NULL OR p_mode NOT IN ('launch','referral_pilot') OR
    p_effective IS NULL OR NOT isfinite(p_effective))) THEN RETURN jsonb_build_object('status','invalid'); END IF;

  -- Serialize publication with respect to other publications; a booking takes
  -- a shared lock while admitting a new version. Locked historical rows never change.
  PERFORM pg_advisory_xact_lock(4055,14);
  stamp:=clock_timestamp();
  SELECT * INTO edition FROM public.creator_booking_rate_editions WHERE id=p_id FOR UPDATE;
  IF p_action='approve' THEN
    IF FOUND THEN
      IF edition.approved_by<>p_actor OR edition.effective_from<>p_effective OR
        edition.referral_net_commission_bps<>(CASE p_mode WHEN 'launch' THEN 0 ELSE 2000 END) THEN RETURN jsonb_build_object('status','conflict'); END IF;
    ELSE
      IF p_effective<=stamp THEN RETURN jsonb_build_object('status','effective_date_passed'); END IF;
      INSERT INTO public.creator_booking_rate_editions(id,effective_from,buddy_commission_bps,launch_cash_share_bps,
        referral_net_commission_bps,approved_by,approved_at) VALUES(p_id,p_effective,1000,0,
        CASE p_mode WHEN 'launch' THEN 0 ELSE 2000 END,p_actor,stamp) RETURNING * INTO edition;
    END IF;
  ELSE
    IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
    IF edition.approved_by=p_actor THEN RETURN jsonb_build_object('status','different_signer_required'); END IF;
    IF edition.published_at IS NULL THEN
      PERFORM FROM public.creator_rate_authorities a JOIN public.profiles p ON p.id=a.user_id
        WHERE a.authority='approve' AND p.id=edition.approved_by AND p.role::text IN ('admin','owner') AND p.account_status='active' FOR SHARE OF a,p;
      IF NOT FOUND THEN RETURN jsonb_build_object('status','approval_revoked'); END IF;
      IF edition.effective_from<=stamp THEN RETURN jsonb_build_object('status','effective_date_passed'); END IF;
      UPDATE public.creator_booking_rate_editions SET published_by=p_actor,published_at=stamp WHERE id=p_id RETURNING * INTO edition;
      -- These are ordinary creator shares (zero of gross), using 2920's existing
      -- lineages. A conditional referral share is a fraction of NET commission.
      -- Never publish it into the generic creator_share_ppm calculation.
      INSERT INTO public.creator_rule_versions(creator_type,rule_version,params,effective_from,note)
        SELECT kind,'creator-rules/'||replace(kind,'_','-')||'/'||edition.id,
          jsonb_build_object('creator_share_ppm',0,'platform_fee_ppm',0,'booking_rate_id',edition.id),
          edition.effective_from,'Published booking terms; ordinary creator cash share'
        FROM unnest(ARRAY['discovery_creator','trail_builder','itinerary_creator','local_expert']) kind;
    ELSIF edition.published_by<>p_actor THEN RETURN jsonb_build_object('status','conflict'); END IF;
  END IF;
  RETURN jsonb_build_object('status','ok','id',edition.id,'effectiveFrom',edition.effective_from,
    'buddyCommissionBps',edition.buddy_commission_bps,'launchCashShareBps',edition.launch_cash_share_bps,
    'referralNetCommissionBps',edition.referral_net_commission_bps,'published',edition.published_at IS NOT NULL);
EXCEPTION WHEN unique_violation THEN RETURN jsonb_build_object('status','conflict');
END $$;
REVOKE ALL ON FUNCTION public.manage_creator_booking_rate(uuid,text,uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.manage_creator_booking_rate(uuid,text,uuid,timestamptz,text) TO service_role;

-- The owner's existing fixed launch terms apply until the first signed edition.
-- This is an immutable commercial baseline, never a fabricated staff publication.
CREATE OR REPLACE FUNCTION public.owner_launch_booking_rate_terms()
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('kind','owner_launch','version','owner-launch/v1','effectiveFrom',NULL,
    'buddyCommissionBps',1000,'launchCashShareBps',0,'referralNetCommissionBps',0)
$$;
REVOKE ALL ON FUNCTION public.owner_launch_booking_rate_terms() FROM PUBLIC,anon,authenticated,service_role;

-- This projection publishes only terms and dates, including the next scheduled
-- change. Historic lookup uses the immutable booking snapshot.
CREATE OR REPLACE FUNCTION public.published_creator_booking_rates()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM public.feature_flags WHERE flag='creator_booking_rate_publication' AND enabled)
 THEN jsonb_build_object('launchBaseline',public.owner_launch_booking_rate_terms(),'rates',(SELECT coalesce(jsonb_agg(jsonb_build_object('version',id,'effectiveFrom',effective_from,'buddyCommissionBps',buddy_commission_bps,
   'launchCashShareBps',launch_cash_share_bps,'referralNetCommissionBps',referral_net_commission_bps) ORDER BY effective_from),'[]'::jsonb)
   FROM (SELECT DISTINCT ON (effective_from>statement_timestamp()) * FROM public.creator_booking_rate_editions
     WHERE published_at IS NOT NULL ORDER BY effective_from>statement_timestamp(),
     CASE WHEN effective_from<=statement_timestamp() THEN effective_from END DESC,effective_from) editions))
 ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.published_creator_booking_rates() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.published_creator_booking_rates() TO service_role;

ALTER TABLE public.rent_buddy_bookings ADD COLUMN IF NOT EXISTS booking_rate_terms jsonb;
CREATE OR REPLACE FUNCTION public.lock_creator_booking_rate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.booking_rate_terms IS DISTINCT FROM OLD.booking_rate_terms THEN RAISE EXCEPTION 'Booked commercial terms are immutable' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  NEW.booking_rate_terms:=NULL;
  IF EXISTS(SELECT FROM public.feature_flags WHERE flag='creator_booking_rate_publication' AND enabled) THEN
    PERFORM pg_advisory_xact_lock_shared(4055,14);
    SELECT jsonb_build_object('version',e.id,'effectiveFrom',e.effective_from,'buddyCommissionBps',e.buddy_commission_bps,
      'launchCashShareBps',e.launch_cash_share_bps,'referralNetCommissionBps',e.referral_net_commission_bps)
      INTO NEW.booking_rate_terms FROM public.creator_booking_rate_editions e
      WHERE e.published_at<=statement_timestamp() AND e.effective_from<=statement_timestamp() ORDER BY e.effective_from DESC LIMIT 1;
    IF NOT FOUND THEN NEW.booking_rate_terms:=public.owner_launch_booking_rate_terms(); END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.lock_creator_booking_rate() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS lock_creator_booking_rate ON public.rent_buddy_bookings;
CREATE TRIGGER lock_creator_booking_rate BEFORE INSERT OR UPDATE OF booking_rate_terms ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.lock_creator_booking_rate();

-- Reject old checkout writers that read an unversioned policy for a pinned
-- booking. Retries and later webhook writes cannot replace the original terms.
CREATE OR REPLACE FUNCTION public.check_booked_commission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE terms jsonb;
BEGIN
  IF TG_OP='UPDATE' AND NEW.booking_id IS DISTINCT FROM OLD.booking_id AND
    EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=OLD.booking_id AND booking_rate_terms IS NOT NULL) THEN
    RAISE EXCEPTION 'Payment cannot leave its booked rate edition' USING ERRCODE='23514';
  END IF;
  SELECT booking_rate_terms INTO terms FROM public.rent_buddy_bookings WHERE id=NEW.booking_id;
  IF terms IS NOT NULL AND (NEW.commission_rule_version IS DISTINCT FROM 'rab-booking/'||(terms->>'version')
    OR NEW.commission_bps IS DISTINCT FROM (terms->>'buddyCommissionBps')::integer
    OR NEW.commission_minor IS DISTINCT FROM floor(NEW.service_minor::numeric*(terms->>'buddyCommissionBps')::integer/10000)) THEN
    RAISE EXCEPTION 'Payment terms differ from booking' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.check_booked_commission() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS check_booked_commission ON public.rent_buddy_booking_payments;
CREATE TRIGGER check_booked_commission BEFORE INSERT OR UPDATE OF booking_id,commission_rule_version,commission_bps,commission_minor,service_minor
ON public.rent_buddy_booking_payments FOR EACH ROW EXECUTE FUNCTION public.check_booked_commission();
-- 4051 proves the recipient, captured payment and traveler-confirmed service.
-- An unqualified booking cannot acquire referral terms by quoting its edition.
-- The rate is conditional on net commission after refunds; this read cannot
-- book, settle, or create a payment or a recipient.
CREATE OR REPLACE VIEW public.verified_booking_referral_rate_terms WITH (security_invoker=true,security_barrier=true) AS
SELECT t.booking_id,t.referral_recipient_id,t.verified_at,b.booking_rate_terms->>'version' AS rate_version,
  (b.booking_rate_terms->>'referralNetCommissionBps')::integer AS share_of_net_commission_bps
FROM public.verified_booking_referral_trace t JOIN public.rent_buddy_bookings b ON b.id=t.booking_id
WHERE b.booking_rate_terms IS NOT NULL;
REVOKE ALL ON public.verified_booking_referral_rate_terms FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.verified_booking_referral_rate_terms TO service_role;
COMMIT;
