-- Rollback of 4430. Restores the 4343 body of roam_trip_panel, and nothing else.
--
-- It gives no approval and no handover back. Who had approved was not saved, and an approval from before the rollout may
-- come from somebody who had lost the trip. Everyone who still wants to join confirms again in the trip, also after this
-- rollback. Notices stay in people's lists. The app no longer says why the earlier approvals are gone.
--
-- roam_approval_restarts stays on purpose. It is the only mark that approvals started again: without it, installing
-- 4430 once more would end approvals given since. With it, 4430 only puts the panel back.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.roam_trip_panel(uuid,uuid)'))
     IS DISTINCT FROM 'a4f820a9c6b45c48ce17d4b1c08f43b5' THEN
    RAISE EXCEPTION 'roam_trip_panel is not the approval restart body';
  END IF;
END
$guard$;
DO $panel$
DECLARE
  body text:=pg_get_functiondef('public.roam_trip_panel(uuid,uuid)'::regprocedure);
  old_text text:=$a$'links',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_trip_links l$a$;
  new_text text:=$b$'approveAgain',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_approval_restarts r JOIN public.roam_trip_links l ON l.id=r.link
 JOIN public.trip_plan_items s ON s.id=l.stop_id WHERE s.trip_id=trip_key AND actor=ANY(l.people) AND NOT actor=ANY(l.consented)
 AND l.receipt IS NULL AND public.roam_trip_scope(l)),'[]'),
 'links',coalesce((SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.roam_trip_links l$b$;
BEGIN
  IF length(body)-length(replace(body,new_text,''))<>length(new_text) THEN
    RAISE EXCEPTION 'Unexpected text in roam_trip_panel';
  END IF;
  EXECUTE replace(body,new_text,old_text);
  RAISE NOTICE 'reviews whose approvals stay ended: %',(SELECT count(*) FROM public.roam_approval_restarts);
END
$panel$;
DELETE FROM public.schema_migration_ledger WHERE filename='4430_roam_approval_restart.sql';
COMMIT;
