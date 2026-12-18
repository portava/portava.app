-- The caller is the service after requireUser. Lock the authority we rely
-- on until the matching ready visual has been updated in this transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.accept_generated_visual(
  p_actor uuid, p_visual uuid, p_entity_type text, p_entity_id text, p_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  receipt jsonb;
BEGIN
  IF p_actor IS NULL OR p_at IS NULL OR NOT isfinite(p_at) THEN
    RETURN NULL;
  END IF;

  -- Match the default admin role and event/trip owner branches of canEditEntity.
  -- FOR SHARE conflicts with updates to non-key columns such as host_id.
  PERFORM 1 FROM public.profiles WHERE id = p_actor AND role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    IF p_entity_type = 'event' THEN
      PERFORM 1 FROM public.events WHERE id = p_entity_id::uuid AND host_id = p_actor FOR SHARE;
    ELSIF p_entity_type = 'trip' THEN
      PERFORM 1 FROM public.trips WHERE id = p_entity_id::uuid AND owner_id = p_actor FOR SHARE;
    END IF;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('denied', true);
    END IF;
  END IF;

  UPDATE public.generated_visuals
     SET accepted_at = p_at, updated_at = p_at
   WHERE id = p_visual AND entity_type = p_entity_type AND entity_id = p_entity_id AND status = 'ready'
   RETURNING jsonb_build_object('id', id, 'accepted_at', accepted_at) INTO receipt;
  RETURN receipt;
END;
$body$;
REVOKE ALL ON FUNCTION public.accept_generated_visual(uuid,uuid,text,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_generated_visual(uuid,uuid,text,text,timestamptz) TO service_role;
COMMIT;
