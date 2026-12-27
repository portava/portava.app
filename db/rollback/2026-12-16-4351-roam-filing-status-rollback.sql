BEGIN;
-- Stop filing and status calls and the delivery workers first, which run while a
-- server has ROAM_DELIVERY_CHANNEL set. The database cannot see that. Then
-- confirm in this session: SET rumazi.roam_delivery_paused = 'on'
DO $pause$ BEGIN
 IF current_setting('rumazi.roam_delivery_paused',true) IS DISTINCT FROM 'on' THEN
  RAISE EXCEPTION 'Pause the Roam delivery workers before rolling back 4351'; END IF;
END $pause$;
-- 4351 only changes receipt reads within the existing recovery owner. The
-- recipient check and access to both outings still precede every result.
DO $migration$
DECLARE
 target regprocedure := 'public.roam_recovery_action(uuid,text,jsonb)'::regprocedure;
 body_hash text;
 definition text;
BEGIN
 SELECT md5(prosrc),pg_get_functiondef(oid) INTO STRICT body_hash,definition
   FROM pg_proc WHERE oid=target AND prosecdef;
 IF has_function_privilege('anon',target,'EXECUTE') OR has_function_privilege('authenticated',target,'EXECUTE')
   OR NOT has_function_privilege('service_role',target,'EXECUTE') THEN
   RAISE EXCEPTION 'Unexpected Roam recovery grants';
 END IF;
 IF body_hash='13ade188854490a4aeda215ab3b0248b' THEN RETURN; END IF;
 IF body_hash<>'24694212cc5607531387bd481750465b' THEN RAISE EXCEPTION 'Roam recovery owner differs from the reviewed version'; END IF;
 definition:=replace(definition,$old$ IF op IN ('inspect','file','status') THEN$old$,$new$ IF op IN ('inspect','file') THEN$new$);
 definition:=replace(definition,$old$ IF op='status' AND x.file_result IS NULL THEN RETURN '{"error":"offer_unavailable"}'; END IF;
 IF op IN ('file','status') AND x.file_result IS NOT NULL THEN
  -- The first filing is historical. Read the same party as outing detail
  -- under its lock. Never adopt an approval for a newer request or size.
  decision:=x.state;
  IF x.state IN ('requested','approved') THEN
   SELECT public.roam_party_view(p,o,t)->>'state' INTO decision FROM public.roam_parties p
    WHERE p.outing_id=o.id AND p.booker_id=actor AND p.request_id=x.token AND p.party=x.party;
   decision:=CASE WHEN decision='pending' THEN 'requested' ELSE coalesce(decision,'superseded') END;
  ELSIF decision='filed' AND (NOT o.active OR t>=o.ends_at OR NOT g.active OR o.checkpoint<>g.checkpoint OR t>=g.release_until) THEN
   decision:='expired';
  END IF;
  RETURN x.file_result || jsonb_build_object('current',decision)
    || CASE WHEN op='status' THEN jsonb_build_object('token',x.token) ELSE '{}'::jsonb END;
 END IF;$old$,$new$ IF op='file' AND x.file_result IS NOT NULL THEN
  RETURN x.file_result || jsonb_build_object('current',x.state); END IF;$new$);
 EXECUTE definition;
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '13ade188854490a4aeda215ab3b0248b' THEN
   RAISE EXCEPTION 'Roam recovery owner failed verification';
 END IF;
END $migration$;
DELETE FROM public.schema_migration_ledger WHERE filename='4351_roam_filing_status.sql';
COMMIT;
