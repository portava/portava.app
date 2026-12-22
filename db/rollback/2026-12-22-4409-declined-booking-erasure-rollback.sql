-- Undo 4409_declined_booking_erasure.sql. Stop the deletion workers first. After this a
-- declined booking blocks a deletion again as it did before, and nothing that was
-- deleted comes back. Undo 4409 before 4403 or 4395.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION public.erase_declined_bookings(uuid,uuid,uuid,uuid,uuid,text,text);
DROP FUNCTION public.declined_bookings_to_erase(uuid);

-- 4403's three functions, word for word.
CREATE OR REPLACE FUNCTION public.open_account_deletion_receipts(p_limit integer)
RETURNS TABLE(deletion_request_id uuid,generation uuid,completed_at timestamptz,worker_version text,file_count integer,files jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT r.deletion_request_id,r.recovery_generation,r.completed_at,r.worker_version,
    (SELECT count(*)::integer FROM public.account_deletion_files_unconfirmed f WHERE f.deletion_request_id=r.deletion_request_id),
    coalesce((SELECT jsonb_agg(jsonb_build_object('bucket',f.bucket,'path',f.path) ORDER BY f.bucket,f.path) FROM (
      SELECT bucket,path FROM public.account_deletion_files_unconfirmed x WHERE x.deletion_request_id=r.deletion_request_id
      ORDER BY bucket,path LIMIT 100) f),'[]'::jsonb)
  FROM public.user_deletion_requests r
  WHERE r.status='completed' AND strpos(r.worker_version,'+')>0
    AND NOT EXISTS(SELECT 1 FROM public.account_deletion_receipt_checks c WHERE c.deletion_request_id=r.deletion_request_id)
  ORDER BY r.completed_at,r.deletion_request_id LIMIT least(greatest(coalesce(p_limit,50),1),200);
$fn$;

CREATE OR REPLACE FUNCTION public.erase_memory_for_user(p_user_id uuid)
RETURNS TABLE (
  projections_deleted integer,
  events_deleted      integer,
  feedback_deleted    integer,
  episodes_deleted    integer,
  evidence_deleted    integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $fn$
DECLARE
  p_del  integer := 0;
  e_del  integer := 0;
  f_del  integer := 0;
  ep_del integer := 0;
  ev_del integer := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0; RETURN;
  END IF;

  -- Copies of their memories, and the events that would make new ones.
  DELETE FROM public.memory_derivative_registry WHERE owner_id = p_user_id;
  DELETE FROM public.memory_event_outbox q WHERE q.policy_owner_id = p_user_id
    OR q.memory_id IN (SELECT id FROM public.memories WHERE owner_id = p_user_id)
    OR q.highlight_id IN (SELECT id FROM public.highlights WHERE owner_id = p_user_id);
  -- Copies made for other people. One made about this person goes. In the others the
  -- list of people loses the id, and the rest of the copy is not theirs to take. The
  -- last line is for a shape nobody knew of when this was written: it can be rebuilt.
  DELETE FROM public.memory_derivative_registry WHERE split_part(scope_key, '|person:', 2) = p_user_id::text
    OR strpos(scope_key, '|viewer:' || p_user_id::text) > 0;
  UPDATE public.memory_derivative_registry r SET payload_json = (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(e.item->'people') = 'array'
        THEN jsonb_set(e.item, '{people}', (e.item->'people') - p_user_id::text) ELSE e.item END ORDER BY e.place), '[]'::jsonb)
      FROM jsonb_array_elements(r.payload_json) WITH ORDINALITY AS e(item, place))
    WHERE jsonb_typeof(r.payload_json) = 'array' AND strpos(r.payload_json::text, p_user_id::text) > 0;
  DELETE FROM public.memory_derivative_registry WHERE strpos(payload_json::text, p_user_id::text) > 0;

  -- feedback first: it references projections (ON DELETE SET NULL would orphan it)
  WITH d AS (DELETE FROM public.memory_feedback WHERE user_id = p_user_id RETURNING 1)
  SELECT count(*)::int INTO f_del FROM d;

  WITH d AS (DELETE FROM public.memory_projections WHERE user_id = p_user_id RETURNING 1)
  SELECT count(*)::int INTO p_del FROM d;

  -- memory_events blocks UPDATE only (2183's trg_memory_events_no_update), so a
  -- DELETE needs no erasure declaration — unlike the intel tables.
  WITH d AS (DELETE FROM public.memory_events WHERE user_id = p_user_id RETURNING 1)
  SELECT count(*)::int INTO e_del FROM d;

  -- ── The provenance spine (2320) ──────────────────────────────────────────
  -- EVIDENCE FIRST, explicitly, by user_id — not by traversing episodes and not
  -- by leaning on the episode CASCADE. Evidence is the thing that must not
  -- outlive a forgotten memory, so it is deleted directly and first: if the
  -- episode delete below ever failed, the evidence would already be gone rather
  -- than orphaned. It also catches evidence whose episode was already removed.
  WITH d AS (DELETE FROM public.memory_evidence WHERE user_id = p_user_id RETURNING 1)
  SELECT count(*)::int INTO ev_del FROM d;

  -- Break inbound merge references before deleting, so a merged-into episode
  -- cannot block the purge. merged_into_id is ON DELETE SET NULL, but the
  -- resulting row would then violate memory_episodes_merge_check, so the state
  -- is settled first. Scoped to this user: a cross-user merge is not possible
  -- today and must not be silently repaired here if it ever becomes so.
  UPDATE public.memory_episodes
     SET state = 'rejected', merged_into_id = NULL, state_changed_at = now()
   WHERE user_id = p_user_id
     AND state = 'merged'
     AND merged_into_id IN (SELECT id FROM public.memory_episodes WHERE user_id = p_user_id);

  WITH d AS (DELETE FROM public.memory_episodes WHERE user_id = p_user_id RETURNING 1)
  SELECT count(*)::int INTO ep_del FROM d;

  RETURN QUERY SELECT p_del, e_del, f_del, ep_del, ev_del;
END
$fn$;

CREATE OR REPLACE FUNCTION public.account_deletion_checks_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.user_deletion_requests'::regclass
      AND tgname IN ('refuse_claim_while_held','refuse_identity_deletion_while_held'))=2
    AND (SELECT count(*) FROM pg_constraint WHERE conrelid='public.memory_derivative_registry'::regclass AND conname='memory_derivative_registry_owner_fkey')=1
    AND (SELECT bool_and(has_table_privilege('service_role',t,p)) FROM (VALUES
      ('public.identity_redaction_requests','SELECT'),('public.identity_redaction_requests','INSERT'),
      ('public.account_deletion_files_unconfirmed','SELECT'),('public.account_deletion_files_unconfirmed','INSERT'),
      ('public.account_deletion_files_unconfirmed','DELETE'),('public.account_deletion_receipt_checks','SELECT')) needed(t,p))
    AND (SELECT bool_and(has_function_privilege('service_role',f,'EXECUTE')) FROM unnest(ARRAY[
      'public.account_trail_payment_open(uuid)','public.forget_settled_identity_requests()','public.erase_memory_for_user(uuid)',
      'public.open_account_deletion_receipts(integer)','public.close_account_deletion_receipt(uuid,uuid,uuid,text)']) f);
$fn$;

DROP INDEX public.memory_derivative_registry_people_idx;
DROP FUNCTION public.memory_copy_people(text,jsonb);

DO $$ BEGIN
  IF public.account_deletion_checks_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'the checks of 4403 are not in place'; END IF;
  -- With its receipt left behind, the migration runner would never bring it back.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4409_declined_booking_erasure.sql';
  END IF;
END $$;
COMMIT;
