BEGIN;
-- 2997 and 4302 must both be installed. The UPDATE rechecks a withdrawal
-- that commits while this observation is waiting for the same row.
DO $patch$
DECLARE
  fn oid:='public.compass_note_visible(uuid,text,text)'::regprocedure;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=fn AND prosecdef)
     IS DISTINCT FROM 'b918b2dc07fbdd7fde8bc597904327336825ddba600ac9b0b793b0d362b20c3d'
  THEN RAISE EXCEPTION 'Unexpected Compass visibility owner'; END IF;
  PERFORM revoked_at,first_visible_at FROM public.compass_served_recommendations LIMIT 0;
  EXECUTE replace(pg_get_functiondef(fn),'r.recommendation_id=token;','r.recommendation_id=token AND r.revoked_at IS NULL;');
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=fn)
     IS DISTINCT FROM '58669ae5015fa01c3ef78b1e458e82b97ef5e9b599e7f25094a2e3b7656a6c4e'
  THEN RAISE EXCEPTION 'Compass visibility change did not match'; END IF;
END $patch$;
REVOKE ALL ON FUNCTION public.compass_note_visible(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.compass_note_visible(uuid,text,text) TO service_role;
COMMIT;
