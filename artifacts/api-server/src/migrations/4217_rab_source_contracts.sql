BEGIN;
-- Provisioned by the data owner out of band. No source, payer or live market is seeded.
CREATE TABLE public.rab_source_contracts (
  kind text NOT NULL CHECK(kind IN ('provider','inventory','coordinator')), subject uuid NOT NULL,
  principal uuid NOT NULL, market text NOT NULL, services text[] NOT NULL CHECK(cardinality(services)>0),
  authority_reference text NOT NULL CHECK(length(trim(authority_reference))>0), enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY(kind,subject,market)
);
CREATE TABLE public.rab_source_publications (
  kind text NOT NULL, subject uuid NOT NULL, scope text NOT NULL, version bigint NOT NULL,
  principal uuid NOT NULL, authority_reference text NOT NULL, fingerprint text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,subject,scope,version)
);
ALTER TABLE public.rab_source_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_source_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_source_contracts,public.rab_source_publications FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_source_contracts TO service_role;
GRANT SELECT,INSERT ON public.rab_source_publications TO service_role;
CREATE FUNCTION public.rab_publish_from_source(p_actor uuid,p_kind text,p_doc jsonb,p_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE subject_id uuid; market_name text; services_needed text[]; binding public.rab_source_contracts; previous public.rab_source_publications;
  revision bigint:=(p_doc->>'sourceVersion')::bigint; issued bigint:=(p_doc->>'issuedAt')::bigint; expires bigint:=(p_doc->>'expiresAt')::bigint;
  stamp bigint:=extract(epoch FROM public.rab_rescue_now()); fingerprint text:=encode(sha256(convert_to(p_doc::text,'UTF8')),'hex'); scope_key text;
BEGIN
  IF p_kind='provider' THEN
    subject_id:=(p_doc->>'buddyId')::uuid; market_name:=p_doc->'facts'->>'market'; scope_key:='profile';
    services_needed:=ARRAY(SELECT jsonb_array_elements_text(p_doc->'facts'->'services'));
  ELSIF p_kind='inventory' THEN
    subject_id:=(p_doc->>'viewerId')::uuid; market_name:=p_doc->'appointment'->>'market'; scope_key:=p_digest;
    services_needed:=ARRAY[p_doc->'appointment'->>'service'];
    IF p_digest IS NULL OR p_digest!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid_source'; END IF;
  ELSE RAISE EXCEPTION 'invalid_source'; END IF;
  SELECT * INTO binding FROM public.rab_source_contracts WHERE kind=p_kind AND subject=subject_id AND market=market_name
    AND principal=p_actor AND enabled AND services_needed<@services FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'source_not_authorized'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_kind||subject_id::text||scope_key,4040));
  SELECT * INTO previous FROM public.rab_source_publications WHERE kind=p_kind AND subject=subject_id AND scope=scope_key AND version=revision;
  IF FOUND THEN
    IF previous.fingerprint<>fingerprint OR previous.principal<>p_actor THEN RAISE EXCEPTION 'inventory_revision_conflict'; END IF;
  ELSE
    IF issued>stamp OR expires<=stamp OR issued>=expires OR revision<1 THEN RAISE EXCEPTION 'source_not_current'; END IF;
    IF p_kind='provider' THEN
      PERFORM public.rab_publish_provider(subject_id,revision,issued,expires,p_doc->'facts');
    ELSE
      PERFORM public.rab_ingest_inventory(subject_id,p_digest,revision,issued,expires,p_doc->'appointment',p_doc->'candidates');
    END IF;
    INSERT INTO public.rab_source_publications(kind,subject,scope,version,principal,authority_reference,fingerprint)
      VALUES(p_kind,subject_id,scope_key,revision,p_actor,binding.authority_reference,fingerprint);
  END IF;
  RETURN jsonb_build_object('sourceVersion',revision,'fingerprint',fingerprint);
END $$;
REVOKE ALL ON FUNCTION public.rab_publish_from_source(uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_publish_from_source(uuid,text,jsonb,text) TO service_role;
COMMIT;
