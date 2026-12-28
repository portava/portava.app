-- One editable front per earned stamp. The award owns its lifetime, audience
-- and provenance. Clients have no direct read or write grant on the decoration.
BEGIN;

CREATE TABLE IF NOT EXISTS public.passport_stamp_styles (
  user_stamp_id uuid PRIMARY KEY REFERENCES public.user_stamps(id) ON DELETE CASCADE,
  style jsonb,
  revision integer NOT NULL CHECK (revision > 0),
  CONSTRAINT stamp_style_shape CHECK (
    style IS NULL OR (
      jsonb_typeof(style) = 'object'
      AND style ?& ARRAY['light','activity','district']
      AND style - ARRAY['light','activity','district']::text[] = '{}'::jsonb
      AND jsonb_typeof(style->'district') = 'string'
      AND char_length(style->>'district') <= 22
      AND jsonb_typeof(style->'light') = 'string'
      AND style->>'light' IN ('original','dawn','day','sunset','night')
      AND jsonb_typeof(style->'activity') = 'string'
      AND style->>'activity' IN ('none','cafe','market','beach','trail','dining','music','museum','boat','transit','bike','camera','garden')
    )
  )
);
ALTER TABLE public.passport_stamp_styles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.passport_stamp_styles FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.passport_stamp_styles TO service_role;

-- Serialize first saves and resets on the parent. A null style is a reset
-- receipt. Keep its revision so an old device cannot resurrect a removed style.
CREATE OR REPLACE FUNCTION public.save_passport_stamp_style(
  p_user_stamp_id uuid, p_owner_id uuid, p_style jsonb, p_expected_revision integer
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  current_revision integer;
BEGIN
  PERFORM 1 FROM public.user_stamps
    WHERE id = p_user_stamp_id AND user_id = p_owner_id
      AND is_revoked IS FALSE AND nullif(btrim(city), '') IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN -1; END IF;

  SELECT revision INTO current_revision FROM public.passport_stamp_styles WHERE user_stamp_id = p_user_stamp_id;
  IF coalesce(current_revision, 0) IS DISTINCT FROM p_expected_revision THEN RETURN 0; END IF;

  INSERT INTO public.passport_stamp_styles (user_stamp_id, style, revision)
    VALUES (p_user_stamp_id, p_style, p_expected_revision + 1)
    ON CONFLICT (user_stamp_id) DO UPDATE
      SET style = excluded.style, revision = excluded.revision;
  RETURN p_expected_revision + 1;
END;
$$;
REVOKE ALL ON FUNCTION public.save_passport_stamp_style(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_passport_stamp_style(uuid, uuid, jsonb, integer) TO service_role;

COMMIT;
