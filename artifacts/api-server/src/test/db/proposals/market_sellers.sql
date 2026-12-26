-- PROPOSAL, not a migration. Unnumbered: it goes in after market_activation.sql. Nothing applies this file except its test,
-- marketSellers.db.test.ts.
--
-- Planning brief of 26 December 2026, page 1: check the activity as well as the payment route. Thailand reserves tour guiding
-- for Thai nationals, and Vietnam has a guide card. What the app calls somebody does not change what they do.
--
--   guide_eligibility   what a person of the team checked about one Buddy, in one country, for which services, until when.
--                       Which kind of document it was, and never the document or its number
--
--   guide_free_services which services are no guiding in Thailand or Vietnam. An adviser says so, and the owner of the database writes
--                       it down by hand. The list is empty, and until then every service counts as guiding there
--
-- guide_eligible() says yes only when every service that the Buddy offers is covered by a check that is still valid. Without
-- one a booking in the five countries is refused.
-- Rollback: market_sellers.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS public.guide_free_services (market text NOT NULL CHECK (market IN ('TH','VN')), service text NOT NULL CHECK (length(btrim(service)) BETWEEN 1 AND 60), said_by text NOT NULL CHECK (length(btrim(said_by)) BETWEEN 3 AND 200), said_on date NOT NULL, PRIMARY KEY (market, service));
CREATE TABLE IF NOT EXISTS public.guide_eligibility (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  decision text NOT NULL CHECK (decision IN ('eligible','not_eligible','withdrawn')),
  services text[] NOT NULL CHECK (cardinality(services) BETWEEN 1 AND 40),
  -- thai_national_licence: a Thai national with the licence of a guide. vn_guide_card: the Vietnamese card. work_permission: may
  -- work there, and the service needs no licence of a guide. An adviser says for which services that is so.
  basis text NOT NULL CHECK (basis IN ('thai_national_licence','vn_guide_card','work_permission')),
  -- Worked out from the services and never entered: a label does not change what somebody does.
  guiding boolean NOT NULL,
  valid_until date NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 20 AND 1000),
  checked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT guide_eligibility_short CHECK (valid_until <= (checked_at AT TIME ZONE 'UTC')::date + 366),
  CONSTRAINT guide_eligibility_thailand CHECK (market<>'TH' OR decision<>'eligible' OR NOT guiding OR basis='thai_national_licence'),
  CONSTRAINT guide_eligibility_vietnam CHECK (market<>'VN' OR decision<>'eligible' OR NOT guiding OR basis='vn_guide_card'),
  CONSTRAINT guide_eligibility_basis CHECK ((basis='thai_national_licence')<=(market='TH') AND (basis='vn_guide_card')<=(market='VN')),
  CONSTRAINT guide_eligibility_no_number CHECK (reason !~ '\d{6,}')
);
CREATE INDEX IF NOT EXISTS guide_eligibility_latest ON public.guide_eligibility (user_id, market, id DESC);
CREATE OR REPLACE FUNCTION public.guide_eligibility_decide(p jsonb) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE staff uuid := (p->>'by')::uuid; made bigint; offered text[] := ARRAY(SELECT DISTINCT v FROM pg_catalog.jsonb_array_elements_text(p->'services') v ORDER BY 1); is_guiding boolean;
BEGIN
  IF staff=(p->>'user_id')::uuid OR NOT EXISTS (SELECT 1 FROM public.profiles x WHERE x.id=staff AND x.role='admin' AND x.account_status='active') THEN RAISE EXCEPTION 'guide_eligibility_not_allowed'; END IF;
  is_guiding := EXISTS (SELECT 1 FROM unnest(offered) s WHERE NOT EXISTS (SELECT 1 FROM public.guide_free_services f WHERE f.market=p->>'market' AND f.service=s));
  INSERT INTO public.guide_eligibility(user_id,market,decision,services,basis,guiding,valid_until,reason,checked_by) VALUES((p->>'user_id')::uuid,p->>'market',p->>'decision',offered,p->>'basis',is_guiding,(p->>'valid_until')::date,p->>'reason',staff) RETURNING id INTO made;
  RETURN made;
END;$fn$;
-- For each service the latest check counts, and every service that is offered needs one.
CREATE OR REPLACE FUNCTION public.guide_eligible(p_user uuid, p_market text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce((SELECT cardinality(b.categories)>0 AND NOT EXISTS (SELECT 1 FROM unnest(b.categories) offered WHERE coalesce((SELECT g.decision='eligible' AND g.valid_until>=(pg_catalog.now() AT TIME ZONE 'UTC')::date FROM public.guide_eligibility g
    WHERE g.user_id=p_user AND g.market=p_market AND offered::text=ANY(g.services) ORDER BY g.id DESC LIMIT 1),false)=false) FROM public.rent_buddy_profiles b WHERE b.user_id=p_user),false);
$fn$;
ALTER TABLE public.guide_eligibility ENABLE ROW LEVEL SECURITY; ALTER TABLE public.guide_free_services ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guide_eligibility, public.guide_free_services FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.guide_eligibility, public.guide_free_services TO service_role;
REVOKE ALL ON FUNCTION public.guide_eligibility_decide(jsonb), public.guide_eligible(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.guide_eligibility_decide(jsonb), public.guide_eligible(uuid,text) TO service_role;
COMMENT ON TABLE public.guide_eligibility IS 'What the team checked about a Buddy''s permission to work and guide in one country. Never the document or its number. Server only.';
COMMIT;
