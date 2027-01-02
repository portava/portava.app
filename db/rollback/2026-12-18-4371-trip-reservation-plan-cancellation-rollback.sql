BEGIN;
-- Drain cancellation requests before rollback. Completed events and notes remain.
DO $calendar$
DECLARE
 definition text:=pg_get_functiondef('public.trip_group_plan_calendar_entries(uuid,uuid,bigint,bigint,uuid[])'::regprocedure);
 original text:=$old$WHERE i.trip_id=target AND NOT (i.id=ANY(excluded)) AND i.removed_at IS NULL
 AND NOT (i.source_type IS NOT DISTINCT FROM 'manual' AND EXISTS (
   SELECT FROM public.trip_reservations cancelled WHERE cancelled.trip_id=target
   AND cancelled.id::text=i.source_id AND cancelled.status='cancelled'))$old$;
 replacement text:=$new$WHERE i.trip_id=target AND NOT (i.id=ANY(excluded)) AND i.removed_at IS NULL$new$;
BEGIN
 IF (length(definition)-length(replace(definition,original,'')))<>length(original) THEN
   RAISE EXCEPTION '4371 unexpected Trips calendar definition';
 END IF;
 EXECUTE replace(definition,original,replacement);
END $calendar$;
DROP FUNCTION public.trip_cancel_reviewed_reservation(uuid,uuid,uuid,bigint,uuid,bigint);
DELETE FROM public.schema_migration_ledger WHERE filename='4371_trip_reservation_plan_cancellation.sql';
COMMIT;
