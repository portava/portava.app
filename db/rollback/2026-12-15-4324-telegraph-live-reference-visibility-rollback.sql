BEGIN;

-- Roll back only after disabling live sharing and draining the writers.
-- If any reference is retained, leave the restriction in place through
-- application rollback. Never remove history to make rollback possible.
LOCK TABLE public.messages IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF row_security_active('public.messages'::regclass)
     OR NOT EXISTS (SELECT FROM public.feature_flags
         WHERE flag='telegraph_live_references_enabled' AND enabled IS FALSE FOR SHARE)
     OR EXISTS (SELECT FROM public.messages WHERE subtype='live_reference')
  THEN RAISE EXCEPTION 'Keep live reference protection until sharing is disabled and no references remain'; END IF;
END $guard$;

DROP POLICY messages_live_reference_service_read ON public.messages;

DELETE FROM public.schema_migration_ledger WHERE filename='4324_telegraph_live_reference_visibility.sql';
COMMIT;
