-- One upload becomes at most one Story per account (owner decisions, 22 December 2026).
--
-- POST /stories inserted a row on every call. A retry after a lost reply, or after
-- "Forget", could publish the same upload twice. Each publication now leaves a receipt
-- that is unique by account and operation and by account and upload. It has no foreign
-- key to the Story on purpose: deleting or purging a Story must not free its upload.
-- It goes when the account goes.
--
-- publish_story writes the receipt and the Story in one transaction.
-- cancel_story_publication gives "Forget" its final answer: already shared, or
-- cancelled for good, so that a delayed request can no longer publish it.
-- The trigger covers every other insert, such as an API version that predates this
-- file. Posting the same photo again uses a new operation and a new upload, and is
-- allowed. Reposting from the archive updates the same row and is not affected.
--
-- Requires 4399: without it a client can still reach the stories table directly.
-- Rollback: db/rollback/2026-12-22-4410-story-publication-receipts-rollback.sql.
-- The rollback keeps the receipts, so the table may already exist here.
BEGIN;
SET LOCAL lock_timeout='3s';

DO $pre$
BEGIN
 IF EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated']) r
   WHERE has_table_privilege(r,'public.stories','INSERT') OR has_any_column_privilege(r,'public.stories','INSERT')) THEN
  RAISE EXCEPTION 'PRECONDITION FAILED (4410): clients can still insert stories directly. Apply 4399_client_database_access.sql first';
 END IF;
END $pre$;

CREATE TABLE IF NOT EXISTS public.story_publication_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 operation_id uuid,
 upload_key text,
 state text NOT NULL CHECK(state IN ('published','cancelled')),
 request_hash text CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 story_id uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(owner_id,operation_id),
 UNIQUE(owner_id,upload_key),
 CHECK(operation_id IS NOT NULL OR upload_key IS NOT NULL),
 CHECK((state='published') = (story_id IS NOT NULL)),
 CHECK(state='cancelled' OR (upload_key IS NOT NULL AND request_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS story_publication_receipts_story ON public.story_publication_receipts(story_id) WHERE story_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS story_publication_receipts_cancelled ON public.story_publication_receipts(owner_id,created_at) WHERE state='cancelled';
ALTER TABLE public.story_publication_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.story_publication_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.story_publication_receipts TO service_role;
DROP POLICY IF EXISTS story_publication_receipt_service ON public.story_publication_receipts;
CREATE POLICY story_publication_receipt_service ON public.story_publication_receipts FOR ALL TO service_role USING(true) WITH CHECK(true);
COMMENT ON TABLE public.story_publication_receipts IS
 'One row per Story publication or cancellation. Outlives the Story; erased with the account. Service role only.';

-- `<bucket>/<path>` for an upload in this account's own folder, else NULL. The API
-- validates the reference first. This is for rows it did not write through publish_story.
CREATE FUNCTION public.story_upload_key(p_owner uuid,p_media text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE WHEN ref ~ ('^[^/]+/((stories|memories|avatars|covers)/)?'||p_owner::text||'/.+') THEN ref END
 FROM (SELECT coalesce(substring(path from '/storage/v1/(?:object|render/image)/public/(.+)$'),path) AS ref
       FROM (SELECT regexp_replace(p_media,'[?#].*$','') AS path) a) b
$$;

-- What the author asked for: the file, the words and the audience. Not when it expires.
CREATE FUNCTION public.story_request_hash(p_upload text,s public.stories) RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(p_upload,s.media_type,s.caption,s.visibility::text,
  (SELECT coalesce(jsonb_agg(u ORDER BY u),'[]'::jsonb) FROM unnest(s.allowed_user_ids) u),
  (SELECT coalesce(jsonb_agg(u ORDER BY u),'[]'::jsonb) FROM unnest(s.hidden_user_ids) u),
  s.close_friends_only,s.trip_id,s.event_id,s.place_id,s.hide_viewer_list)::text,'UTF8')),'hex')
$$;

