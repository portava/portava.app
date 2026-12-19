-- notification_insert_unless_duplicate: one duplicate decision and one write,
-- atomic across API processes.
--
-- Why: NotificationDeduplicationService decides with READS of public.notifications
-- and NotificationService.createDetailed inserts later, in another request. Two API
-- workers producing the same notice for the same person could both read "nothing
-- yet" and both insert (lab S6.1 on 7e8a297ce: 201, 201, two rows, two pushes).
--
-- What: the API passes the row it would have inserted and its "fence": every ledger
-- rule its decision read and PASSED, each with the exact instant its window starts
-- (computed by the API, supersession time already applied). Here, inside ONE
-- transaction:
--   1. take the recipient's transaction-scoped advisory lock (released at commit or
--      rollback, never held by a process);
--   2. re-evaluate every fence entry against the committed ledger (READ COMMITTED: a
--      fresh snapshot per statement, so a winner that committed while we waited is seen);
--   3. if any entry now matches -> {outcome:'duplicate', reason}; nothing is written;
--      otherwise insert the row exactly as PostgREST would (absent keys take the table
--      defaults) and return {outcome:'created', row}.
-- The windows keep rolling (no time bucket); no unique key is added (no permanent
-- uniqueness); P0 safety notices pass an empty fence and are never suppressed.
--
-- Fence entries (NotificationLedgerFence, NotificationDeduplicationService.ts):
--   {rule:'causal', reason, causal_event_id, since}
--   {rule:'recent', reason, category, source_type, source_id, event_type|null, since, except_ids[]}
--   {rule:'daily_count', reason, category, since, limit}
--
-- Apply before code. Quiesce old producers before switching writers. During rollback
-- keep the recovery worker running until pending jobs drain and reconcile any
-- unresolved started jobs against existing receipts. See scripts/rollback/4362_notification_atomic_delivery.sql.

