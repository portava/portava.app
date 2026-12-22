-- Undo 4403_account_deletion_open_ends.sql. Stop the deletion workers and the 90-day
-- clean-up of identity checks first: both refuse to run without it, and an older
-- worker would miss the holds and the copies of memories.
--
-- Nothing that a person still needs goes with it. The record of requests to an
-- identity provider is written back to where the older worker reads it, so that one
-- does not ask twice. The list of finished deletions to check, and what was said when
-- one was closed, stay for as long as they hold anything.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- Begin 4411 dependency check
-- 4411 extends the same deletion guard. Dropping and reinstalling 4403 alone
-- would silently restore the older guard while 4411 still appears installed.
DO $dependency$
BEGIN
  IF to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4403): roll back 4411 first';
  END IF;
END;
$dependency$;
-- End 4411 dependency check
DROP TRIGGER refuse_identity_deletion_while_held ON public.user_deletion_requests;
DROP TRIGGER refuse_claim_while_held ON public.user_deletion_requests;
DROP FUNCTION public.account_deletion_checks_ready();
DROP FUNCTION public.refuse_deletion_while_held();
DROP FUNCTION public.account_trail_payment_open(uuid);
DROP FUNCTION public.forget_settled_identity_requests();
DROP FUNCTION public.open_account_deletion_receipts(integer);
DROP FUNCTION public.close_account_deletion_receipt(uuid,uuid,uuid,text);

-- The copies of memories lose their link to the owner again, and 2320's function
-- comes back word for word.
ALTER TABLE public.memory_derivative_registry DROP CONSTRAINT memory_derivative_registry_owner_fkey;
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

INSERT INTO public.moderation_actions(target_user_id,action_type,reason,created_at,metadata)
  SELECT r.user_id,'account_identity_redaction','Request to an identity provider, kept by the rollback of 4403',r.created_at,
    jsonb_build_object('provider',r.provider,'reference',r.reference,'sequence',r.sequence,'phase',r.phase,'nonce',r.nonce)
  FROM public.identity_redaction_requests r
  WHERE NOT EXISTS(SELECT 1 FROM public.moderation_actions a WHERE a.target_user_id=r.user_id AND a.action_type='account_identity_redaction'
    AND a.metadata->>'provider'=r.provider AND a.metadata->>'reference'=r.reference AND a.metadata->>'sequence'=r.sequence::text AND a.metadata->>'phase'=r.phase);
DROP TABLE public.identity_redaction_requests;

DO $$ DECLARE t text; kept boolean; BEGIN
  FOREACH t IN ARRAY ARRAY['account_deletion_files_unconfirmed','account_deletion_receipt_checks'] LOOP
    EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE',t);
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I)',t) INTO kept;
    IF kept THEN RAISE NOTICE '% still holds what an administrator needs, so it stays',t;
    ELSE EXECUTE format('DROP TABLE public.%I',t); END IF;
  END LOOP;
  -- With its receipt left behind, the migration runner would never bring it back.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4403_account_deletion_open_ends.sql';
  END IF;
END $$;
COMMIT;
