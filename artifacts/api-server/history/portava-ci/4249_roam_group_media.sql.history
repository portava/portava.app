BEGIN;
CREATE TABLE public.roam_group_uploads(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), outing uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 contributor uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,intent uuid NOT NULL,
 asset uuid NOT NULL REFERENCES public.media_assets ON DELETE CASCADE,revision integer NOT NULL,path text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(outing,contributor,intent));
ALTER TABLE public.roam_group_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_group_uploads FROM PUBLIC,anon,authenticated,service_role;
-- An approved Trips request admits each named traveler under the same reviewed party.
CREATE OR REPLACE FUNCTION public.roam_media_member(o public.roam_occurrences,actor uuid,checked_only boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.roam_can_view(o,actor) AND (o.host_id=actor OR actor=ANY(o.cohosts) OR EXISTS(
  SELECT FROM public.roam_parties p LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
  WHERE p.outing_id=o.id AND (p.state='checked_in' OR (NOT checked_only AND p.state='approved' AND p.checkpoint=o.checkpoint))
  AND ((l.id IS NULL AND p.booker_id=actor) OR (actor=ANY(l.people) AND l.people<@l.consented AND p.party=cardinality(l.people)
    AND p.checkpoint=l.checkpoint AND public.roam_trip_scope(l)))))
$$;
-- Only unattached originals in the contributor's own private storage namespace can be shared here.
CREATE FUNCTION public.roam_private_original(a public.media_assets) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT a.owner_user_id=a.uploader_user_id AND a.storage_bucket='post-media' AND public.post_media_path_is_owned(a.storage_path,a.owner_user_id)
 AND a.deleted_at IS NULL AND a.processing_status='ready' AND a.moderation_status IN ('approved','active')
 AND EXISTS(SELECT FROM storage.buckets WHERE id=a.storage_bucket AND NOT public)
 AND NOT EXISTS(SELECT FROM public.post_media_moderation_ledger WHERE storage_path=a.storage_path)
 AND NOT EXISTS(SELECT FROM public.post_media WHERE storage_path=a.storage_path AND storage_bucket=a.storage_bucket)
 AND NOT EXISTS(SELECT FROM public.media_attachments WHERE media_asset_id=a.id)
$$;
CREATE FUNCTION public.roam_group_upload(actor uuid,outing_key uuid,op text,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences; link public.roam_group_uploads; a public.media_assets; t timestamptz;
BEGIN
 SELECT * INTO o FROM public.roam_occurrences WHERE id=outing_key FOR UPDATE;
 IF NOT FOUND OR NOT public.roam_media_member(o,actor,false) OR
 (o.moment_id IS NULL AND NOT public.roam_public_source(o.source_post,o.venue,o.host_id,actor)) THEN RETURN '{"error":"not_found"}';END IF;
 t:=clock_timestamp();
 IF op='attach' THEN
  IF NOT public.roam_media_member(o,actor,true) THEN RETURN '{"error":"forbidden"}';END IF;
  SELECT * INTO link FROM public.roam_group_uploads WHERE outing=o.id AND contributor=actor AND intent=(terms->>'intent')::uuid;
  IF FOUND THEN
   IF link.path<>terms->>'path' THEN RETURN '{"error":"key_conflict"}';END IF;
   RETURN jsonb_build_object('id',link.id,'outcome','acknowledged');
  END IF;
  IF NOT o.active OR NOT o.started OR t<o.starts_at OR t>=o.ends_at THEN RETURN '{"error":"outside_live_window"}';END IF;
  SELECT * INTO a FROM public.media_assets m WHERE m.owner_user_id=actor AND m.storage_bucket='post-media' AND m.storage_path=terms->>'path' AND public.roam_private_original(m) FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"asset_unavailable"}';END IF;
  INSERT INTO public.roam_group_uploads(outing,contributor,intent,asset,revision,path) VALUES(o.id,actor,(terms->>'intent')::uuid,a.id,a.version,a.storage_path) RETURNING * INTO link;
  RETURN jsonb_build_object('id',link.id,'outcome','attached');
 ELSIF op='uploads' THEN
  IF NOT public.roam_media_member(o,actor,true) OR NOT o.active OR NOT o.started OR t<o.starts_at OR t>=o.ends_at THEN RETURN '{"error":"outside_live_window"}';END IF;
  RETURN jsonb_build_object('uploadEnabled',EXISTS(SELECT FROM public.feature_flags WHERE flag='media_canonical_enabled' AND enabled) AND EXISTS(SELECT FROM storage.buckets WHERE id='post-media' AND NOT public),'items',(SELECT coalesce(jsonb_agg(to_jsonb(v)),'[]') FROM
   (SELECT m.storage_path path,m.media_type kind,m.created_at FROM public.media_assets m WHERE owner_user_id=actor AND public.roam_private_original(m) ORDER BY created_at DESC,id LIMIT 50) v));
 END IF;
 -- Recheck contributor status, current parent access, moderation and immutable asset identity on every view.
 IF op='list' OR op='file' THEN
  SELECT jsonb_agg(jsonb_build_object('id',l.id,'kind',m.media_type,'receivedAt',l.received_at) ||
    CASE WHEN op='file' THEN jsonb_build_object('bucket',m.storage_bucket,'path',m.storage_path,'mime',m.mime_type) ELSE '{}' END ORDER BY l.received_at,l.id) INTO terms
  FROM public.roam_group_uploads l JOIN public.media_assets m ON m.id=l.asset AND m.version=l.revision AND m.storage_path=l.path AND m.owner_user_id=l.contributor
  WHERE l.outing=o.id AND (op='list' OR l.id=(terms->>'id')::uuid) AND public.roam_private_original(m)
  AND public.roam_media_member(o,l.contributor,true) AND NOT authz.is_blocked(l.contributor,actor)
  AND NOT EXISTS(SELECT FROM public.user_account_states WHERE user_id IN(l.contributor,actor) AND state IN('suspended','banned') AND (expires_at IS NULL OR expires_at>t));
  IF op='file' THEN RETURN coalesce(terms->0,'{"error":"not_found"}');END IF;
  RETURN jsonb_build_object('items',coalesce(terms,'[]'));
 END IF;
 RETURN '{"error":"invalid_action"}';
END $$;
REVOKE ALL ON FUNCTION public.roam_private_original(public.media_assets),public.roam_group_upload(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_group_upload(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
