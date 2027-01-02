-- Empty installations only. Drain payment writers and webhook consumers,
-- retain queued events, then SET rumazi.fare_writers_paused = 'on'.
-- Roll back 4385 and 4347 first. Leave consumers stopped until 4320 and
-- subsequent migrations have been reapplied and checked.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
DO $guard$
BEGIN
 IF current_setting('rumazi.fare_writers_paused',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'Pause fare writers and webhook consumers before undoing 4320';
 END IF;
 LOCK TABLE public.schema_migration_ledger, public.trail_fare_intent_links IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 LOCK TABLE public.trail_fare_disputes IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF EXISTS (SELECT FROM public.trail_fare_disputes) OR EXISTS (SELECT FROM public.trail_fare_intent_links) THEN
   RAISE EXCEPTION 'Keep 4320 while any fare disputes or linked intents exist';
 END IF;
 IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename ~ '^(4347|4385)_')
    OR to_regprocedure('public.trail_fare_losses(uuid)') IS NOT NULL
    OR to_regprocedure('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN
   RAISE EXCEPTION 'Undo 4385 and 4347 before 4320';
 END IF;
 IF NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4320_trail_fare_disputes.sql'
     AND checksum='139ce84664e327c2bc716f136c900317743cf81e02dbfa141063486fe6ed3912')
    OR NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4285_trail_fare_commands.sql'
     AND checksum='970f6ece284a3460adde0d0a4e33d433f8731b58d9444a431d368b35d0ccd588') THEN
   RAISE EXCEPTION 'Missing or changed 4320 or 4285 receipt';
 END IF;
 IF EXISTS (
   SELECT FROM (VALUES
    ('public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb)','72474c6ed06b8d889ab91785f5f710037bd74759065a4c39ce2300779d35dbab'),
    ('public.trail_record_fare_dispute(text,jsonb)','d7234af6134953734f0c4264c3637d060b80cb3f2f297cdb45899ce4496648e1')
   ) expected(signature,digest)
   LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
   WHERE p.proowner IS DISTINCT FROM 'postgres'::regrole OR p.proacl IS NULL
     OR encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') IS DISTINCT FROM expected.digest
     OR NOT has_function_privilege('service_role',p.oid,'EXECUTE')
     OR EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee NOT IN (p.proowner,'service_role'::regrole) OR a.is_grantable)
 ) THEN RAISE EXCEPTION 'Unexpected 4320 function or privileges'; END IF;
END
$guard$;

-- Restore the complete 4285 wrapper, preserving its identity and grants.
CREATE OR REPLACE FUNCTION public.trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; enriched jsonb;
BEGIN
 IF op='claim' THEN RETURN '{"error":"group_reservation_required"}'; END IF;
 IF op NOT IN ('budget','page','history') THEN PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104)); END IF;
 result:=public.trail_fare_instruction_internal(actor,target,request_id,op,p);
 IF op IN ('history','page','budget') AND result?'instructions' THEN
  SELECT coalesce(jsonb_agg(x.row||jsonb_build_object('refund_pending_minor',(
   SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c
   WHERE c.instruction=(x.row->>'id')::uuid AND c.no_effect_event IS NULL AND NOT EXISTS(SELECT FROM public.trail_posted_fare_movements m
     WHERE m.instruction=c.instruction AND m.operation=c.operation AND m.kind='refund' AND m.minor=c.amount_minor)
   ),'refund_rejected_count',(SELECT count(*) FROM public.trail_fare_credit_requests c
     WHERE c.instruction=(x.row->>'id')::uuid AND c.no_effect_event IS NOT NULL),
    'refund_credited_minor',(SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c
     JOIN public.trail_posted_fare_movements m ON m.instruction=c.instruction AND m.operation=c.operation AND m.minor=c.amount_minor
     WHERE c.instruction=(x.row->>'id')::uuid AND m.kind='refund')) ORDER BY x.ord),'[]') INTO enriched
  FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
  result:=jsonb_set(result,'{instructions}',enriched);
 END IF;
 RETURN result;
END; $$;
DO $verify$
BEGIN
 IF encode(sha256(convert_to(pg_get_functiondef('public.trail_fare_instruction(uuid,uuid,uuid,text,jsonb)'::regprocedure),'UTF8')),'hex')
    IS DISTINCT FROM 'a7ebb7d5005fcb621c379d599720a6f6e4e99f8ff234b6ec6ac6d589f4343f54' THEN
   RAISE EXCEPTION '4285 wrapper did not return';
 END IF;
END
$verify$;
DROP FUNCTION public.trail_record_fare_dispute(text,jsonb);
DROP TABLE public.trail_fare_disputes;
DELETE FROM public.schema_migration_ledger WHERE filename='4320_trail_fare_disputes.sql';
COMMIT;
