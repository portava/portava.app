BEGIN;
-- Resume only with the reviewed code and original permission boundaries.
DO $verify$
DECLARE target regprocedure; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.event_menu_current_sources(uuid,uuid[])'::regprocedure,'92c2728dae035f4dfda6c6fb4860ce93f2da61d1c39e4b61b226a3d577b9d6a8'),
   ('public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[])'::regprocedure,'6f65dcdc69069908797d6184ffbc85dfa93f6fd243cbfa4058d9a101d7b786f6'),
   ('public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)'::regprocedure,'002de244a30d98358f08587ace6d0a4bc0f403c76d08f81b46870fda003f5155'),
   ('public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid)'::regprocedure,'ec51301724cdd8ce332fb7361e841f4d2552abb058ecd7d8c226b0c811de8450'),
   ('public.event_menu_owned_save(uuid,uuid,uuid,uuid)'::regprocedure,'04627a57650c95206253b37a3634d0060680ba0214baf5136d3e043f2a179e30'),
   ('public.event_menu_kernel_add(jsonb,uuid,uuid,timestamptz)'::regprocedure,'91deeab04fc1ad340f5e8c848d66b7a10fcd3182c810e1d0ffdce1596c022e3b'),
   ('public.event_menu_legacy_add(uuid,uuid,uuid,timestamptz,jsonb)'::regprocedure,'724a88529045841dde60554abe5546735018c89b96e8fb63b48b3cc8a3492bcb')
 ) AS bodies(proc,digest) LOOP
   IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target AND NOT prosecdef
        AND 'search_path=pg_catalog, public'=ANY(proconfig))
      IS DISTINCT FROM expected OR has_function_privilege('anon',target,'EXECUTE')
      OR has_function_privilege('authenticated',target,'EXECUTE') THEN
     RAISE EXCEPTION 'Unexpected event menu owner %',target;
   END IF;
 END LOOP;
END $verify$;
GRANT EXECUTE ON FUNCTION public.event_menu_current_sources(uuid,uuid[]),
 public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[]),
 public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz),
 public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid),
 public.event_menu_owned_save(uuid,uuid,uuid,uuid),
 public.event_menu_kernel_add(jsonb,uuid,uuid,timestamptz),
 public.event_menu_legacy_add(uuid,uuid,uuid,timestamptz,jsonb)
 TO service_role;
COMMIT;
