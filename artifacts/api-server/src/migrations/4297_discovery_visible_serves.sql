BEGIN;
ALTER TABLE public.rank_events ADD COLUMN first_visible_at timestamptz;
-- Bind a viewport observation to one canonical served row, including after an
-- outcome update. Conflicting recommendation identities never receive credit.
CREATE FUNCTION public.discovery_note_visible(actor uuid,item text,surface_name text,token text,load_session uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE found_id uuid;
BEGIN
 SELECT (array_agg(r.id))[1] INTO found_id FROM public.rank_events r
 WHERE r.user_id=actor AND r.recommendation_id=token AND r.surface=surface_name
 HAVING count(*)=1 AND bool_and(r.item_id=item AND (load_session IS NULL OR r.session_id=load_session));
 IF found_id IS NULL THEN RETURN false; END IF;
 UPDATE public.rank_events SET first_visible_at=coalesce(first_visible_at,statement_timestamp())
 WHERE id=found_id AND user_id=actor AND item_id=item AND recommendation_id=token AND surface=surface_name;
 RETURN FOUND;
END; $$;
REVOKE ALL ON FUNCTION public.discovery_note_visible(uuid,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_note_visible(uuid,text,text,text,uuid) TO service_role;
COMMIT;
