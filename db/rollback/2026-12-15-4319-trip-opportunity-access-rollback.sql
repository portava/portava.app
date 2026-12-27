BEGIN;
LOCK TABLE public.event_menu_contexts IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE editor text:=pg_get_functiondef('public.event_menu_session_editor(uuid,uuid,text,uuid,text,text)'::regprocedure);
BEGIN
 IF strpos(editor,'c.requirements,c.hidden_ids,c.share_access')=0 THEN RAISE EXCEPTION 'Session editor changed'; END IF;
 EXECUTE replace(editor,'c.requirements,c.hidden_ids,c.share_access','c.requirements,c.hidden_ids');
END; $$;
DROP VIEW public.trip_opportunity_place_access, public.trip_opportunity_access;
DROP TRIGGER revoke_trip_opportunity_access ON public.trip_members;
DROP FUNCTION public.revoke_trip_opportunity_access();
DROP FUNCTION public.publish_trip_access_session(text,uuid,uuid,uuid,jsonb);
-- A later rollout requires renewed opt-in. Preserve the sessions and their original terms.
ALTER TABLE public.event_menu_contexts DROP COLUMN share_access;
DELETE FROM public.schema_migration_ledger WHERE filename='4319_trip_opportunity_access.sql';
COMMIT;
