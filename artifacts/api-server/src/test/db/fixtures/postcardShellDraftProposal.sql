-- PROPOSAL for review (D27-2). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by postcardShellDraft.db.test.ts.
-- OPEN OWNER DECISION: repair the keyed route (this file) or retire it in favour of operationId.
--
-- 4338 drops the draft fields that the route sends, so a keyed postcard is born "published", private
-- and without its requested audience, and every later publish call answers ok. Store the fields, and
-- treat them as part of what a replay must match. A payload without them behaves as in 4338.
--
-- Needs 4028's columns. Grants, owner and the receipts table are unchanged. The 4338 rollback and
-- resume scripts pin the old function digest: a numbered migration needs its own pair.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.create_postcard_once(text,text,jsonb)'))
     IS DISTINCT FROM 'e6558d299d15e2a076fb21455ce7a8ec' THEN
    RAISE EXCEPTION 'create_postcard_once is not the 4338 body';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.create_postcard_once(p_key text, p_fingerprint text, p_post jsonb)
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
        -- A shell made without these fields can never publish, so it is not the same draft.
        AND (p.postcard_draft_state,p.postcard_requested_visibility,p.postcard_draft_operation_id) IS NOT DISTINCT FROM
            (draft.postcard_draft_state,draft.postcard_requested_visibility,draft.postcard_draft_operation_id)
        AND p.postcard_publish_on_complete=COALESCE(draft.postcard_publish_on_complete,false)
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
    created_by,updated_by,source,primary_media_type,media_count,has_video,media_urls,status,
    post_status,postcard_draft_state,postcard_requested_visibility,postcard_draft_operation_id,postcard_publish_on_complete)
  VALUES(draft.author_id,draft.content,draft.visibility,draft.location_name,draft.location_city,draft.location_country,
    draft.location_lat,draft.location_lng,draft.trip_id,draft.location_place_id,draft.canonical_location_id,draft.add_to_passport,
    draft.author_id,draft.author_id,'api_server','none',0,false,'{}','active',
    COALESCE(draft.post_status,'published'),draft.postcard_draft_state,draft.postcard_requested_visibility,
    draft.postcard_draft_operation_id,COALESCE(draft.postcard_publish_on_complete,false))
  RETURNING id INTO original;
  UPDATE public.postcard_shell_receipts SET post_id=original
    WHERE author_id=draft.author_id AND request_key=p_key;
  RETURN jsonb_build_object('id',original,'replayed',false);
END
$fn$;
COMMIT;
