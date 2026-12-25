-- Is this database safe to run the current account-deletion worker against?
--
-- Read-only, and the transaction enforces it. It prints one JSON object of
-- counts and object names: no person, request, token, path or vendor reference.
-- Run it as the database owner. Any other role needs BYPASSRLS, USAGE on schema
-- auth, EXECUTE on both account_deletion_terminal_ready functions, on
-- account_deletion_rules_ready, account_deletion_checks_ready, account_trail_payment_needs_operator and media_permanent_purge_paths, and SELECT on user_deletion_requests, collections,
-- any migration ledger, trip_reservations, rent_buddy_profiles, media_assets,
-- media_asset_lifecycle_events, post_media, identity_copies_unconfirmed, account_deletion_receipt_checks and the tables under
-- `open_deletions_with_unread_records`.
-- A role without one of them gets an error, never a count of nothing:
--   psql "$TARGET_URL" -X -At -v ON_ERROR_STOP=1 -f target-check.sql
--
-- `blocked`            a retired scheduler object (4365 or 4366) is present, the
--                      worker's own gate says no, removing an identity would not
--                      remove its profile, the key from a trip to its owner does
--                      anything but empty the owner, or the app's public key can still
--                      write a table past the server (4399). Do not run a deletion.
-- `review_receipts`    the schema is right, and at least one receipt needs a person.
--                      Open each in GET /admin/deletion-requests/:id/reconciliation.
--                      A finished one with a mark counts until somebody closes it
--                      (GET /admin/deletion-receipts).
--                      Includes Buddy owners whose rescue hold cannot be checked,
--                      media records with a file that would stop the deletion of
--                      their person, and posts with a file it would leave behind.
-- `clear`              neither. Check that `receipts` is the number you expect.
BEGIN TRANSACTION READ ONLY;
SET LOCAL row_security = off;
WITH retired AS (
  SELECT 'function '||p.proname AS object FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('account_deletion_transition','account_deletion_auth_checkpoint','account_deletion_auth_due')
  UNION ALL
  SELECT 'column user_deletion_requests.'||a.attname FROM pg_attribute a
    WHERE a.attrelid=to_regclass('public.user_deletion_requests') AND a.attname='auth_check_after' AND NOT a.attisdropped
  UNION ALL
  -- A ledger may not exist, and naming a missing table fails the whole query. The
  -- Supabase CLI keeps the number and the name apart, and the SQL beside them.
  SELECT 'ledger '||ledger.name FROM (VALUES
      ('public.schema_migration_ledger','SELECT count(*) AS n FROM public.schema_migration_ledger l WHERE to_jsonb(l)->>''version'' IN (''4365'',''4366'') OR (to_jsonb(l)-''statements'')::text ~ ''(436[56]_account_deletion|account_deletion_transition|account_deletion_receipt_recovery)'''),
      ('supabase_migrations.schema_migrations','SELECT count(*) AS n FROM supabase_migrations.schema_migrations l WHERE to_jsonb(l)->>''version'' IN (''4365'',''4366'') OR (to_jsonb(l)-''statements'')::text ~ ''(436[56]_account_deletion|account_deletion_transition|account_deletion_receipt_recovery)''')) AS ledger(name,probe)
    WHERE CASE WHEN to_regclass(ledger.name) IS NULL THEN false
      ELSE (xpath('/row/n/text()',query_to_xml(ledger.probe,false,true,'')))[1]::text::bigint>0 END
), protocol AS (
  -- The worker's own gate (4043 and later, and the rules of 4402, 4403 and 4411). A missing
  -- function must not fail the query, and no answer is a refusal, as it is to the worker.
  SELECT COALESCE(CASE WHEN to_regprocedure('public.account_deletion_terminal_ready(integer)') IS NULL THEN false
      ELSE (xpath('/row/ok/text()',query_to_xml('SELECT public.account_deletion_terminal_ready(4) AS ok',false,true,'')))[1]::text='true' END,false)
    AND COALESCE(CASE WHEN to_regprocedure('public.account_deletion_rules_ready()') IS NULL THEN false
      ELSE (xpath('/row/ok/text()',query_to_xml('SELECT public.account_deletion_rules_ready() AS ok',false,true,'')))[1]::text='true' END,false)
    AND COALESCE(CASE WHEN to_regprocedure('public.account_deletion_checks_ready()') IS NULL THEN false
      ELSE (xpath('/row/ok/text()',query_to_xml('SELECT public.account_deletion_checks_ready() AS ok',false,true,'')))[1]::text='true' END,false)
    -- 4411: the question itself, asked for nobody, and the two triggers that ask it in the database as well.
    AND COALESCE(CASE WHEN to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NULL THEN false
      ELSE has_function_privilege('service_role',to_regprocedure('public.account_trail_payment_needs_operator(uuid)'),'EXECUTE')
        AND (xpath('/row/ok/text()',query_to_xml('SELECT public.account_trail_payment_needs_operator(''00000000-0000-0000-0000-000000000000'') AS ok',false,true,'')))[1]::text='false' END,false)
    AND (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid=to_regclass('public.user_deletion_requests')
      AND tgfoid=to_regprocedure('public.refuse_deletion_while_operator_needed()')
      AND tgname IN ('refuse_claim_while_operator_needed','refuse_identity_deletion_while_operator_needed'))=2 AS ready,
    EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND conrelid=to_regclass('public.profiles') AND confrelid=to_regclass('auth.users')
      AND confdeltype='c' AND convalidated) AS profile_follows,
    -- A trip stays without its owner (2139). Where this key still cascades, the trip
    -- goes as well, and its own records refuse that once everything else is erased.
    (SELECT count(*) FILTER (WHERE confdeltype='n' AND convalidated)=1 AND count(*)=1 FROM pg_constraint WHERE contype='f' AND conrelid=to_regclass('public.trips') AND conkey=ARRAY[
      (SELECT attnum FROM pg_attribute WHERE attrelid=to_regclass('public.trips') AND attname='owner_id' AND NOT attisdropped)]) AS trip_stays
), written_directly AS (
  -- An account that is being deleted is refused by the server only. A table that the app's public key can write is written
  -- past it. 4399 closes them all but `site_waitlist`, which belongs to the launch page and names no account. Rights are
  -- counted, whatever a policy would say. A database without these two roles has none.
  SELECT count(DISTINCT c.oid) AS n FROM pg_class c JOIN pg_roles r ON r.rolname IN ('anon','authenticated')
  WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f') AND c.relname<>'site_waitlist'
    AND (has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE'))
    AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
), receipt AS (
  -- Columns newer than 2133 are read through jsonb, so an older target still answers.
  SELECT r.status, r.user_id, to_jsonb(r) AS j FROM public.user_deletion_requests r
), closed AS (
  -- Finished deletions that an administrator looked at (4403).
  SELECT unnest(CASE WHEN to_regclass('public.account_deletion_receipt_checks') IS NULL THEN '{}'
    ELSE xpath('//id/text()',query_to_xml('SELECT deletion_request_id AS id FROM public.account_deletion_receipt_checks',false,false,'')) END)::text AS id
), stamped AS (
  -- A stamp from 2026-12-18.3 on records what an attempt could not confirm. One
  -- that names anything else vouches for nothing, as readReceiptStamp has it.
  SELECT status, user_id, j, j->>'worker_version' AS worker, COALESCE(substring(j->>'worker_version' FROM '\+(.*)$'),'') AS caveats,
    COALESCE((regexp_match(j->>'worker_version','^(\d{4})-(\d{2})-(\d{2})\.(\d+)(?:\+(?:earlier-counts-unknown|generated-copy-unconfirmed|identity-copy-unconfirmed|identity-requests-unrecorded|storage-unconfirmed)(?:\.(?:earlier-counts-unknown|generated-copy-unconfirmed|identity-copy-unconfirmed|identity-requests-unrecorded|storage-unconfirmed))*)?$'))::numeric[]>=ARRAY[2026,12,18,3]::numeric[],false) AS records_caveats,
    EXISTS(SELECT 1 FROM closed WHERE closed.id=j->>'deletion_request_id') AS closed
  FROM receipt
), classed AS (
  SELECT CASE
      WHEN status='completed' AND j->>'failure_code'='auth_delete_confirmed' AND user_id IS NULL THEN
        CASE WHEN closed THEN NULL WHEN caveats ~ '(storage-unconfirmed|identity-|generated-copy-unconfirmed)' THEN 'finished_with_unconfirmed_copies' WHEN NOT records_caveats THEN 'finished_before_outcomes_were_recorded'
          WHEN caveats<>'' THEN 'finished_with_unknown_counts' END
      WHEN status IN ('completed','executed') THEN 'completed_without_confirmed_identity_removal'
      WHEN status='executing' AND j->>'execution_lease_expires_at' IS DISTINCT FROM 'infinity' THEN 'claimed_under_a_retired_lease'
      WHEN status='executing' AND j->>'execution_subject_id' IS NOT NULL THEN 'identity_deletion_dispatched'
      WHEN status='executing' THEN 'claimed_and_never_reported_back'
      WHEN status IN ('pending','failed') AND user_id IS NULL THEN 'person_missing'
      WHEN status IN ('pending','failed') AND COALESCE(j->>'recovery_verified','false')<>'true' THEN 'from_before_recovery'
      WHEN status='failed' AND (caveats LIKE '%earlier-counts-unknown%' OR NOT records_caveats AND (worker IS DISTINCT FROM '2026-12-18.2' OR (j->>'retry_count')::int>1)) THEN 'earlier_removals_unknown'
      WHEN status='failed' AND caveats ~ '(storage-unconfirmed|identity-|generated-copy-unconfirmed)' THEN 'failed_with_unconfirmed_copies'
      -- The vendor may have been asked already. Check there before any retry.
      WHEN status='failed' AND NOT records_caveats THEN 'failed_without_a_vendor_record'
    END AS needs, worker FROM stamped
), unread AS (
  -- Commitments the service role cannot read, held by somebody with an open deletion.
  SELECT name, (xpath('/row/n/text()',query_to_xml(format('SELECT count(DISTINCT r.user_id) AS n FROM public.user_deletion_requests r JOIN %s x ON %s
      WHERE r.status IN (''pending'',''failed'',''executing'')',rel,owned),false,true,'')))[1]::text::bigint AS n
  FROM (VALUES ('trail_trip_funding','public.trail_party_funding','x.payer=r.user_id'),
      ('roam_outings','public.roam_occurrences','x.host_id=r.user_id'), ('roam_parties','public.roam_parties','x.booker_id=r.user_id'),
      ('roam_trip_links','public.roam_trip_links','x.booker=r.user_id'),
      ('trip_reservation_links','public.trip_reservation_links','EXISTS(SELECT 1 FROM public.trip_reservations t WHERE t.id=x.reservation AND t.user_id=r.user_id)'),
      ('rent_a_buddy_rescue_replies','public.rab_rescue_responses','EXISTS(SELECT 1 FROM public.rent_buddy_profiles b WHERE b.id=x.buddy AND b.user_id=r.user_id)')) AS t(name,rel,owned)
  WHERE to_regclass(rel) IS NOT NULL
), buddy_hold AS (
  -- The worker selects buddy even if there are no replies. Counting matching
  -- replies as the database owner misses this refusal. A database predating
  -- the feature has no such hold. Never infer visibility from another column.
  SELECT CASE WHEN to_regclass('public.rab_rescue_responses') IS NULL
      OR to_regclass('public.rent_buddy_profiles') IS NULL THEN 0
    WHEN EXISTS (
      SELECT 1 FROM pg_class c
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='buddy' AND NOT a.attisdropped
        JOIN pg_roles r ON r.rolname='service_role'
      WHERE c.oid=to_regclass('public.rab_rescue_responses')
        AND has_schema_privilege(r.oid,c.relnamespace,'USAGE')
        AND has_column_privilege(r.oid,c.oid,a.attnum,'SELECT')
        AND (NOT c.relrowsecurity OR r.rolbypassrls OR r.rolsuper)
    ) THEN 0
    ELSE (xpath('/row/n/text()',query_to_xml(
      'SELECT count(DISTINCT r.user_id) AS n FROM public.user_deletion_requests r
       JOIN public.rent_buddy_profiles b ON b.user_id=r.user_id
       WHERE r.status IN (''pending'',''failed'',''executing'')',false,true,'')))[1]::text::bigint
  END AS n
), blocked_identity AS (
  -- Already dispatched, and refused by the default Saved collection (0071).
  SELECT count(*) AS n FROM receipt r WHERE r.status='executing' AND r.j->>'execution_subject_id' IS NOT NULL
    AND EXISTS(SELECT 1 FROM public.collections c WHERE c.owner_id::text=r.j->>'execution_subject_id' AND c.is_default)
), media_record AS (
  -- The worker asks the database for every object of a media record (4041) and holds
  -- the account, for its owner and its uploader alike, over one entry it may not
  -- take: an empty one, a malformed one, escaped dots included, or one that carries neither the person's id
  -- nor the key of that record (purgePaths.ts). An older database has no such list,
  -- and the list leaves out an empty thumbnail, over which the worker stops as well.
  -- It also stops over a bucket name, a size or a version that the removal refuses.
  -- A sign outside the first 65,536 counts twice in a length, as it does there.
  -- `renamed`: a name that an address reads differently, so Storage may have the file
  -- under another one. Whether somebody else has that one is for a person to look at.
  SELECT (xpath('/row/n/text()',found))[1]::text::bigint AS n, (xpath('/row/renamed/text()',found))[1]::text::bigint AS renamed
  FROM query_to_xml(format($list$SELECT count(DISTINCT m.id) FILTER (WHERE held) AS n, count(DISTINCT m.id) FILTER (WHERE f.path ~* '[?#]|%%[0-9a-f]{2}| $') AS renamed
      FROM public.media_assets m CROSS JOIN LATERAL (SELECT m.owner_user_id AS person UNION SELECT m.uploader_user_id) p CROSS JOIN LATERAL %s AS f(path)
      CROSS JOIN LATERAL (SELECT (m.storage_bucket !~ '^[a-z0-9][a-z0-9-]{0,62}$' OR m.size_bytes NOT BETWEEN 0 AND 9007199254740991 OR m.version<1
        OR f.path IS NULL OR char_length(f.path)+char_length(regexp_replace(f.path,'[^\U00010000-\U0010ffff]','','g'))>2048 OR f.path ~ '[\\[:cntrl:]]' OR f.path ~* '(^|/|%%2f)([.]|%%2e){0,2}(/|%%2f|$)'
        OR (lower(split_part(f.path,'/',CASE WHEN split_part(f.path,'/',1) IN ('stories','memories','avatars','covers') THEN 2 ELSE 1 END))<>p.person::text
          AND f.path !~ ('^(_recovered/'||m.id||'/[0-9a-f-]{36}/(original[.][a-z0-9]+|objects/[0-9a-f]{64})|_retained/'||m.id||'/[0-9a-f-]{36}/original|manual-captions/'||m.id||'/v[1-9][0-9]*-[0-9a-f]{64}[.]json)$'))) AS held) h
      WHERE p.person IS NOT NULL$list$,
    CASE WHEN to_regprocedure('public.media_permanent_purge_paths(uuid)') IS NULL THEN '(SELECT m.storage_path UNION ALL SELECT m.thumbnail_path WHERE m.thumbnail_path IS NOT NULL)'
      ELSE '(SELECT listed FROM public.media_permanent_purge_paths(m.id) listed UNION ALL SELECT m.thumbnail_path WHERE m.thumbnail_path='''')' END),false,true,'') AS found
), post_file AS (
  -- A post's row holds nobody by itself. Its file is kept, and the receipt says so
  -- where the path does not name the person: a restored file names its record only.
  SELECT count(DISTINCT m.id) FILTER (WHERE strange) AS n, count(DISTINCT m.id) FILTER (WHERE f.path ~* '[?#]|%[0-9a-f]{2}| $') AS renamed
  FROM public.post_media m CROSS JOIN LATERAL (VALUES (NULLIF(m.storage_path,'')),(NULLIF(m.thumbnail_storage_path,'')),(NULLIF(m.feed_storage_path,''))) f(path) CROSS JOIN LATERAL (SELECT CASE
    WHEN f.path ~ '^_recovered/[0-9a-f-]{36}/[0-9a-f-]{36}/(original[.][a-z0-9]+|objects/[0-9a-f]{64})$' THEN EXISTS(SELECT 1 FROM public.media_assets a
      WHERE a.id::text=split_part(f.path,'/',2) AND a.owner_user_id IS DISTINCT FROM m.user_id AND a.uploader_user_id IS DISTINCT FROM m.user_id)
    ELSE f.path ~* '(^|/|%2f)([.]|%2e){1,2}(/|%2f|$)'
      OR lower(split_part(f.path,'/',CASE WHEN split_part(f.path,'/',1) IN ('stories','memories','avatars','covers') THEN 2 ELSE 1 END))<>m.user_id::text END AS strange) s
  WHERE m.user_id IS NOT NULL AND f.path IS NOT NULL
), foreign_file AS (
  SELECT 'media_records' AS kind, n FROM media_record WHERE n>0 UNION ALL SELECT 'post_media_rows', n FROM post_file WHERE n>0
), renamed_file AS (
  SELECT 'media_records' AS kind, renamed AS n FROM media_record WHERE renamed>0 UNION ALL SELECT 'post_media_rows', renamed FROM post_file WHERE renamed>0
)
SELECT jsonb_build_object(
  'verdict', CASE WHEN EXISTS(SELECT 1 FROM retired) OR NOT (SELECT ready AND profile_follows AND trip_stays FROM protocol) OR (SELECT n FROM written_directly)>0 THEN 'blocked'
    WHEN EXISTS(SELECT 1 FROM classed WHERE needs IS NOT NULL) OR EXISTS(SELECT 1 FROM unread WHERE n>0)
      OR (SELECT n FROM buddy_hold)>0 OR EXISTS(SELECT 1 FROM foreign_file) OR EXISTS(SELECT 1 FROM renamed_file) THEN 'review_receipts' ELSE 'clear' END,
  'retired_objects', (SELECT COALESCE(jsonb_agg(object ORDER BY object),'[]') FROM retired),
  'worker_gate_ready', (SELECT ready FROM protocol),
  'profile_goes_with_its_identity', (SELECT profile_follows FROM protocol),
  'trip_stays_without_its_owner', (SELECT trip_stays FROM protocol),
  'tables_the_app_key_can_write', (SELECT n FROM written_directly),
  'receipts', (SELECT count(*) FROM receipt),
  'identity_copies_never_confirmed', CASE WHEN to_regclass('public.identity_copies_unconfirmed') IS NULL THEN 0
    ELSE (xpath('/row/n/text()',query_to_xml('SELECT count(*) AS n FROM public.identity_copies_unconfirmed',false,true,'')))[1]::text::bigint END,
  'receipts_needing_review', (SELECT COALESCE(jsonb_object_agg(needs,n),'{}') FROM (SELECT needs,count(*) AS n FROM classed WHERE needs IS NOT NULL GROUP BY needs) c),
  'open_deletions_with_unread_records', (SELECT COALESCE(jsonb_object_agg(name,n),'{}') FROM unread WHERE n>0),
  'buddy_owners_with_uncheckable_rescue_hold', (SELECT n FROM buddy_hold),
  'rows_naming_a_file_not_known_to_be_theirs', (SELECT COALESCE(jsonb_object_agg(kind,n),'{}') FROM foreign_file),
  'rows_whose_file_may_have_another_name', (SELECT COALESCE(jsonb_object_agg(kind,n),'{}') FROM renamed_file),
  'dispatched_and_held_by_a_saved_collection', (SELECT n FROM blocked_identity),
  'worker_versions', (SELECT COALESCE(jsonb_object_agg(version,n),'{}') FROM (SELECT COALESCE(split_part(worker,'+',1),'none') AS version,count(*) AS n FROM classed GROUP BY 1) v)
);
ROLLBACK;
