-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number. It needs only public.events (baseline)
-- and pg_trgm (2220). Nothing applies this file except eventListsLookup.db.test.ts.
--
-- Events in a city, the feed, events near somebody or near a trip and the map's nearby events read what is not over
-- (lib/eventListWindow.ts). No index leads with the end of an event, and `city ILIKE '%…%'` cannot use a btree on the
-- city, so each of them read every event there ever was, or every one there ever was in that place.
--   events_not_over_idx   (ends_at, starts_at): each of the three parts of "not over" is one range of it. What is over
--                         is never read. Together with events_geo_idx it answers the lists by place.
--   events_city_trgm_idx  the city, by trigrams, for the lists by city. A name of one or two letters has no trigram.
-- No row, column, right or answer changes. The server works without them as before, only slower.
--
-- LOCK. The applier wraps a file in one transaction, so this is a plain CREATE INDEX: changes to events wait while the
-- two are built (measured: 0.3 s and 0.9 s for 300,000 events), reading goes on. If that is too long, build them first,
-- outside any transaction; this file then finds them, checks them and only adds the comments:
--   CREATE INDEX CONCURRENTLY events_not_over_idx ON public.events (ends_at, starts_at);
--   CREATE INDEX CONCURRENTLY events_city_trgm_idx ON public.events USING gin (city <schema of pg_trgm>.gin_trgm_ops);
-- One that failed halfway is INVALID and is refused here: drop it and build it again.
--
-- Rollback: event_lists_lookup.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $indexes$
DECLARE trgm name;
BEGIN
  IF to_regclass('public.events') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (event_lists_lookup): public.events does not exist'; END IF;
  SELECT n.nspname INTO trgm FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_trgm';
  IF trgm IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (event_lists_lookup): pg_trgm is missing; 2220 installs it'; END IF;
  CREATE INDEX IF NOT EXISTS events_not_over_idx ON public.events (ends_at, starts_at);
  EXECUTE format('CREATE INDEX IF NOT EXISTS events_city_trgm_idx ON public.events USING gin (city %I.gin_trgm_ops)', trgm);
END $indexes$;
-- What has these names must be these indexes, whole and usable, whoever built them.
DO $check$
DECLARE want record;
BEGIN
  FOR want IN SELECT * FROM (VALUES ('events_not_over_idx','btree','ends_at,starts_at','timestamptz_ops,timestamptz_ops'),
      ('events_city_trgm_idx','gin','city','gin_trgm_ops')) w(name,method,columns,operators) LOOP
    IF NOT EXISTS (SELECT FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am a ON a.oid=c.relam
      WHERE c.oid=to_regclass('public.'||want.name) AND i.indrelid='public.events'::regclass AND i.indisvalid AND i.indisready
        AND i.indpred IS NULL AND NOT i.indisunique AND a.amname=want.method
        AND (SELECT string_agg(pg_get_indexdef(i.indexrelid,k,true),',' ORDER BY k) FROM generate_series(1,i.indnatts) k)=want.columns
        AND (SELECT string_agg(o.opcname,',' ORDER BY k.n) FROM unnest(i.indclass::oid[]) WITH ORDINALITY k(id,n) JOIN pg_opclass o ON o.oid=k.id)=want.operators
        AND (want.method<>'btree' OR i.indoption::text='0 0')) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (event_lists_lookup): % is not the index this file builds, or is not valid', want.name
        USING HINT='Drop it and apply this file again.'; END IF;
  END LOOP;
END $check$;
COMMENT ON INDEX public.events_not_over_idx IS 'event_lists_lookup: the events that are not over (api-server lib/eventListWindow.ts)';
COMMENT ON INDEX public.events_city_trgm_idx IS 'event_lists_lookup: events whose city contains a text (api-server routes/events.ts)';
COMMIT;
