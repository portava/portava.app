BEGIN;
-- Pause the shadow readers and new local-evidence opt-ins. Retain action history,
-- first receipts, assignments and the existing list, hide and consent owners.
REVOKE EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
