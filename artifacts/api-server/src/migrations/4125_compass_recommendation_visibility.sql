BEGIN;
ALTER TABLE public.compass_served_recommendations ADD COLUMN first_visible_at timestamptz;
CREATE FUNCTION public.compass_note_visible(actor uuid,item text,token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.compass_served_recommendations r
 SET first_visible_at=coalesce(r.first_visible_at,statement_timestamp())
 WHERE r.user_id=actor AND r.item_id=item AND r.recommendation_id=token;
 RETURN FOUND;
END; $$;
REVOKE ALL ON FUNCTION public.compass_note_visible(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.compass_note_visible(uuid,text,text) TO service_role;
COMMIT;