-- SECURITY DEFINER: the inserting role need not be able to read receipts.
CREATE FUNCTION public.record_story_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text; holder uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM public.story_publication_receipts WHERE story_id=NEW.id AND owner_id=NEW.owner_id AND state='published') THEN RETURN NULL; END IF;
 k:=public.story_upload_key(NEW.owner_id,NEW.media_url);
 IF k IS NULL THEN RETURN NULL; END IF;
 INSERT INTO public.story_publication_receipts(owner_id,upload_key,state,request_hash,story_id)
  VALUES(NEW.owner_id,k,'published',public.story_request_hash(k,NEW),NEW.id)
  ON CONFLICT(owner_id,upload_key) DO NOTHING;
 -- A new statement, so it sees a receipt that a concurrent request just committed.
 SELECT story_id INTO holder FROM public.story_publication_receipts WHERE owner_id=NEW.owner_id AND upload_key=k;
 IF holder IS DISTINCT FROM NEW.id THEN
  RAISE EXCEPTION 'story_upload_already_used' USING ERRCODE='unique_violation';
 END IF;
 RETURN NULL;
END $$;
-- Holds the table until commit, so no Story can slip in between this and the backfill.
CREATE TRIGGER stories_record_publication AFTER INSERT ON public.stories
 FOR EACH ROW EXECUTE FUNCTION public.record_story_publication();

-- Existing Stories. Where an upload was already published twice, the first one holds
-- the receipt and every row stays as it is.
INSERT INTO public.story_publication_receipts(owner_id,upload_key,state,request_hash,story_id,created_at)
SELECT DISTINCT ON (s.owner_id,k.upload) s.owner_id,k.upload,'published',public.story_request_hash(k.upload,s),s.id,s.created_at
 FROM public.stories s CROSS JOIN LATERAL (SELECT public.story_upload_key(s.owner_id,s.media_url) AS upload) k
 WHERE k.upload IS NOT NULL ORDER BY s.owner_id,k.upload,s.created_at,s.id
ON CONFLICT DO NOTHING;

-- outcome: created | repeated (with the live Story) | finished (published, no longer live)
--        | cancelled | conflict (same operation or upload, different request)
CREATE FUNCTION public.publish_story(p_owner uuid,p_operation uuid,p_upload text,p_story jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s public.stories%ROWTYPE; op public.story_publication_receipts%ROWTYPE; up public.story_publication_receipts%ROWTYPE; h text;
BEGIN
 IF p_owner IS NULL OR p_upload IS NULL OR public.story_upload_key(p_owner,p_upload) IS DISTINCT FROM p_upload
  OR jsonb_typeof(p_story) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid_story_publication'; END IF;
 s:=jsonb_populate_record(NULL::public.stories,p_story);
 h:=public.story_request_hash(p_upload,s);
 -- Publishing and cancelling take turns per account.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('story-publication:'||p_owner::text,0));
 SELECT * INTO op FROM public.story_publication_receipts WHERE owner_id=p_owner AND operation_id=p_operation;
 SELECT * INTO up FROM public.story_publication_receipts WHERE owner_id=p_owner AND upload_key=p_upload;
 IF op.state='cancelled' OR up.state='cancelled' THEN RETURN jsonb_build_object('outcome','cancelled'); END IF;
 IF (op.id IS NOT NULL AND op.upload_key IS DISTINCT FROM p_upload) OR (up.id IS NOT NULL AND up.request_hash<>h) THEN
  RETURN jsonb_build_object('outcome','conflict');
 END IF;
 IF up.id IS NOT NULL THEN
  -- Published through an API version that recorded no operation.
  IF up.operation_id IS NULL AND p_operation IS NOT NULL THEN
   UPDATE public.story_publication_receipts SET operation_id=p_operation WHERE id=up.id;
  END IF;
  SELECT * INTO s FROM public.stories WHERE id=up.story_id AND owner_id=p_owner AND state='active' AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','finished'); END IF;
  RETURN jsonb_build_object('outcome','repeated','story',to_jsonb(s));
 END IF;
 s.id:=gen_random_uuid();
 INSERT INTO public.story_publication_receipts(owner_id,operation_id,upload_key,state,request_hash,story_id)
  VALUES(p_owner,p_operation,p_upload,'published',h,s.id);
 INSERT INTO public.stories(id,owner_id,media_url,media_type,caption,visibility,allowed_user_ids,hidden_user_ids,
   close_friends_only,trip_id,event_id,place_id,hide_viewer_list,expires_at,state)
  VALUES(s.id,p_owner,s.media_url,s.media_type,s.caption,s.visibility,coalesce(s.allowed_user_ids,'{}'),coalesce(s.hidden_user_ids,'{}'),
   coalesce(s.close_friends_only,false),s.trip_id,s.event_id,s.place_id,coalesce(s.hide_viewer_list,false),clock_timestamp()+interval '24 hours','active')
  RETURNING * INTO s;
 RETURN jsonb_build_object('outcome','created','story',to_jsonb(s));
