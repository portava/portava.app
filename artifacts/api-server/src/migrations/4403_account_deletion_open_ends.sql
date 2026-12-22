-- What the review of 4402 found missing (19 December 2026). Needs 4402. Stop the
-- older deletion workers first: they write their requests to an identity provider
-- somewhere else, and a person could be asked for twice.
--
-- 1. One record of every request to erase a copy at an identity provider, for a
--    permanent deletion and for the 90-day clean-up of failed checks. The key is
--    the right to send, so two workers cannot both have it.
-- 2. The copies of a memory go with it: the ones made for its owner, and the
--    person's id in copies made for other people.
-- 3. A dispute, a reported no-show and an open Trail payment stop a claim in the
--    database too, as a booking already does, and so does each of them in the last
--    step before the identity goes.
-- 4. A finished deletion with a doubt on its receipt stays in a list until an
--    administrator closes it, with the names of the files in doubt.
--
-- Rollback: db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── 1. Requests to an identity provider ──────────────────────────────────────
-- Not in moderation_actions any more. An ordinary person has failed checks too, and
-- a row there says that somebody took action against them.
CREATE TABLE public.identity_redaction_requests (
  provider text NOT NULL,
  reference text NOT NULL CHECK (reference<>''),
  sequence integer NOT NULL CHECK (sequence>0),
  phase text NOT NULL CHECK (phase IN ('dispatched','accepted','not_performed')),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  provider_mode text,
  -- Why nothing was erased, in one word. It names no person and no reference.
  reason text CHECK (reason ~ '^[a-z][a-z0-9_]{2,39}$'),
  nonce uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider,reference,sequence,phase),
  CHECK ((phase='not_performed')=(reason IS NOT NULL))
);
CREATE INDEX identity_redaction_requests_user ON public.identity_redaction_requests(user_id,created_at);
ALTER TABLE public.identity_redaction_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.identity_redaction_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.identity_redaction_requests TO service_role;
-- What the older worker wrote. It kept no reason, so an old refusal has none to
-- give and counts as one that our side may still put right.
INSERT INTO public.identity_redaction_requests(provider,reference,sequence,phase,user_id,reason,nonce,created_at)
  SELECT a.metadata->>'provider',a.metadata->>'reference',(a.metadata->>'sequence')::integer,a.metadata->>'phase',a.target_user_id,
    CASE a.metadata->>'phase' WHEN 'not_performed' THEN 'not_recorded' END,coalesce((a.metadata->>'nonce')::uuid,a.id),a.created_at
  FROM public.moderation_actions a JOIN public.profiles p ON p.id=a.target_user_id
  WHERE a.action_type='account_identity_redaction'
  ON CONFLICT DO NOTHING;

-- The record names a person beside a reference, so it stays no longer than needed:
-- while a row of identity_verifications names the copy, while a deletion of that
-- person has begun, and while the request has no end. After that nobody can ask
-- again. The week is for a deletion that read the reference just before.
CREATE FUNCTION public.forget_settled_identity_requests() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  WITH gone AS (
    DELETE FROM public.identity_redaction_requests r USING (
      SELECT provider,reference FROM public.identity_redaction_requests GROUP BY provider,reference
      HAVING max(created_at)<clock_timestamp()-interval '7 days') old
    WHERE r.provider=old.provider AND r.reference=old.reference
      AND (EXISTS(SELECT 1 FROM public.identity_redaction_requests a WHERE a.provider=r.provider AND a.reference=r.reference AND a.phase='accepted')
        OR EXISTS(SELECT 1 FROM public.identity_copies_unconfirmed c WHERE c.provider=r.provider AND c.reference=r.reference))
      AND NOT EXISTS(SELECT 1 FROM public.identity_verifications v WHERE v.provider=r.provider
        AND r.reference IN (v.provider_session_id,v.provider_verification_ref))
      AND NOT EXISTS(SELECT 1 FROM public.user_deletion_requests d WHERE d.user_id=r.user_id AND d.status IN ('executing','failed'))
    RETURNING 1)
  SELECT count(*)::integer FROM gone;
