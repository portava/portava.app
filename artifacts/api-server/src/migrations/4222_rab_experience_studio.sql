BEGIN;
CREATE TABLE public.rab_experience_editions (
  series uuid NOT NULL, edition integer NOT NULL CHECK (edition>0), buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles,
  content jsonb NOT NULL, state text NOT NULL CHECK(state IN ('draft','submitted','changes_requested','published','paused','retired')),
  created_at timestamptz NOT NULL DEFAULT now(), reviewed_by uuid, review_note text, package_id uuid UNIQUE REFERENCES public.rent_buddy_packages,
  PRIMARY KEY(series,edition)
);
CREATE UNIQUE INDEX rab_one_published_edition ON public.rab_experience_editions(series) WHERE state='published';
ALTER TABLE public.rab_experience_editions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_experience_editions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_experience_editions TO service_role;

CREATE FUNCTION public.rab_provider_scope(p_buddy uuid,p_market text,p_service text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rent_buddy_profiles b JOIN public.rab_provider_evidence e ON e.buddy_id=b.id
  WHERE b.id=p_buddy AND b.status='active' AND b.admin_status='active' AND NOT coalesce(b.risk_hold,false)
    AND lower(b.city)=lower(p_market) AND lower(e.facts->>'market')=lower(p_market)
    AND e.facts->'services' ? p_service AND e.facts @> '{"account_ok":true,"verified":true,"market_open":true}'
    AND e.issued_at<=extract(epoch FROM public.rab_rescue_now()) AND e.expires_at>extract(epoch FROM public.rab_rescue_now()));
$$;
CREATE FUNCTION public.rab_studio_edit(p_actor uuid,p_series uuid,p_expected integer,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.rab_experience_editions; b public.rent_buddy_profiles; n integer; pkg uuid; c jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_series::text,4045));
  SELECT * INTO e FROM public.rab_experience_editions WHERE series=p_series ORDER BY edition DESC LIMIT 1;
  n:=coalesce(e.edition,0);
  IF n<>p_expected THEN RAISE EXCEPTION 'edition_changed'; END IF;
  IF p_action IN ('approve','return') THEN
    IF e.state IS DISTINCT FROM 'submitted' THEN RAISE EXCEPTION 'edition_changed'; END IF;
    SELECT * INTO STRICT b FROM public.rent_buddy_profiles WHERE id=e.buddy_id;
  ELSE
    SELECT * INTO b FROM public.rent_buddy_profiles WHERE user_id=p_actor AND status='active';
    IF NOT FOUND OR (n>0 AND b.id<>e.buddy_id) THEN RAISE EXCEPTION 'studio_unavailable'; END IF;
  END IF;
  IF p_action='save' THEN
    IF EXISTS(SELECT FROM public.rent_buddy_packages WHERE id=p_series AND buddy_id<>b.id) THEN RAISE EXCEPTION 'studio_unavailable'; END IF;
    UPDATE public.rab_experience_editions SET state='retired' WHERE series=p_series AND state IN ('draft','submitted','changes_requested');
    INSERT INTO public.rab_experience_editions(series,edition,buddy_id,content,state) VALUES(p_series,n+1,b.id,p_body,'draft');
    RETURN jsonb_build_object('series',p_series,'edition',n+1,'state','draft');
  ELSIF p_action='approve' THEN
    c:=e.content;
    IF NOT public.rab_provider_scope(b.id,c->>'market',c->>'service') THEN RAISE EXCEPTION 'market_unavailable'; END IF;
    UPDATE public.rab_experience_editions SET state='retired' WHERE series=p_series AND state='published';
    UPDATE public.rent_buddy_packages SET is_active=false WHERE buddy_id=b.id AND is_active AND (id=p_series OR id IN (SELECT package_id FROM public.rab_experience_editions WHERE series=p_series));
    INSERT INTO public.rent_buddy_packages(buddy_id,title,description,city,category,duration_h,price_usd,max_group,
      is_active,admin_review_status,admin_reviewed_by,admin_reviewed_at,deposit_required,deposit_percent,included_stops,included_services)
    VALUES(b.id,c->>'title',c->>'audience',c->>'market',c->>'service',(c->>'hours')::numeric,(c->>'feeMinor')::numeric/100,
      (c->>'capacity')::int,true,'approved',p_actor,now(),false,0,c->'itinerary',ARRAY(SELECT jsonb_array_elements_text(c->'includes'))) RETURNING id INTO pkg;
    UPDATE public.rab_experience_editions SET state='published',package_id=pkg,reviewed_by=p_actor WHERE series=p_series AND edition=n;
  ELSIF p_action='return' THEN
    UPDATE public.rab_experience_editions SET state='changes_requested',review_note=p_body->>'note',reviewed_by=p_actor WHERE series=p_series AND edition=n;
  ELSIF p_action='submit' AND e.state='draft' THEN
    UPDATE public.rab_experience_editions SET state='submitted' WHERE series=p_series AND edition=n;
  ELSIF p_action IN ('pause','retire') THEN
    -- Providers can withdraw the live listing even when a successor is in review.
    UPDATE public.rab_experience_editions SET state=CASE p_action WHEN 'pause' THEN 'paused' ELSE 'retired' END WHERE series=p_series AND (edition=n OR state='published');
    UPDATE public.rent_buddy_packages SET is_active=false WHERE is_active AND id IN (SELECT package_id FROM public.rab_experience_editions WHERE series=p_series);
  ELSE RAISE EXCEPTION 'edition_changed';
  END IF;
  SELECT * INTO STRICT e FROM public.rab_experience_editions WHERE series=p_series AND edition=n;
  RETURN jsonb_build_object('series',e.series,'edition',e.edition,'state',e.state,'packageId',e.package_id);