END $$;

-- outcome: cancelled (and it stays so) | published (with the Story while it is live) | rate_limited
CREATE FUNCTION public.cancel_story_publication(p_owner uuid,p_operation uuid,p_upload text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s public.stories%ROWTYPE; op public.story_publication_receipts%ROWTYPE; up public.story_publication_receipts%ROWTYPE;
BEGIN
 IF p_owner IS NULL OR p_operation IS NULL OR (p_upload IS NOT NULL AND public.story_upload_key(p_owner,p_upload) IS DISTINCT FROM p_upload) THEN
  RAISE EXCEPTION 'invalid_story_publication';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('story-publication:'||p_owner::text,0));
 SELECT * INTO op FROM public.story_publication_receipts WHERE owner_id=p_owner AND operation_id=p_operation;
 SELECT * INTO up FROM public.story_publication_receipts WHERE owner_id=p_owner AND upload_key=p_upload;
 IF op.state='published' OR up.state='published' THEN
  SELECT * INTO s FROM public.stories WHERE id=CASE WHEN op.state='published' THEN op.story_id ELSE up.story_id END
   AND owner_id=p_owner AND state='active' AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','published'); END IF;
  RETURN jsonb_build_object('outcome','published','story',to_jsonb(s));
 END IF;
 IF op.id IS NOT NULL AND (p_upload IS NULL OR up.id IS NOT NULL) THEN RETURN jsonb_build_object('outcome','cancelled'); END IF;
 IF (SELECT count(*) FROM public.story_publication_receipts WHERE owner_id=p_owner AND state='cancelled'
   AND created_at>clock_timestamp()-interval '1 hour')>=60 THEN RETURN jsonb_build_object('outcome','rate_limited'); END IF;
 IF op.id IS NOT NULL THEN
  IF op.upload_key IS NULL THEN UPDATE public.story_publication_receipts SET upload_key=p_upload WHERE id=op.id;
  ELSE INSERT INTO public.story_publication_receipts(owner_id,upload_key,state) VALUES(p_owner,p_upload,'cancelled'); END IF;
 ELSE
  INSERT INTO public.story_publication_receipts(owner_id,operation_id,upload_key,state)
   VALUES(p_owner,p_operation,CASE WHEN up.id IS NULL THEN p_upload END,'cancelled');
 END IF;
 RETURN jsonb_build_object('outcome','cancelled');
EXCEPTION WHEN unique_violation THEN
 -- An insert that did not take the account's turn (an older API version) got there first.
 SELECT * INTO up FROM public.story_publication_receipts WHERE owner_id=p_owner AND upload_key=p_upload;
 IF up.state='published' THEN RETURN jsonb_build_object('outcome','published'); END IF;
 RAISE;
END $$;

REVOKE ALL ON FUNCTION public.story_upload_key(uuid,text), public.story_request_hash(text,public.stories), public.record_story_publication(),
 public.publish_story(uuid,uuid,text,jsonb), public.cancel_story_publication(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.story_upload_key(uuid,text), public.story_request_hash(text,public.stories),
 public.publish_story(uuid,uuid,text,jsonb), public.cancel_story_publication(uuid,uuid,text) TO service_role;

DO $post$
DECLARE bad text;
BEGIN
 SELECT string_agg(r||' '||p,', ') INTO bad FROM unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
  WHERE has_table_privilege(r,'public.story_publication_receipts',p);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4410): clients can reach receipts: %',bad; END IF;
 IF EXISTS(SELECT FROM public.stories s WHERE public.story_upload_key(s.owner_id,s.media_url) IS NOT NULL AND NOT EXISTS(
   SELECT FROM public.story_publication_receipts r WHERE r.owner_id=s.owner_id AND r.upload_key=public.story_upload_key(s.owner_id,s.media_url))) THEN
  RAISE EXCEPTION 'POSTCONDITION FAILED (4410): a story has no receipt for its upload';
 END IF;
END $post$;
COMMIT;