CREATE OR REPLACE FUNCTION public.notification_insert_unless_duplicate(p_row jsonb, p_fence jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $fn$
DECLARE
  v_user   uuid;
  v_rule   jsonb;
  v_since  timestamptz;
  v_hit    boolean;
  v_except uuid[];
  v_cols   text;
  v_row    public.notifications;
  c_insertable CONSTANT text[] := ARRAY['id','user_id','category','event_type','priority','title','body','action_url','image_url',
                                         'source_type','source_id','actor_id','metadata','privacy_level','expires_at'];
BEGIN
  -- A stale snapshot would hide the winner this function exists to see.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '25000', MESSAGE = 'notification_insert_unless_duplicate requires READ COMMITTED';
  END IF;
  IF p_row IS NULL OR jsonb_typeof(p_row) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: p_row must be a JSON object';
  END IF;
  IF p_fence IS NOT NULL AND jsonb_typeof(p_fence) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: p_fence must be a JSON array';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_row) k WHERE k <> ALL (c_insertable)) THEN
    RAISE EXCEPTION USING ERRCODE = '42703', MESSAGE = 'notification_insert_unless_duplicate: p_row names a column that is not insertable';
  END IF;
  v_user := (p_row->>'user_id')::uuid;
  IF v_user IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23502', MESSAGE = 'notification_insert_unless_duplicate: p_row.user_id is required';
  END IF;

  -- One decision at a time per recipient, across every API process.
  PERFORM pg_advisory_xact_lock(hashtextextended('notification_dedup:' || v_user::text, 0));

  FOR v_rule IN SELECT value FROM jsonb_array_elements(coalesce(p_fence, '[]'::jsonb)) LOOP
    v_since := (v_rule->>'since')::timestamptz;
    IF v_since IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: fence entry without since';
    END IF;
    CASE v_rule->>'rule'
      WHEN 'causal' THEN
        IF coalesce(v_rule->>'causal_event_id', '') = '' THEN
          RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: causal fence without causal_event_id';
        END IF;
        SELECT EXISTS (
          SELECT 1 FROM public.notifications n
           WHERE n.user_id = v_user
             AND n.metadata->>'causal_event_id' = v_rule->>'causal_event_id'
             AND n.created_at > v_since) INTO v_hit;
      WHEN 'recent' THEN
        IF v_rule->>'category' IS NULL OR v_rule->>'source_type' IS NULL OR v_rule->>'source_id' IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: recent fence without category/source';
        END IF;
        v_except := ARRAY(SELECT jsonb_array_elements_text(coalesce(v_rule->'except_ids', '[]'::jsonb))::uuid);
        SELECT EXISTS (
          SELECT 1 FROM public.notifications n
           WHERE n.user_id = v_user
             AND n.category = v_rule->>'category'
             AND n.source_type = v_rule->>'source_type'
             AND n.source_id = v_rule->>'source_id'
             AND (v_rule->>'event_type' IS NULL OR n.event_type = v_rule->>'event_type')
             AND n.created_at > v_since
             AND n.id <> ALL (v_except)) INTO v_hit;
      WHEN 'daily_count' THEN
        IF v_rule->>'category' IS NULL OR (v_rule->>'limit') IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: daily_count fence without category/limit';
        END IF;
        SELECT count(*) >= (v_rule->>'limit')::int FROM public.notifications n
         WHERE n.user_id = v_user
           AND n.category = v_rule->>'category'
           AND n.created_at > v_since INTO v_hit;
      ELSE
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification_insert_unless_duplicate: unknown fence rule ' || coalesce(v_rule->>'rule', 'null');
    END CASE;
    IF v_hit THEN
      RETURN jsonb_build_object('outcome', 'duplicate', 'reason', coalesce(v_rule->>'reason', v_rule->>'rule'));
    END IF;
  END LOOP;

  -- The same write PostgREST makes for insert(row): the keys given, table defaults for the rest.
  SELECT string_agg(quote_ident(k), ', ' ORDER BY k) INTO v_cols FROM jsonb_object_keys(p_row) k;
  EXECUTE format('INSERT INTO public.notifications (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.notifications, $1) RETURNING *', v_cols)
     INTO v_row USING p_row;
  RETURN jsonb_build_object('outcome', 'created', 'row', to_jsonb(v_row));
END
$fn$;

COMMENT ON FUNCTION public.notification_insert_unless_duplicate(jsonb, jsonb) IS
  'Insert one notification unless a fence rule now matches; decision and write in one transaction under the recipient''s advisory lock. Service role only.';

REVOKE ALL ON FUNCTION public.notification_insert_unless_duplicate(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.notification_insert_unless_duplicate(jsonb, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_insert_unless_duplicate(jsonb, jsonb) TO service_role;

DO $check$
BEGIN
  IF position('pg_advisory_xact_lock' IN pg_get_functiondef('public.notification_insert_unless_duplicate(jsonb,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'notification_insert_unless_duplicate: the recipient lock is missing';
  END IF;
  IF has_function_privilege('anon', 'public.notification_insert_unless_duplicate(jsonb,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.notification_insert_unless_duplicate(jsonb,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.notification_insert_unless_duplicate(jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'notification_insert_unless_duplicate: EXECUTE must be service_role only';
  END IF;
END
$check$;

-- Queue only requests explicitly made through the internal send path. No payloads,
-- device identifiers or credentials here, and no backfill of inbox-only history.
CREATE TABLE IF NOT EXISTS public.notification_dispatch_pending (
  notification_id uuid PRIMARY KEY REFERENCES public.notifications(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL,
  sender_id uuid,
  trip_id uuid,
  is_live_share boolean NOT NULL DEFAULT false,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  claim_id uuid,
  CHECK ((claim_id IS NULL) = (started_at IS NULL))
);
CREATE INDEX IF NOT EXISTS notification_dispatch_waiting
  ON public.notification_dispatch_pending(queued_at, notification_id) WHERE started_at IS NULL;
ALTER TABLE public.notification_dispatch_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_dispatch_pending FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_dispatch_pending TO service_role;

CREATE OR REPLACE FUNCTION public.notification_insert_unless_duplicate(p_row jsonb, p_fence jsonb, p_dispatch jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = public, pg_temp SET lock_timeout = '5s'
AS $fn$
DECLARE
  result jsonb;
BEGIN
  IF jsonb_typeof(p_dispatch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'notification dispatch context required';
  END IF;
  result := public.notification_insert_unless_duplicate(p_row, p_fence);
  IF result->>'outcome' = 'created' THEN
    INSERT INTO public.notification_dispatch_pending(notification_id, recipient_id, sender_id, trip_id, is_live_share)
    VALUES ((result->'row'->>'id')::uuid, (result->'row'->>'user_id')::uuid,
            (p_dispatch->>'senderId')::uuid, (p_dispatch->>'tripId')::uuid,
            coalesce((p_dispatch->>'isLiveShare')::boolean, false));
    RETURN result || '{"queued":true}'::jsonb;
  END IF;
  RETURN result;
END
$fn$;

-- Only the caller holding this per-invocation nonce can resolve a lost claim
-- acknowledgement. A different worker never retries an uncertain external send.
CREATE OR REPLACE FUNCTION public.notification_dispatch_start(
  p_notification_id uuid, p_recipient_id uuid, p_claim_id uuid, p_blocked boolean
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = public, pg_temp SET lock_timeout = '5s'
AS $fn$
DECLARE
  job public.notification_dispatch_pending;
  notice public.notifications;
BEGIN
  IF p_claim_id IS NULL THEN RETURN false; END IF;
  SELECT * INTO notice FROM public.notifications
    WHERE id = p_notification_id AND user_id = p_recipient_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO job FROM public.notification_dispatch_pending
    WHERE notification_id = p_notification_id AND recipient_id = p_recipient_id FOR UPDATE;
  IF NOT FOUND OR (job.claim_id IS NOT NULL AND job.claim_id <> p_claim_id) THEN RETURN false; END IF;
  IF p_blocked IS DISTINCT FROM false OR notice.dismissed_at IS NOT NULL
     OR notice.expires_at <= clock_timestamp()
     OR EXISTS (SELECT 1 FROM public.notification_delivery_attempts WHERE notification_id = p_notification_id) THEN
    DELETE FROM public.notification_dispatch_pending WHERE notification_id = p_notification_id;
    RETURN false;
  END IF;
  UPDATE public.notification_dispatch_pending SET started_at = clock_timestamp(), claim_id = p_claim_id
    WHERE notification_id = p_notification_id;
  RETURN true;
END
$fn$;

REVOKE ALL ON FUNCTION public.notification_insert_unless_duplicate(jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notification_dispatch_start(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_insert_unless_duplicate(jsonb,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.notification_dispatch_start(uuid,uuid,uuid,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
