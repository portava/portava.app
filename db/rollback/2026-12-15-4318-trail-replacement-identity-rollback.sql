-- Rollback for 4318_trail_replacement_identity.sql. Pause mixed workers and registration
-- before reverting. Preserve requests, quotes, native receipts and funding.
-- Do not resume workers under weaker checks until pending jobs are reviewed.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $pre$
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
     WHERE oid='public.trail_mixed_matches(public.trail_mixed_recoveries,jsonb,jsonb)'::regprocedure)
     IS DISTINCT FROM '25f52fc494eb61099a63d7434fd8f9248d4a63ace9431f7262b45d0cea71d4f2' THEN
   RAISE EXCEPTION '4318 rollback refused: unexpected replacement matcher';
 END IF;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
   LOCK TABLE public.schema_migration_ledger IN SHARE ROW EXCLUSIVE MODE;
   IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4318_trail_replacement_identity.sql'
     AND checksum IS DISTINCT FROM '903dbf60fef544283227152237abc915fd21b863062be937fb048cee49b8fc75') THEN
     RAISE EXCEPTION '4318 rollback refused: different migration receipt';
   END IF;
   DELETE FROM public.schema_migration_ledger WHERE filename='4318_trail_replacement_identity.sql';
 END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.trail_mixed_matches(x public.trail_mixed_recoveries,plan jsonb,n jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT n->'currentTerms'='true' AND s->>'place'=n->>'place' AND (s->>'start')::numeric=(n->>'starts')::numeric
 AND (s->>'start')::numeric=(n->>'rabStarts')::numeric AND (s->>'start')::numeric+(s->>'duration')::numeric=(n->>'ends')::numeric
 AND (n->>'ends')::numeric=(n->>'rabEnds')::numeric AND (s->>'price')::bigint=(n->>'rabPrice')::bigint
 AND plan#>>'{binding,currency}'=n->>'currency' AND jsonb_array_length(n->'people')=(n->>'party')::int
 AND n->'people' @> attendees AND n->'people' <@ attendees
 FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY t(s,ord)
 CROSS JOIN LATERAL (SELECT coalesce(plan#>'{binding,stop_attendees}'->(ord::int-1),plan->'attendees') attendees) g
 WHERE NOT (s?'booking_service') AND s->>'stop'=x.stop::text),false);
$$;

DO $post$
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
     WHERE oid='public.trail_mixed_matches(public.trail_mixed_recoveries,jsonb,jsonb)'::regprocedure)
     IS DISTINCT FROM 'b6c450af572bd0533dc62b002122fd43131ca3abfb062c25e23c0516d68ba5b0' THEN
   RAISE EXCEPTION '4318 rollback did not restore the 4296 predicate';
 END IF;
END $post$;
COMMIT;