END $$;
CREATE FUNCTION public.rab_protect_studio_package() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id) THEN
   IF TG_OP='DELETE' THEN RAISE EXCEPTION 'purchased_edition_immutable'; END IF;
   IF (to_jsonb(NEW)-ARRAY['is_active','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['is_active','updated_at']) OR
     (NEW.is_active AND NOT OLD.is_active) OR (OLD.is_active AND NOT NEW.is_active AND EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id AND state='published')) THEN RAISE EXCEPTION 'purchased_edition_immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_protect_studio_package BEFORE UPDATE OR DELETE ON public.rent_buddy_packages FOR EACH ROW EXECUTE FUNCTION public.rab_protect_studio_package();
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_experience_receipt jsonb;
CREATE FUNCTION public.rab_save_experience_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF OLD.rab_experience_receipt IS DISTINCT FROM NEW.rab_experience_receipt OR
      (OLD.rab_experience_receipt IS NOT NULL AND NEW.package_id IS DISTINCT FROM OLD.package_id) THEN RAISE EXCEPTION 'purchased_edition_immutable'; END IF;
 ELSIF NEW.package_id IS NOT NULL THEN
   SELECT jsonb_build_object('series',series,'edition',edition,'content',content) INTO NEW.rab_experience_receipt FROM public.rab_experience_editions WHERE package_id=NEW.package_id AND state='published';
   IF NEW.rab_experience_receipt IS NULL AND EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=NEW.package_id) THEN RAISE EXCEPTION 'edition_changed'; END IF;
   IF NEW.rab_experience_receipt IS NULL THEN
     SELECT jsonb_build_object('content',jsonb_strip_nulls(jsonb_build_object('title',p.title,'audience',p.description,'market',p.city,'service',p.category,'hours',p.duration_h,
        'feeMinor',round(p.price_usd*100),'capacity',p.max_group,'itinerary',p.included_stops,'includes',p.included_services,'meeting',p.meetup_rules))) INTO NEW.rab_experience_receipt
       FROM public.rent_buddy_packages p WHERE p.id=NEW.package_id;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_save_experience_receipt BEFORE INSERT OR UPDATE OF package_id,rab_experience_receipt ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_save_experience_receipt();
REVOKE ALL ON FUNCTION public.rab_provider_scope(uuid,text,text),public.rab_studio_edit(uuid,uuid,integer,text,jsonb),public.rab_protect_studio_package(),public.rab_save_experience_receipt() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_provider_scope(uuid,text,text),public.rab_studio_edit(uuid,uuid,integer,text,jsonb) TO service_role;
COMMIT;
