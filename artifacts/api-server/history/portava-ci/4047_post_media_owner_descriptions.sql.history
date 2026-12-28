-- Owner ruling 2026-12-02. Attachment identity and measurements belong to the
-- upload service. Authors can edit their caption and alternative text under
-- the existing owner policy. Existing media and moderation records are kept.
BEGIN;
ALTER TABLE public.post_media
  ADD COLUMN IF NOT EXISTS caption text CHECK (char_length(caption) <= 2000),
  ADD COLUMN IF NOT EXISTS alt_text text CHECK (char_length(alt_text) <= 1000);

REVOKE INSERT, UPDATE ON public.post_media FROM PUBLIC, anon, authenticated;
REVOKE INSERT (width, height, duration_seconds) ON public.post_media FROM PUBLIC, anon, authenticated;
DO $boundary$
DECLARE
  names text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO names
    FROM pg_attribute WHERE attrelid='public.post_media'::regclass AND attnum>0 AND NOT attisdropped;
  EXECUTE format('REVOKE UPDATE (%s) ON public.post_media FROM PUBLIC, anon, authenticated', names);
END;
$boundary$;

GRANT UPDATE (caption, alt_text) ON public.post_media TO authenticated;
GRANT SELECT (caption, alt_text) ON public.post_media TO authenticated;
DO $post$
BEGIN
  -- Retain 3365's INSERT and REFERENCES ceilings, and exclude measured fields.
  IF EXISTS (
    SELECT 1 FROM pg_attribute a CROSS JOIN unnest(ARRAY['anon','authenticated']) r
    WHERE a.attrelid='public.post_media'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND ((has_column_privilege(r,a.attrelid,a.attnum,'UPDATE') AND
             (r='anon' OR a.attname NOT IN ('caption','alt_text')))
        OR (has_column_privilege(r,a.attrelid,a.attnum,'INSERT') AND (r='anon' OR a.attname NOT IN
          ('post_id','user_id','media_type','storage_bucket','storage_path','public_url','thumbnail_url',
           'thumbnail_storage_path','mime_type','file_size_bytes','sort_order')))
        OR has_column_privilege(r,a.attrelid,a.attnum,'REFERENCES'))
  ) THEN RAISE EXCEPTION 'post_media client write boundary failed'; END IF;
  IF NOT (has_column_privilege('authenticated','public.post_media','caption','UPDATE')
      AND has_column_privilege('authenticated','public.post_media','alt_text','UPDATE')
      AND has_table_privilege('service_role','public.post_media','UPDATE')) THEN
    RAISE EXCEPTION 'post_media owner or service writes missing';
  END IF;
END;
$post$;
COMMIT;
