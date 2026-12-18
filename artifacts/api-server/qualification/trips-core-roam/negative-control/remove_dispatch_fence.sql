-- NEGATIVE CONTROL ONLY. Applied to a throwaway lab template (tcr_tpl_fault),
-- never proposed. It removes the late-execution fence that roam_coordinate
-- checks after the native owner's waits, so a dispatch that waited while the
-- Trips review was withdrawn would commit. The checker must reject R1a.
BEGIN;
CREATE OR REPLACE FUNCTION public.trail_dispatch_current(worker uuid, link_key uuid, effect uuid, worker_claim uuid, phase text)
RETURNS boolean LANGUAGE sql SET search_path TO 'pg_catalog','public' AS $$ SELECT true $$;
COMMIT;
