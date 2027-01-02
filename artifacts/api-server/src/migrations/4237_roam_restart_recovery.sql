BEGIN;
-- The admission command locks this same occurrence before its receipt check.
-- A terminal no-effect receipt binds the unused key and fences a late arrival.
CREATE FUNCTION public.roam_resolve_interruption(p_outing uuid,p_actor uuid,p_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences; saved public.roam_admission_receipts; detail jsonb; authorized jsonb;
BEGIN
 SELECT * INTO o FROM public.roam_occurrences WHERE id=p_outing FOR UPDATE;
 IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO saved FROM public.roam_admission_receipts WHERE outing_id=o.id AND actor_id=p_actor AND action_key=p_key;
 IF NOT FOUND THEN
  INSERT INTO public.roam_admission_receipts VALUES(o.id,p_actor,p_key,'{"action":"close_unused_key"}','{"outcome":"closed_without_effect"}',clock_timestamp()) RETURNING * INTO saved;
 ELSIF saved.command->>'action'<>'close_unused_key' THEN
  authorized:=public.roam_command_access(o,p_actor,saved.command->>'action',coalesce((saved.command->>'bookerId')::uuid,p_actor));
  IF authorized IS NOT NULL THEN RETURN authorized; END IF;
 END IF;
 detail:=public.roam_read_admission(o.id,p_actor,NULL);
 IF detail IS NULL OR detail?'error' THEN RETURN '{"error":"not_found"}'; END IF;
 RETURN jsonb_build_object('receipt',saved.outcome,'current',detail);
END $$;
REVOKE ALL ON FUNCTION public.roam_resolve_interruption(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_resolve_interruption(uuid,uuid,uuid) TO service_role;
COMMIT;
