-- Read-only after apply. Require one row with every check true before deploying A.
WITH expected(filename,digest) AS (VALUES
 ('4399_client_database_access.sql','608366dea1730fff4b578614948397bbe375c2168ada3b506efbe091278ee3c7'),
 ('4410_story_publication_receipts.sql','483aca39c615cfc6bba2f7aaaafa0e78ff75d3c9c53d7593fafee1ff2cdcae3e'))
SELECT (SELECT count(*)=2 FROM expected e JOIN public.schema_migration_ledger l
        ON l.filename=e.filename AND l.checksum=e.digest) AS receipts_match,
 NOT EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated']) r
   WHERE has_any_column_privilege(r,'public.stories','INSERT')
      OR has_any_column_privilege(r,'public.story_publication_receipts','SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(r,'public.story_publication_receipts','DELETE,TRUNCATE,TRIGGER')
      OR has_function_privilege(r,'public.publish_story(uuid,uuid,text,jsonb)','EXECUTE')
      OR has_function_privilege(r,'public.cancel_story_publication(uuid,uuid,text)','EXECUTE')) AS clients_closed,
 has_function_privilege('service_role','public.publish_story(uuid,uuid,text,jsonb)','EXECUTE')
 AND has_function_privilege('service_role','public.cancel_story_publication(uuid,uuid,text)','EXECUTE') AS server_ready,
 EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.stories'::regclass
   AND tgname='stories_record_publication' AND tgenabled IN ('O','A')
   AND tgfoid='public.record_story_publication()'::regprocedure) AS trigger_ready,
 EXISTS (SELECT FROM pg_class WHERE oid='public.story_publication_receipts'::regclass AND relrowsecurity) AS rls_enabled,
 NOT EXISTS (SELECT FROM public.stories s WHERE public.story_upload_key(s.owner_id,s.media_url) IS NOT NULL
   AND NOT EXISTS (SELECT FROM public.story_publication_receipts r WHERE r.owner_id=s.owner_id
   AND r.upload_key=public.story_upload_key(s.owner_id,s.media_url))) AS uploads_covered;
