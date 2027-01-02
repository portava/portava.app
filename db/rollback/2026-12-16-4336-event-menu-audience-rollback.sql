BEGIN;
-- Operational rollback. Pause and drain attributed event actions first.
-- Never restore 4263's unguarded writes or delete historical response bindings.
-- Keep ordinary event reads and unrelated owners available.
REVOKE EXECUTE ON FUNCTION public.event_menu_current_sources(uuid,uuid[]),
 public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[]),
 public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz),
 public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid),
 public.event_menu_owned_save(uuid,uuid,uuid,uuid),
 public.event_menu_kernel_add(jsonb,uuid,uuid,timestamptz),
 public.event_menu_legacy_add(uuid,uuid,uuid,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
