-- Reverse 4465_passport_stamp_styles_service_permissions.sql only. Pause stamp writers and drain requests first.
-- Retire the receipt only. Never restore broad default grants, including MAINTAIN.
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
  IF (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint
      WHERE conrelid = 'public.passport_stamp_styles'::regclass AND conname = 'stamp_style_shape' AND convalidated)
      IS DISTINCT FROM '6196cf01e0c2bcc1ee4e903e394cd317' THEN
    RAISE EXCEPTION 'Missing or changed stamp style shape';
  END IF;
  IF EXISTS (SELECT FROM unnest(ARRAY['DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
      WHERE has_table_privilege('service_role','public.passport_stamp_styles', p))
      OR has_any_column_privilege('service_role','public.passport_stamp_styles','REFERENCES') THEN
    RAISE EXCEPTION 'Service privileges changed';
  END IF;
  IF current_setting('server_version_num')::int >= 170000 THEN
    IF has_table_privilege('service_role','public.passport_stamp_styles','MAINTAIN') THEN
      RAISE EXCEPTION 'Service privileges changed';
    END IF;
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4465_passport_stamp_styles_service_permissions.sql'
      AND checksum = '73e122cf173575353d0e8ab4fc067a28f39cd6f36a203c497cf6f544fd30498b';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4465 receipt'; END IF;
END
$guard$;
COMMIT;
