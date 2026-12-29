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
COMMIT;
