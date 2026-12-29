-- Preserve all identifiers. Restore the earlier defaults only for new rows.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE public.place_momentum, public.area_momentum IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF (SELECT count(*) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
        WHERE d.adrelid IN ('public.place_momentum'::regclass, 'public.area_momentum'::regclass)
          AND a.attname='id' AND pg_get_expr(d.adbin,d.adrelid) IN ('gen_random_uuid()', $v$(((lpad(to_hex((floor((EXTRACT(epoch FROM clock_timestamp()) * (1000)::numeric)))::bigint), 12, '0'::text) || '7'::text) || substr(replace((gen_random_uuid())::text, '-'::text, ''::text), 14)))::uuid$v$)) <> 2 THEN
    RAISE EXCEPTION '4498: reverse the later default first';
  END IF;
END $guard$;
ALTER TABLE public.place_momentum ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE public.area_momentum ALTER COLUMN id SET DEFAULT gen_random_uuid();
DO $receipt$
BEGIN
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4498_localize_momentum_index_writes.sql'
      AND checksum = '3d817641b1f38b442a778deb391db8af4b61260aaf0be8743c81fc563d2ba741';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4498 receipt'; END IF;
END
$receipt$;
COMMIT;
