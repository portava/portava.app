-- Deploy before the keyed route. Legacy posts and clients retain their IDs.
-- Rollback: stop keyed writers and revoke EXECUTE from service_role. Keep this
-- table and its tombstones. Restore EXECUTE with the same function on recovery.
BEGIN;
CREATE TABLE public.postcard_shell_receipts (
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_key text NOT NULL CHECK (request_key ~ '^[a-zA-Z0-9_-]{8,96}$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  post_id uuid UNIQUE REFERENCES public.posts(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (author_id, request_key)
);
ALTER TABLE public.postcard_shell_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.postcard_shell_receipts FROM PUBLIC, anon, authenticated, service_role;

-- The server validates the caller and all trip and layover permissions on each
-- attempt. A key collision waits for the original transaction, including rollback.
CREATE FUNCTION public.create_postcard_once(p_key text, p_fingerprint text, p_post jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  draft public.posts := jsonb_populate_record(NULL::public.posts, p_post);
  original uuid;
BEGIN
  INSERT INTO public.postcard_shell_receipts(author_id,request_key,fingerprint)
    VALUES(draft.author_id,p_key,p_fingerprint)
    ON CONFLICT(author_id,request_key) DO NOTHING;
  IF NOT FOUND THEN
    SELECT p.id INTO original
      FROM public.postcard_shell_receipts r JOIN public.posts p ON p.id=r.post_id
      WHERE r.author_id=draft.author_id AND r.request_key=p_key AND r.fingerprint=p_fingerprint
        AND p.author_id=r.author_id AND p.status='active' AND p.deleted_at IS NULL
        AND p.visibility=draft.visibility AND p.content=draft.content
        AND p.trip_id IS NOT DISTINCT FROM draft.trip_id
        AND p.add_to_passport=draft.add_to_passport AND p.media_count=0
        AND (p.location_name,p.location_city,p.location_country,p.location_lat,p.location_lng,
             p.location_place_id,p.canonical_location_id) IS NOT DISTINCT FROM
            (draft.location_name,draft.location_city,draft.location_country,draft.location_lat,draft.location_lng,
             draft.location_place_id,draft.canonical_location_id)
        -- A held file does not count towards media_count but it is still complete.
        AND NOT EXISTS (SELECT FROM public.post_media m WHERE m.post_id=p.id AND m.processing_status='ready');
    IF original IS NULL THEN
      RAISE EXCEPTION 'Draft no longer matches an open postcard' USING ERRCODE='P4338';
    END IF;
    RETURN jsonb_build_object('id',original,'replayed',true);
  END IF;
  INSERT INTO public.posts(author_id,content,visibility,location_name,location_city,location_country,
    location_lat,location_lng,trip_id,location_place_id,canonical_location_id,add_to_passport,
    created_by,updated_by,source,primary_media_type,media_count,has_video,media_urls,status)
  VALUES(draft.author_id,draft.content,draft.visibility,draft.location_name,draft.location_city,draft.location_country,
    draft.location_lat,draft.location_lng,draft.trip_id,draft.location_place_id,draft.canonical_location_id,draft.add_to_passport,
    draft.author_id,draft.author_id,'api_server','none',0,false,'{}','active')
  RETURNING id INTO original;
  UPDATE public.postcard_shell_receipts SET post_id=original
    WHERE author_id=draft.author_id AND request_key=p_key;
  RETURN jsonb_build_object('id',original,'replayed',false);
END
$fn$;
REVOKE ALL ON FUNCTION public.create_postcard_once(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_postcard_once(text,text,jsonb) TO service_role;
COMMIT;
