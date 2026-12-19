-- Read-only 4355 release evidence. Compare against the integrated candidate's
-- own disposable replay in the same PostgreSQL major version. Include host
-- project, environment, candidate SHA and migration ledger in the receipt.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SELECT current_database(), current_setting('server_version_num'), transaction_timestamp();
WITH required(signature) AS (VALUES
  ('public.discovery_note_visible(uuid,text,text,text,uuid)'),
  ('public.discovery_community_write_guard()'),
  ('public.discovery_exclusion_write()'),
  ('public.discovery_save_community_place(uuid,uuid)'),
  ('public.rank_events_record_outcome_receipt()')
)
SELECT r.signature, pg_get_userbyid(p.proowner) owner, p.prorettype::regtype result,
  p.provolatile, p.prosecdef, p.proconfig,
  has_function_privilege('anon',p.oid,'EXECUTE') anon,
  has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated,
  has_function_privilege('service_role',p.oid,'EXECUTE') service_role,
  encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') definition_sha256
FROM required r LEFT JOIN pg_proc p ON p.oid=to_regprocedure(r.signature) ORDER BY 1;
WITH required(relation,trigger_name) AS (VALUES
  ('public.rank_events','discovery_community_rank_write'),
  ('public.rank_events','rank_events_outcome_receipt'),
  ('public.discovery_place_saves','discovery_community_bookmark_write'),
  ('public.blocks','discovery_block_write'),('public.user_mutes','discovery_mute_write')
)
SELECT r.relation,r.trigger_name,t.tgenabled,pg_get_triggerdef(t.oid) definition
FROM required r LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(r.relation) AND t.tgname=r.trigger_name
ORDER BY 1,2;
SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,
  pg_get_userbyid(c.relowner) owner,
  has_table_privilege('service_role',c.oid,'SELECT') service_read,
  has_table_privilege('service_role',c.oid,'INSERT') service_insert,
  has_table_privilege('service_role',c.oid,'UPDATE') service_update
FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND
 c.relname IN ('discovery_places','discovery_place_saves','rank_events','rank_event_outcome_receipts','profiles','blocks','user_mutes')
ORDER BY 1;
SELECT tablename,policyname,roles,cmd,qual,with_check FROM pg_policies
WHERE schemaname='public' AND tablename IN ('discovery_place_saves','discovery_places','rank_events')
ORDER BY 1,2;
SELECT t.relname, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid)
FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid
WHERE t.relnamespace='public'::regnamespace AND t.relname IN
 ('discovery_places','discovery_place_saves','rank_event_outcome_receipts','blocks','user_mutes','profiles')
 AND i.indisunique ORDER BY 1,4;
COMMIT;
