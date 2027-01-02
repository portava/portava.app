-- Only installed in the per-journey throwaway clone. A tick cannot change
-- during a batch. Each command uses the same tick across HTTP connections.
CREATE SCHEMA journey_clock;
CREATE TABLE journey_clock.instant(t timestamptz NOT NULL);
INSERT INTO journey_clock.instant VALUES ('2035-01-01 00:00:00+00');
CREATE FUNCTION journey_clock.read_tick() RETURNS timestamptz
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS
$$ SELECT t FROM journey_clock.instant $$;
REVOKE ALL ON FUNCTION journey_clock.read_tick() FROM PUBLIC;
GRANT USAGE ON SCHEMA journey_clock TO service_role;
GRANT EXECUTE ON FUNCTION journey_clock.read_tick() TO service_role;
DO $clock$
DECLARE f record; pattern text := '(pg_catalog\.)?\m(clock_timestamp|statement_timestamp|transaction_timestamp|now)\s*\(\)|\mcurrent_timestamp\M';
BEGIN
  FOR f IN SELECT pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace
    WHERE s.nspname='public' AND p.prokind='f' AND p.proname LIKE 'roam\_%'
      AND p.prosrc ~* pattern
  LOOP
    EXECUTE regexp_replace(f.definition,pattern,'journey_clock.read_tick()','gi');
  END LOOP;
  FOR f IN SELECT c.oid::regclass AS rel,a.attname,pg_get_expr(d.adbin,d.adrelid) AS expr
    FROM pg_attrdef d JOIN pg_class c ON c.oid=d.adrelid
    JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'roam\_%'
      AND pg_get_expr(d.adbin,d.adrelid) ~* pattern
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET DEFAULT %s',f.rel,f.attname,
      regexp_replace(f.expr,pattern,'journey_clock.read_tick()','gi'));
  END LOOP;
END $clock$;