$fn$;

-- ── 2. Copies of memories ────────────────────────────────────────────────────
-- 2730 made this table without a link to the owner, so the copies outlived the
-- account. The link removes what is written after the step below has run.
DELETE FROM public.memory_derivative_registry r WHERE NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=r.owner_id);
ALTER TABLE public.memory_derivative_registry ADD CONSTRAINT memory_derivative_registry_owner_fkey
  FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- 2320's function, with the copies first. Everything from "feedback first" on is
-- unchanged. Its answer has the same columns: the copies have no count there.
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
REVOKE ALL ON FUNCTION public.erase_memory_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_memory_for_user(uuid) TO service_role;

-- ── 3. What stops a claim and the identity deletion ──────────────────────────
-- The service role may read no Trail payment table, so it gets one answer instead
-- of a grant. Open: sent to the provider and neither captured nor cancelled there;
-- a captured fare with an open operator case; an unconfirmed refund;
-- or a dispute without a result. Unsent permissions hold nothing.
CREATE FUNCTION public.account_trail_payment_open(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS(SELECT 1 FROM public.trail_fare_instructions g WHERE g.payer=p_user AND g.claimed_at IS NOT NULL AND (
    NOT public.trail_fare_settled(g.id)
    OR public.trail_fare_open_case(g.id)
    OR EXISTS(SELECT 1 FROM public.trail_fare_credit_requests c WHERE c.instruction=g.id AND c.no_effect_event IS NULL
      AND NOT EXISTS(SELECT 1 FROM public.trail_posted_fare_movements m WHERE m.instruction=c.instruction AND m.operation=c.operation
        AND m.kind='refund' AND m.minor=c.amount_minor))
    OR EXISTS(SELECT 1 FROM public.trail_fare_disputes d WHERE d.instruction=g.id AND d.state IN ('needs_response','under_review')
      AND NOT EXISTS(SELECT 1 FROM public.trail_fare_disputes e WHERE e.processor=d.processor AND e.dispute=d.dispute AND e.state IN ('won','lost')))));
$fn$;

-- The worker asks for these before it claims and again before the identity goes. This
-- closes the moment between its question and the write. 4402's own guard stays.
CREATE FUNCTION public.refuse_deletion_while_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE public.buddy_booking_underway(b.status)
    AND (b.traveler_id=NEW.user_id OR b.buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE user_id=NEW.user_id))) THEN
    RAISE EXCEPTION 'buddy_booking_underway'; END IF;
  -- A no-show becomes a dispute when its waiting time ends. The booking says so as
  -- well, and is all there is when the dispute itself could not be written.
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE b.traveler_id=NEW.user_id AND (b.status::text IN ('disputed','no_show_pending')
    OR EXISTS(SELECT 1 FROM public.rent_buddy_disputes d WHERE d.booking_id=b.id AND d.status::text IN ('open','reviewing')))) THEN
    RAISE EXCEPTION 'buddy_dispute_open'; END IF;
  IF public.account_trail_payment_open(NEW.user_id) THEN RAISE EXCEPTION 'trail_payment_open'; END IF;
  RETURN NEW;
END;$fn$;
CREATE TRIGGER refuse_claim_while_held BEFORE UPDATE OF status ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing')
  EXECUTE FUNCTION public.refuse_deletion_while_held();
CREATE TRIGGER refuse_identity_deletion_while_held BEFORE UPDATE OF execution_subject_id ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.execution_subject_id IS NOT NULL AND OLD.execution_subject_id IS NULL AND NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION public.refuse_deletion_while_held();

