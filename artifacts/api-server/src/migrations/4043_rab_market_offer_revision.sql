BEGIN;
ALTER TABLE public.rent_buddy_offers ADD COLUMN rab_terms_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE public.rent_buddy_requests ADD COLUMN rab_terms_revision bigint NOT NULL DEFAULT 1;
CREATE FUNCTION public.rab_market_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  NEW.rab_terms_revision:=OLD.rab_terms_revision;
  IF (to_jsonb(NEW)-ARRAY['updated_at','notified_buddy_ids','rab_terms_revision']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['updated_at','notified_buddy_ids','rab_terms_revision']) THEN
    NEW.rab_terms_revision:=OLD.rab_terms_revision+1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_market_offer_revision BEFORE UPDATE ON public.rent_buddy_offers FOR EACH ROW EXECUTE FUNCTION public.rab_market_revision();
CREATE TRIGGER rab_market_request_revision BEFORE UPDATE ON public.rent_buddy_requests FOR EACH ROW EXECUTE FUNCTION public.rab_market_revision();
REVOKE ALL ON FUNCTION public.rab_market_revision() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.rab_market_offer_terms(p_actor uuid,p_offer uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT jsonb_build_object('offer',o.id,'offerVersion',o.rab_terms_revision,'request',r.id,'requestVersion',r.rab_terms_revision,'buddy',o.buddy_profile_id,'city',r.city,'country',r.country_code,
    'category',r.category,'party',r.group_size,'totalMinor',round(o.proposed_price_usd*100),'paymentMode',o.payment_mode,
    'startsAt',o.proposed_start,'endsAt',o.proposed_end,'desiredDate',r.desired_date,'desiredTime',r.desired_time,
    'durationMinutes',r.duration_minutes,'meetingPlace',o.meetup_location,'message',o.message,
    'includedServices',o.included_services,'addonsOffered',o.addons_offered)
  FROM public.rent_buddy_offers o JOIN public.rent_buddy_requests r ON r.id=o.request_id
  WHERE o.id=p_offer AND r.traveler_id=p_actor AND r.status='open' AND o.status='pending'
    AND (o.expires_at IS NULL OR o.expires_at>public.rab_rescue_now())
    AND (r.expires_at IS NULL OR r.expires_at>public.rab_rescue_now());
$$;
COMMIT;
