BEGIN;
-- Admission requires the original request and its exact published outcome.
-- A missing or conflicting projection keeps the other confirmed service intact.
DO $patch$
DECLARE
 owner_oid oid:='public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$z.receipt->>'actionKey' IS NOT NULL$old$;
 target text:=$new$public.roam_request_recorded(l.id,z.receipt)
 AND z.receipt @> jsonb_build_object('requestId',l.id,'party',cardinality(l.people))
 AND ((j.state='queued' AND j.receipt IS NULL) OR (j.state='submitted' AND j.receipt IS NOT DISTINCT FROM z.receipt))$new$;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    IS DISTINCT FROM '7fcf757964b54fb02d269af62fd31efffdb15ef032e93fe956bc6ebb8a259eec' THEN RAISE EXCEPTION 'Unexpected trail_mixed_native body'; END IF;
 IF to_regprocedure('public.roam_request_recorded(uuid,jsonb)') IS NULL THEN
  RAISE EXCEPTION '4332 requires 4331';
 END IF;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected trail_mixed_native definition';
 END IF;
 EXECUTE replace(body,source,target);
END $patch$;
COMMIT;
