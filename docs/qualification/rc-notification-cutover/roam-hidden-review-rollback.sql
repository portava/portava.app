-- Undo the proposal change. A retired review must never regain its old permissions.
BEGIN;
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DO $undo$
DECLARE current_owner text:=pg_get_functiondef('public.roam_trip_action(uuid,uuid,text,jsonb)'::regprocedure);
  anchor text:=$new$IF public.roam_insert_trip_review(l) THEN RETURN '{"error":"review_selection_again"}'; END IF;$new$;
BEGIN
  IF length(current_owner)-length(replace(current_owner,anchor,''))<>length(anchor)
    THEN RAISE EXCEPTION 'CB154 rollback needs the patched proposal owner'; END IF;
  EXECUTE replace(current_owner,anchor,$old$INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
  VALUES(l.id,l.stop_id,l.stop_version,l.outing_id,l.checkpoint,l.booker,l.people) ON CONFLICT DO NOTHING;$old$);
END $undo$;
DROP FUNCTION public.roam_insert_trip_review(public.roam_trip_links);
COMMIT;
