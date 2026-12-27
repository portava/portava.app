-- Undoes 4461_event_community_assignment.sql.
-- AFTER IT ANY SERVER CODE CAN WRITE ASSIGNMENTS AGAIN, without an administrator and without a record. No code does today.
--
-- It refuses, and changes nothing, while there is a line in event_menu_community_assignments: that is the only record of who
-- assigned whom, and why. To stop assigning without losing it, take the right away and leave everything else in place:
--   REVOKE EXECUTE ON FUNCTION public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text) FROM service_role;
-- and give it back with GRANT EXECUTE ... TO service_role.
-- The assignments themselves (event_menu_evidence_actors) are not touched.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.event_menu_community_assignments') IS NULL
     OR to_regprocedure('public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text)') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4461): it is not installed';
  END IF;
  LOCK TABLE public.event_menu_community_assignments IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.event_menu_community_assignments) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4461): there are assignments on record, and this would delete who made them and why';
  END IF;
END $guard$;

DROP FUNCTION public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text);
DROP TABLE public.event_menu_community_assignments;
GRANT INSERT,UPDATE ON public.event_menu_evidence_actors TO service_role;

DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4461_event_community_assignment.sql';
  END IF;
END $receipt$;
COMMIT;
