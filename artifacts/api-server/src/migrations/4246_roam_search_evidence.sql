BEGIN;
CREATE TABLE public.roam_media_search_slates(
 viewer uuid REFERENCES public.profiles ON DELETE CASCADE,city text,query_key text,
 publisher uuid NOT NULL,starts_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,terms jsonb NOT NULL,
 PRIMARY KEY(viewer,city,query_key)
);
ALTER TABLE public.roam_media_search_slates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_media_search_slates FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_visible_search_cards(viewer_id uuid,city_key text,cards jsonb)
RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT card || jsonb_build_object('post',p.id,'title',left(coalesce(nullif(p.content,''),v.name),90))
 FROM jsonb_array_elements(cards) card
 JOIN public.post_media m ON m.id=(card->>'asset')::uuid AND m.updated_at=(card->>'assetRevision')::timestamptz
 JOIN public.posts p ON p.id=m.post_id AND p.id=(card->>'post')::uuid AND p.updated_at=(card->>'sourceRevision')::timestamptz
 JOIN public.places v ON v.id=p.canonical_place_id AND lower(btrim(v.city))=city_key
 WHERE m.user_id=p.author_id AND m.processing_status='ready' AND m.moderation_status='approved'
 AND public.roam_public_source(p.id,v.id,p.author_id,viewer_id)
 AND NOT EXISTS(SELECT FROM public.user_mutes WHERE muter_id=viewer_id AND muted_id=p.author_id)
$$;
CREATE FUNCTION public.roam_media_search(actor uuid,city_input text,query_input text,proposal jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE city_key text:=lower(btrim(city_input));q text:=lower(btrim(query_input));viewer_id uuid:=actor;
 slate public.roam_media_search_slates; t timestamptz:=statement_timestamp();begins timestamptz;ends timestamptz;
BEGIN
 IF proposal IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM public.roam_signal_publishers WHERE city=city_key AND principal=actor AND expires_at>t) THEN RETURN '{"error":"forbidden"}';END IF;
  viewer_id:=(proposal->>'viewer')::uuid;begins:=(proposal->>'startsAt')::timestamptz;ends:=(proposal->>'expiresAt')::timestamptz;
  IF begins>t OR ends<=t OR ends<=begins OR NOT EXISTS(SELECT FROM public.profiles WHERE id=viewer_id)
    OR (SELECT count(DISTINCT c->>'asset') FROM public.roam_visible_search_cards(viewer_id,city_key,proposal->'cards') c)<>jsonb_array_length(proposal->'cards')
  THEN RETURN '{"error":"stale_source"}';END IF;
  INSERT INTO public.roam_media_search_slates AS s VALUES(viewer_id,city_key,q,actor,begins,ends,proposal)
  ON CONFLICT(viewer,city,query_key) DO UPDATE SET terms=excluded.terms,publisher=excluded.publisher,starts_at=excluded.starts_at,expires_at=excluded.expires_at
  WHERE s.starts_at<excluded.starts_at OR (s.publisher=actor AND s.starts_at=excluded.starts_at AND s.terms=excluded.terms);
  IF NOT FOUND THEN RETURN '{"error":"stale_revision"}';END IF;
  RETURN '{"accepted":true}';
 END IF;
 SELECT s.* INTO slate FROM public.roam_media_search_slates s JOIN public.roam_signal_publishers a ON a.city=s.city AND a.principal=s.publisher AND a.expires_at>t
 WHERE s.viewer=viewer_id AND s.city=city_key AND s.query_key=q AND s.starts_at<=t AND s.expires_at>t;
 IF NOT FOUND THEN RETURN '{"cards":[]}';END IF;
 RETURN jsonb_build_object('contract',slate.terms->'contract','cards',(SELECT coalesce(jsonb_agg(c),'[]') FROM public.roam_visible_search_cards(viewer_id,city_key,slate.terms->'cards') c));
END $$;
REVOKE ALL ON FUNCTION public.roam_visible_search_cards(uuid,text,jsonb),public.roam_media_search(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_media_search(uuid,text,text,jsonb) TO service_role;
COMMIT;