-- ── 4. Finished deletions with a doubt ───────────────────────────────────────
-- The name of a file in doubt is the only way to find it once the rows are gone. It
-- holds the person's id, so it stays only until somebody closes the receipt. Both
-- tables survive a rollback while they hold anything.
CREATE TABLE IF NOT EXISTS public.account_deletion_files_unconfirmed (
  deletion_request_id uuid NOT NULL REFERENCES public.user_deletion_requests(deletion_request_id),
  bucket text NOT NULL,
  path text NOT NULL CHECK (path<>''),
  PRIMARY KEY (deletion_request_id,bucket,path)
);
CREATE TABLE IF NOT EXISTS public.account_deletion_receipt_checks (
  deletion_request_id uuid PRIMARY KEY REFERENCES public.user_deletion_requests(deletion_request_id),
  closed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (btrim(reason)<>''),
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.account_deletion_files_unconfirmed ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_receipt_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_files_unconfirmed,public.account_deletion_receipt_checks FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON public.account_deletion_files_unconfirmed TO service_role;
GRANT SELECT ON public.account_deletion_receipt_checks TO service_role;

CREATE FUNCTION public.open_account_deletion_receipts(p_limit integer)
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

-- Closing says that a person looked. It proves nothing about the file, so the
-- receipt keeps its mark.
CREATE FUNCTION public.close_account_deletion_receipt(p_actor uuid,p_request uuid,p_generation uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE request public.user_deletion_requests%ROWTYPE;
BEGIN
  IF NULLIF(btrim(p_reason),'') IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='admin' AND account_status='active')
    OR EXISTS(SELECT 1 FROM public.user_account_states WHERE user_id=p_actor AND state IN ('banned','suspended')
      AND (expires_at IS NULL OR expires_at>clock_timestamp())) THEN
    RETURN jsonb_build_object('ok',false,'error','admin_reconciliation_required'); END IF;
  SELECT * INTO request FROM public.user_deletion_requests WHERE deletion_request_id=p_request FOR UPDATE;
  IF NOT FOUND OR request.recovery_generation IS DISTINCT FROM p_generation THEN
    RETURN jsonb_build_object('ok',false,'error','deletion_changed'); END IF;
  IF request.status<>'completed' THEN RETURN jsonb_build_object('ok',false,'error','deletion_not_finished'); END IF;
  IF EXISTS(SELECT 1 FROM public.account_deletion_receipt_checks WHERE deletion_request_id=p_request) THEN
    RETURN jsonb_build_object('ok',true,'alreadyClosed',true); END IF;
  INSERT INTO public.account_deletion_receipt_checks(deletion_request_id,closed_by,reason) VALUES(p_request,p_actor,btrim(p_reason));
  DELETE FROM public.account_deletion_files_unconfirmed WHERE deletion_request_id=p_request;
  RETURN jsonb_build_object('ok',true,'alreadyClosed',false);
END;$fn$;

-- The worker asks this after account_deletion_rules_ready(), and does not start
-- without it. The protocol number stays the same.
CREATE FUNCTION public.account_deletion_checks_ready() RETURNS boolean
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

REVOKE ALL ON FUNCTION public.forget_settled_identity_requests(),public.account_trail_payment_open(uuid),public.refuse_deletion_while_held(),
  public.open_account_deletion_receipts(integer),public.close_account_deletion_receipt(uuid,uuid,uuid,text),
  public.account_deletion_checks_ready() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.forget_settled_identity_requests(),public.account_trail_payment_open(uuid),
  public.open_account_deletion_receipts(integer),public.close_account_deletion_receipt(uuid,uuid,uuid,text),
  public.account_deletion_checks_ready() TO service_role;

DO $$ DECLARE t text; BEGIN
  IF public.account_deletion_checks_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'the checks of 4403 are not in place'; END IF;
  FOREACH t IN ARRAY ARRAY['identity_redaction_requests','account_deletion_files_unconfirmed','account_deletion_receipt_checks'] LOOP
    IF has_any_column_privilege('anon','public.'||t,'SELECT') OR has_any_column_privilege('authenticated','public.'||t,'SELECT')
      OR has_table_privilege('service_role','public.'||t,'UPDATE') THEN RAISE EXCEPTION '% is open to somebody it should not be',t; END IF;
  END LOOP;
END $$;
COMMIT;
