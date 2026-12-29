-- Reverse 4463_passport_stamp_styles.sql only. Pause stamp writers and drain requests first.
-- Never drop user data. Refuse a later edition, changed RPC or an unexpected column.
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
  IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename = '4464_stamp_print_editions.sql') THEN
    RAISE EXCEPTION 'Reverse 4464 first';
  END IF;
  IF (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint
      WHERE conrelid = 'public.passport_stamp_styles'::regclass AND conname = 'stamp_style_shape' AND convalidated)
      IS DISTINCT FROM 'fa946bb827a0382ee07fb66a877bba44' THEN
    RAISE EXCEPTION 'Missing or changed stamp style shape';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.save_passport_stamp_style(uuid,uuid,jsonb,integer)')))
      IS DISTINCT FROM '5f8537b8b8b4dc7986f0b56aae55821f' THEN
    RAISE EXCEPTION 'Missing or changed save_passport_stamp_style';
  END IF;
  IF (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
      WHERE attrelid = 'public.passport_stamp_styles'::regclass AND attnum > 0 AND NOT attisdropped)
      IS DISTINCT FROM ARRAY['user_stamp_id','style','revision'] THEN
    RAISE EXCEPTION 'Stamp style table has changed';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4463_passport_stamp_styles.sql'
      AND checksum = 'ab597571c7c6fc469ad7f9146e1a42a1148c05c8a288a0e953228d2a8b4c09a2';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4463 receipt'; END IF;
END
$guard$;
DROP FUNCTION public.save_passport_stamp_style(uuid,uuid,jsonb,integer);
DROP TABLE public.passport_stamp_styles;
NOTIFY pgrst, 'reload schema';
COMMIT;
