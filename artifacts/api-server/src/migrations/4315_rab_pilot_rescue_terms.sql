BEGIN;
ALTER TABLE public.rab_rescue_policies ADD COLUMN policy_code text,
 ADD CONSTRAINT rab_rescue_pilot_interval CHECK(policy_code IS NULL OR (
   policy_code='rab-rescue-v1.0' AND market='Da Nang' AND wait_seconds=1800
   AND effective_to IS NOT NULL AND effective_to-effective_from=interval '720 hours' AND NOT prestart_cash));
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_pilot_rescue_terms jsonb;

-- Never apply a pre-service pilot decision through the legacy delayed-meetup path.
CREATE OR REPLACE FUNCTION public.rab_rescue_policy_at(p_market text,p_service text,p_at timestamptz)
RETURNS TABLE(version bigint,wait_seconds integer,approval_reference text) LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT p.version,p.wait_seconds,p.approval_reference FROM public.rab_rescue_policies p
 WHERE p.market=p_market AND p.service=p_service AND p.policy_code IS NULL
   AND tstzrange(p.effective_from,p.effective_to,'[)') @> p_at
$$;

CREATE FUNCTION public.rab_pin_rescue_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE stamp timestamptz;
BEGIN
 IF TG_OP='INSERT' THEN NEW.rab_pilot_rescue_terms:=NULL; RETURN NEW; END IF;
 IF NEW.rab_pilot_rescue_terms IS DISTINCT FROM OLD.rab_pilot_rescue_terms THEN RAISE EXCEPTION 'immutable_rescue_policy'; END IF;
 IF NEW.rab_quote_version IS NULL OR OLD.status<>'requested' OR NEW.status NOT IN ('confirmed','scheduled') THEN RETURN NEW; END IF;
 stamp:=public.rab_rescue_now();
 SELECT jsonb_build_object('policy',p.policy_code,'version',p.version,'market',p.market,'service',p.service,
   'waitSeconds',p.wait_seconds,'effectiveFrom',p.effective_from,'effectiveTo',p.effective_to,'approvalReference',p.approval_reference)
 INTO NEW.rab_pilot_rescue_terms FROM public.rab_rescue_policies p
 WHERE p.policy_code='rab-rescue-v1.0' AND p.market=NEW.city AND p.service=NEW.category
   AND tstzrange(p.effective_from,p.effective_to,'[)') @> stamp;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_pin_rescue_policy BEFORE INSERT OR UPDATE OF status,rab_pilot_rescue_terms
 ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_pin_rescue_policy();
REVOKE ALL ON FUNCTION public.rab_pin_rescue_policy() FROM PUBLIC,anon,authenticated;
COMMIT;
