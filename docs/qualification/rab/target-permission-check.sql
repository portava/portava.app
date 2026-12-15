-- Run through an authorized release connection and retain the database identity,
-- project reference, migration head, and output together. Reads catalog data only.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_database() AS database, current_user AS auditor, current_setting('server_version') AS postgres;
SELECT policyname,roles,cmd,qual FROM pg_policies
 WHERE schemaname='public' AND tablename='rent_buddy_reviews' ORDER BY policyname;

-- Include nested views and materialized views. A security-definer view or
-- independently cached result requires inspection of its definition and refresh.
WITH RECURSIVE downstream(oid,visited) AS (
 SELECT 'public.rent_buddy_reviews'::regclass::oid, ARRAY['public.rent_buddy_reviews'::regclass::oid]
 UNION ALL
 SELECT view.oid, d.visited||view.oid FROM downstream d
 JOIN pg_depend dep ON dep.refclassid='pg_class'::regclass AND dep.refobjid=d.oid AND dep.classid='pg_rewrite'::regclass
 JOIN pg_rewrite rule ON rule.oid=dep.objid JOIN pg_class view ON view.oid=rule.ev_class
 WHERE view.relkind IN ('v','m') AND NOT view.oid=ANY(d.visited)
)
SELECT DISTINCT d.oid::regclass AS relation,c.relkind,c.reloptions,
 has_table_privilege('anon',d.oid,'SELECT') AS anonymous_read,
 has_table_privilege('authenticated',d.oid,'SELECT') AS signed_in_read
 FROM downstream d JOIN pg_class c ON c.oid=d.oid ORDER BY 1;

SELECT r, has_table_privilege(r,'public.rab_segment_correction_terms','SELECT') AS read_finance_terms,
 has_function_privilege(r,'public.rab_review_segment_correction(uuid,uuid,uuid,text[],bigint,text,text,bigint)','EXECUTE') AS decide_correction,
 has_function_privilege(r,'public.rab_payment_case_evidence(uuid)','EXECUTE') AS read_finance_case
 FROM unnest(ARRAY['anon','authenticated','service_role']) r;

DO $$
DECLARE role_name text;
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.rent_buddy_reviews'::regclass)
 THEN RAISE EXCEPTION 'review row security disabled'; END IF;
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_table_privilege(role_name,'public.rab_segment_correction_terms','SELECT,INSERT,UPDATE,DELETE') OR
      has_function_privilege(role_name,'public.rab_review_segment_correction(uuid,uuid,uuid,text[],bigint,text,text,bigint)','EXECUTE') OR
      has_function_privilege(role_name,'public.rab_payment_case_evidence(uuid)','EXECUTE')
   THEN RAISE EXCEPTION 'finance evidence accessible to %',role_name; END IF;
 END LOOP;
END $$;
ROLLBACK;
