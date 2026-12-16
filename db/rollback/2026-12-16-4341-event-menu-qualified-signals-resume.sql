BEGIN;
-- After checking 4341 against the reviewed receipt, owner bodies and grants.
REVOKE EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint) TO service_role;
COMMIT;
