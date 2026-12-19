BEGIN;
CREATE TABLE public.rab_criteria_catalog (
  key text PRIMARY KEY, label text NOT NULL, active boolean NOT NULL DEFAULT true
);
ALTER TABLE public.rab_criteria_catalog ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_criteria_catalog FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_criteria_catalog TO service_role;
INSERT INTO public.rab_criteria_catalog(key,label) VALUES
  ('skill:food','Local food knowledge'),('lang:en','English'),('lang:vi','Vietnamese'),
  ('pref:walk','Walking'),('transport:car','Car passenger service'),('transport:motorbike','Motorbike passenger service');
CREATE TABLE public.rab_inventory_requests (
  viewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  terms_digest text NOT NULL, terms jsonb NOT NULL, meeting_label text NOT NULL, zone text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(viewer_id,terms_digest)
);
ALTER TABLE public.rab_inventory_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_inventory_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.rab_inventory_requests TO service_role;
CREATE FUNCTION public.rab_criteria_approved(terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT NOT EXISTS (
    SELECT FROM jsonb_object_keys(coalesce(terms->'required','{}') || coalesce(terms->'preferred','{}')) k
    WHERE NOT EXISTS (SELECT FROM public.rab_criteria_catalog WHERE key=k AND active)
  );
$$;
REVOKE ALL ON FUNCTION public.rab_criteria_approved(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_criteria_approved(jsonb) TO service_role;

CREATE FUNCTION public.rab_check_criteria() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.rab_criteria_approved(NEW.terms) THEN RAISE EXCEPTION 'unapproved_criterion'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_check_criteria() FROM PUBLIC;
CREATE TRIGGER rab_check_request_criteria BEFORE INSERT ON public.rab_inventory_requests
FOR EACH ROW EXECUTE FUNCTION public.rab_check_criteria();
-- Fence the application identity/restriction reads across the network-to-SQL boundary.
CREATE TABLE public.rab_party_epochs(user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  revision bigint NOT NULL CHECK(revision>0));
ALTER TABLE public.rab_party_epochs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_party_epochs FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_party_epochs TO service_role;
CREATE FUNCTION public.rab_read_party_fence(p_viewer uuid,p_buddy uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_array(coalesce(t.revision,0),coalesce(b.revision,0)) FROM public.rent_buddy_profiles p
    LEFT JOIN public.rab_party_epochs t ON t.user_id=p_viewer LEFT JOIN public.rab_party_epochs b ON b.user_id=p.user_id
    WHERE p.id=p_buddy;
$$;
CREATE FUNCTION public.rab_assert_party_fence(p_viewer uuid,p_buddy uuid,p_expected jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE owner_id uuid;
BEGIN
  SELECT user_id INTO STRICT owner_id FROM public.rent_buddy_profiles WHERE id=p_buddy;
  PERFORM pg_advisory_xact_lock(hashtextextended(least(owner_id,p_viewer)::text,4028));
  PERFORM pg_advisory_xact_lock(hashtextextended(greatest(owner_id,p_viewer)::text,4028));
  IF p_expected IS NULL OR p_expected IS DISTINCT FROM public.rab_read_party_fence(p_viewer,p_buddy)
    THEN RAISE EXCEPTION 'party_eligibility_changed'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_read_party_fence(uuid,uuid),public.rab_assert_party_fence(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_read_party_fence(uuid,uuid),public.rab_assert_party_fence(uuid,uuid,jsonb) TO service_role;
CREATE TABLE public.rab_provider_evidence (
  buddy_id uuid PRIMARY KEY REFERENCES public.rent_buddy_profiles(id),
  source_version bigint NOT NULL CHECK(source_version>0),
  issued_at bigint NOT NULL, expires_at bigint NOT NULL CHECK(expires_at>issued_at),
  facts jsonb NOT NULL
);
ALTER TABLE public.rab_provider_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_provider_evidence FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_provider_evidence TO service_role;
CREATE FUNCTION public.rab_publish_provider(p_buddy uuid,p_version bigint,p_issued bigint,p_expires bigint,p_facts jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE prior public.rab_provider_evidence;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_buddy::text,4023));
  SELECT * INTO prior FROM public.rab_provider_evidence WHERE buddy_id=p_buddy FOR UPDATE;
  IF FOUND AND prior.source_version>=p_version THEN
    IF (prior.source_version,prior.issued_at,prior.expires_at,prior.facts) IS NOT DISTINCT FROM
       (p_version,p_issued,p_expires,p_facts) THEN RETURN; END IF;
    RAISE EXCEPTION 'inventory_revision_conflict';
  END IF;
  INSERT INTO public.rab_provider_evidence VALUES(p_buddy,p_version,p_issued,p_expires,p_facts)
  ON CONFLICT(buddy_id) DO UPDATE SET source_version=excluded.source_version,issued_at=excluded.issued_at,
    expires_at=excluded.expires_at,facts=excluded.facts;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_publish_provider(uuid,bigint,bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_publish_provider(uuid,bigint,bigint,bigint,jsonb) TO service_role;
-- One source version describes the complete inventory for one traveler and request.
CREATE TABLE public.rab_inventory_batches (
  viewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  terms_digest text NOT NULL CHECK (terms_digest ~ '^[a-f0-9]{64}$'),
  source_version bigint NOT NULL CHECK (source_version > 0),
  issued_at bigint NOT NULL, expires_at bigint NOT NULL CHECK (expires_at > issued_at),
  terms jsonb NOT NULL, candidates jsonb NOT NULL CHECK (jsonb_typeof(candidates) = 'array'),
  PRIMARY KEY (viewer_id, terms_digest)
);
CREATE TRIGGER rab_check_batch_criteria BEFORE INSERT OR UPDATE ON public.rab_inventory_batches
FOR EACH ROW EXECUTE FUNCTION public.rab_check_criteria();
ALTER TABLE public.rab_inventory_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_inventory_batches FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_inventory_batches TO service_role;

CREATE FUNCTION public.rab_ingest_inventory(p_viewer uuid,p_digest text,p_version bigint,
  p_issued bigint,p_expires bigint,p_terms jsonb,p_candidates jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
DECLARE current_batch public.rab_inventory_batches;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_viewer::text || p_digest,4024));
  SELECT * INTO current_batch FROM public.rab_inventory_batches
    WHERE viewer_id=p_viewer AND terms_digest=p_digest FOR UPDATE;
  IF FOUND AND current_batch.source_version >= p_version THEN
    IF current_batch.source_version=p_version AND current_batch.terms=p_terms AND
       current_batch.issued_at=p_issued AND current_batch.expires_at=p_expires AND
       current_batch.candidates=p_candidates THEN RETURN; END IF;
    RAISE EXCEPTION 'inventory_revision_conflict';
  END IF;
  INSERT INTO public.rab_inventory_batches VALUES(p_viewer,p_digest,p_version,p_issued,p_expires,p_terms,p_candidates)
  ON CONFLICT(viewer_id,terms_digest) DO UPDATE SET source_version=excluded.source_version,
    issued_at=excluded.issued_at,expires_at=excluded.expires_at,terms=excluded.terms,candidates=excluded.candidates;
END;
$$;

REVOKE ALL ON FUNCTION public.rab_ingest_inventory(uuid,text,bigint,bigint,bigint,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_ingest_inventory(uuid,text,bigint,bigint,bigint,jsonb,jsonb) TO service_role;
CREATE FUNCTION public.rab_pending_inventory(p_after text,p_limit integer) RETURNS SETOF public.rab_inventory_requests
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT r.* FROM public.rab_inventory_requests r WHERE (r.terms->>'start')::bigint>extract(epoch FROM now())
    AND (r.viewer_id::text||r.terms_digest)>p_after AND NOT EXISTS (
      SELECT FROM public.rab_inventory_batches b WHERE b.viewer_id=r.viewer_id AND b.terms_digest=r.terms_digest
      AND b.expires_at>extract(epoch FROM now()) AND b.issued_at<=extract(epoch FROM now()))
  ORDER BY r.viewer_id::text||r.terms_digest LIMIT least(100,greatest(0,p_limit));
$$;
REVOKE ALL ON FUNCTION public.rab_pending_inventory(text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_pending_inventory(text,integer) TO service_role;
COMMIT;
