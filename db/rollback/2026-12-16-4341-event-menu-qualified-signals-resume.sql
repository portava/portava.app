BEGIN;
-- After checking 4341 against the reviewed receipt, owner bodies and grants.
REVOKE EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint) TO service_role;
-- Verify in this transaction so a refusal also takes the grant back. Three definitions come from
-- src/scripts/lib/migrationSqlBlocks.ts, two are the text of 4341.
DO $verify$
DECLARE target text; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.publish_event_menu(text,uuid,uuid,uuid,jsonb)','e52543893b2359f9401159641b0e380bb160b05ad167907325253848f61b4717'),
   ('public.read_event_menu_owner_4085(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)','1ebf9ebff8b305fd0d6aa2bbe0502934c9e2b64f427e47d2b0ecdff3baca7241'),
   ('public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)','d986f56ca2ea7067653235191aded2260fbad007e1b369f2c461eb813b403ded')
 ) AS patched(proc,digest) LOOP
   IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(target)
     AND encode(sha256(convert_to(pg_get_functiondef(oid),'UTF8')),'hex')=expected
     AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE'))
   THEN RAISE EXCEPTION 'Unexpected event menu owner %',target; END IF;
 END LOOP;
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.event_menu_qualified_signals(uuid[],bigint,bigint)','50d692b357c4eab5d69659f005598b73df9828908a1897a87de79c1c8b108d5d'),
   ('public.event_menu_stamp_evidence()','0df592cf9364e239ca7c8aba1905d37c7523b6121a93e77d56f547a288cacd4e')
 ) AS bodies(proc,digest) LOOP
   IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure(target) AND NOT prosecdef
     AND 'search_path=pg_catalog, public'=ANY(proconfig) AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')=expected
     AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE'))
   THEN RAISE EXCEPTION 'Unexpected event menu owner %',target; END IF;
 END LOOP;
END $verify$;
COMMIT;
