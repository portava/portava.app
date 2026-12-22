BEGIN;
-- Pause Roam and drain mixed dispatch, publication and departure reads first.
DO $patch$
DECLARE
 owner_oid oid:='public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$public.roam_request_recorded(l.id,z.receipt)
 AND z.receipt @> jsonb_build_object('requestId',l.id,'party',cardinality(l.people))
 AND ((j.state='queued' AND j.receipt IS NULL) OR (j.state='submitted' AND j.receipt IS NOT DISTINCT FROM z.receipt))$old$;
 target text:=$new$z.receipt->>'actionKey' IS NOT NULL$new$;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected trail_mixed_native definition';
 END IF;
 EXECUTE replace(body,source,target);
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    IS DISTINCT FROM '7fcf757964b54fb02d269af62fd31efffdb15ef032e93fe956bc6ebb8a259eec' THEN RAISE EXCEPTION 'Could not restore trail_mixed_native'; END IF;
END $patch$;
COMMIT;
