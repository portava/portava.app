-- Reverse 4464_stamp_print_editions.sql only. Pause stamp writers and drain requests first.
-- Restore the original shape without rewriting a single design.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $pause$
BEGIN
  IF current_setting('rumazi.stamp_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Confirm stamp writers are paused';
  END IF;
END
$pause$;
LOCK TABLE public.passport_stamp_styles IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.passport_stamp_styles) THEN
    RAISE EXCEPTION 'Keep the stamp schema and receipts while saved designs or reset revisions exist';
  END IF;
  IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename = '4465_passport_stamp_styles_service_permissions.sql') THEN
    RAISE EXCEPTION 'Reverse 4465 first';
  END IF;
  IF (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint
      WHERE conrelid = 'public.passport_stamp_styles'::regclass AND conname = 'stamp_style_shape' AND convalidated)
      IS DISTINCT FROM '6196cf01e0c2bcc1ee4e903e394cd317' THEN
    RAISE EXCEPTION 'Missing or changed stamp style shape';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4464_stamp_print_editions.sql'
      AND checksum = '471610fd0ba729b7fa0bd41d1213f5ababd7b0e4183cb56249d7db97bad1f376';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4464 receipt'; END IF;
END
$guard$;
ALTER TABLE public.passport_stamp_styles DROP CONSTRAINT stamp_style_shape,
  ADD CONSTRAINT stamp_style_shape CHECK (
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
  );
DO $verify$
BEGIN
  IF (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint
      WHERE conrelid = 'public.passport_stamp_styles'::regclass AND conname = 'stamp_style_shape' AND convalidated)
      IS DISTINCT FROM 'fa946bb827a0382ee07fb66a877bba44' THEN
    RAISE EXCEPTION 'Missing or changed stamp style shape';
  END IF;
END
$verify$;
NOTIFY pgrst, 'reload schema';
COMMIT;
