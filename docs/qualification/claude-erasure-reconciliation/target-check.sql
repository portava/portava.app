-- Is this database safe to run the current account-deletion worker against?
--
-- Read-only, and the transaction enforces it. It prints one JSON object of
-- counts and object names: no person, request, token, path or vendor reference.
-- Run it as a role that can read pg_catalog and public.user_deletion_requests:
--   psql "$TARGET_URL" -X -At -v ON_ERROR_STOP=1 -f target-check.sql
--
-- `blocked`            a retired scheduler object (4365 or 4366) is present, or the
--                      terminal protocol (4043) is missing. Do not run a deletion.
-- `review_receipts`    the schema is right, and at least one receipt needs a person.
--                      Open each in GET /admin/deletion-requests/:id/reconciliation.
-- `clear`              neither.
BEGIN TRANSACTION READ ONLY;
WITH retired AS (
  SELECT 'function '||p.proname AS object FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('account_deletion_transition','account_deletion_auth_checkpoint','account_deletion_auth_due')
  UNION ALL
  SELECT 'column user_deletion_requests.'||a.attname FROM pg_attribute a
    WHERE a.attrelid=to_regclass('public.user_deletion_requests') AND a.attname='auth_check_after' AND NOT a.attisdropped
  UNION ALL
  -- A ledger may not exist, and naming a missing table fails the whole query.
  SELECT 'ledger '||ledger.name FROM (VALUES
      ('public.schema_migration_ledger','SELECT count(*) AS n FROM public.schema_migration_ledger l WHERE to_jsonb(l)::text ~ ''436[56]_account_deletion'''),
      ('supabase_migrations.schema_migrations','SELECT count(*) AS n FROM supabase_migrations.schema_migrations l WHERE to_jsonb(l)::text ~ ''436[56]_account_deletion''')) AS ledger(name,probe)
    WHERE CASE WHEN to_regclass(ledger.name) IS NULL THEN false
      ELSE (xpath('/row/n/text()',query_to_xml(ledger.probe,false,true,'')))[1]::text::bigint>0 END
), protocol AS (
  SELECT to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)') IS NOT NULL
    AND to_regprocedure('public.settle_account_auth_deletion(uuid,uuid,uuid,text)') IS NOT NULL
    AND EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.user_deletion_requests') AND attname='execution_subject_id' AND NOT attisdropped) AS ready
), receipt AS (
  -- Columns newer than 2133 are read through jsonb, so an older target still answers.
  SELECT r.status, r.user_id, to_jsonb(r) AS j FROM public.user_deletion_requests r
), classed AS (
  SELECT CASE
      WHEN status='completed' AND j->>'failure_code'='auth_delete_confirmed' AND user_id IS NULL THEN NULL
      WHEN status IN ('completed','executed') THEN 'completed_without_confirmed_identity_removal'
      WHEN status='executing' AND j->>'execution_lease_expires_at' IS DISTINCT FROM 'infinity' THEN 'claimed_under_a_retired_lease'
      WHEN status='executing' AND j->>'execution_subject_id' IS NOT NULL THEN 'identity_deletion_dispatched'
      WHEN status='executing' THEN 'claimed_and_never_reported_back'
      WHEN status IN ('pending','failed') AND user_id IS NULL THEN 'person_missing'
      WHEN status IN ('pending','failed') AND COALESCE(j->>'recovery_verified','false')<>'true' THEN 'from_before_recovery'
      WHEN status='failed' AND j->>'worker_version' IS NULL THEN 'earlier_removals_unknown'
    END AS needs, j->>'worker_version' AS worker FROM receipt
), blocked_identity AS (
  -- Already dispatched, and refused by the default Saved collection (0071).
  SELECT count(*) AS n FROM receipt r WHERE r.status='executing' AND r.j->>'execution_subject_id' IS NOT NULL
    AND EXISTS(SELECT 1 FROM public.collections c WHERE c.owner_id::text=r.j->>'execution_subject_id' AND c.is_default)
)
SELECT jsonb_build_object(
  'verdict', CASE WHEN EXISTS(SELECT 1 FROM retired) OR NOT (SELECT ready FROM protocol) THEN 'blocked'
    WHEN EXISTS(SELECT 1 FROM classed WHERE needs IS NOT NULL) THEN 'review_receipts' ELSE 'clear' END,
  'retired_objects', (SELECT COALESCE(jsonb_agg(object ORDER BY object),'[]') FROM retired),
  'terminal_protocol_ready', (SELECT ready FROM protocol),
  'receipts_needing_review', (SELECT COALESCE(jsonb_object_agg(needs,n),'{}') FROM (SELECT needs,count(*) AS n FROM classed WHERE needs IS NOT NULL GROUP BY needs) c),
  'dispatched_and_held_by_a_saved_collection', (SELECT n FROM blocked_identity),
  'worker_versions', (SELECT COALESCE(jsonb_object_agg(version,n),'{}') FROM (SELECT COALESCE(split_part(worker,'+',1),'none') AS version,count(*) AS n FROM classed GROUP BY 1) v)
);
ROLLBACK;
