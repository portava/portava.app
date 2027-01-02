-- Drain event writers and roll back in descending migration order. Keep every receipt.
BEGIN;
DROP TRIGGER event_standing_guard ON public.event_roles;
DROP TRIGGER event_standing_guard ON public.event_rsvps;
DROP TRIGGER event_standing_guard ON public.event_waitlist;
DROP FUNCTION public.event_guard_standing();
DELETE FROM public.schema_migration_ledger WHERE filename='4356_event_admission_standing.sql';
COMMIT;
