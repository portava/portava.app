-- 4409 (provisional number): what account deletion may do with a declined booking,
-- and three repairs to 4403.
--
-- THE RULE (owner, 2026-12-22). A declined booking does not block a deletion unless a
-- legal, financial or dispute hold applies on its own. Ledger entries of such a booking
-- that cancel out, with no money collected, are deleted together with the booking. This
-- is only about those entries. Every other ledger row stays under 3510 while C-11 is open.
--
-- A booking goes only when nothing else in the database refuses to lose it. The
-- references are read from the catalog, so a table that is added later holds until
-- somebody decides. That covers payments, policy flags, safety events and support
-- reports. The other person in the booking loses it as well: it has to name the Buddy.
--
-- REPAIRS TO 4403. The readiness check asks the question about Trail payments once, so
-- it says no after a rollback of 4395. The list of finished deletions also shows one
-- that kept a file name without a mark. Erasing memories finds other people's copies
-- through an index instead of reading them all.
--
-- ORDER: after 4395 and 4403. Undo it before either of them. The rollback is
-- db/rollback/2026-12-22-4409-declined-booking-erasure-rollback.sql.
-- No row changes here, and account deletion stays off.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF to_regprocedure('public.account_deletion_checks_ready()') IS NULL OR to_regprocedure('public.trail_fare_settled(uuid)') IS NULL
    THEN RAISE EXCEPTION '4409 needs 4403 and 4395'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.rent_buddy_earnings_entries'::regclass AND tgname='rbee_erasure_policy_undecided')
    THEN RAISE EXCEPTION '4409: the guard of 3510 is gone, so C-11 has an answer. Decide first what it means for declined bookings'; END IF;
END $$;

-- ── 1. Declined bookings ─────────────────────────────────────────────────────
-- For one person, as traveller or Buddy: the declined bookings that may go, whether any
-- other ledger entry names them, and whether any other booking needs their Buddy profile.
CREATE FUNCTION public.declined_bookings_to_erase(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE ids uuid[]; held uuid[]; before integer; reference record;
BEGIN
  SELECT coalesce(array_agg(b.id),'{}') INTO ids FROM public.rent_buddy_bookings b
    WHERE b.status='declined' AND (b.traveler_id=p_user OR b.buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE user_id=p_user))
    -- No money was collected, by the provider or in cash.
    AND b.payment_status::text IN ('not_required','pending','failed') AND NOT b.rab_settlement_hold
    AND b.cash_balance_confirmed_at IS NULL AND b.cash_balance_confirmed_by_buddy IS NOT TRUE AND b.cash_balance_confirmed_by_traveler IS NOT TRUE
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_earnings_ledger l WHERE l.booking_id=b.id AND (l.in_app_amount_collected<>0 OR l.cash_balance_confirmed))
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_tips t WHERE t.booking_id=b.id)
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_payouts o WHERE o.booking_id=b.id)
    -- These would go with the booking without a word.
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_disputes d WHERE d.booking_id=b.id)
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_reviews v WHERE v.booking_id=b.id)
    -- Every account of every person is back at nothing, and no provider knows the entry.
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_earnings_entries e WHERE e.booking_id=b.id
      GROUP BY e.account,e.currency,e.beneficiary_user_id
      HAVING sum(e.amount_minor)<>0 OR bool_or(e.provider<>'none' OR e.external_ref IS NOT NULL OR e.cash_settled_minor<>0))
    AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_earnings_entries e JOIN public.rent_buddy_earnings_entries r ON r.reverses_entry_id=e.id
      WHERE e.booking_id=b.id AND r.booking_id<>b.id);
  -- Whatever else refuses to lose the booking keeps it. rab_appointment_notices is a
  -- queue of messages about it and goes with it. A later booking built on this one
  -- keeps it, unless that one goes too.
  LOOP
    before := cardinality(ids);
    EXIT WHEN before=0;
    FOR reference IN SELECT c.conrelid,format('%I.%I',n.nspname,t.relname) AS source,format('%I',a.attname) AS field
      FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.contype='f' AND c.confrelid='public.rent_buddy_bookings'::regclass AND c.confdeltype IN ('a','r')
        AND c.conrelid<>'public.rab_appointment_notices'::regclass
    LOOP
      EXECUTE format('SELECT coalesce(array_agg(DISTINCT r.%1$s),''{}'') FROM %2$s r WHERE r.%1$s=ANY($1)',reference.field,reference.source)
        || CASE WHEN reference.conrelid='public.rent_buddy_bookings'::regclass THEN ' AND r.id<>ALL($1)' ELSE '' END INTO held USING ids;
      IF cardinality(held)>0 THEN ids := ARRAY(SELECT unnest(ids) EXCEPT SELECT unnest(held)); END IF;
    END LOOP;
    EXIT WHEN cardinality(ids)=before;
  END LOOP;
  RETURN jsonb_build_object('bookings',to_jsonb(ids),
    'ledger',EXISTS(SELECT 1 FROM public.rent_buddy_earnings_entries e WHERE e.beneficiary_user_id=p_user AND e.booking_id<>ALL(ids)),
    'buddy',EXISTS(SELECT 1 FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id
      WHERE p.user_id=p_user AND b.traveler_id<>p_user AND b.id<>ALL(ids)));
END;$fn$;

-- Only for the deletion that holds the claim, by the same check as the media functions
-- of 4376. The bookings are locked first and judged after, so an entry, a report or a
-- payment that arrives in between either counts or finds no booking to belong to.
--
-- 3510 stays as it is. Its guard is lifted here for one statement, which names the
-- entries it removes. The table lock comes first: until this commits, nobody else can
-- write to the ledger, so nobody else can use the gap. The bookings go with the guard
-- back on, so an entry that was not judged still refuses.
CREATE FUNCTION public.erase_declined_bookings(p_actor uuid,p_admin uuid,p_request uuid,
  p_token uuid,p_generation uuid,p_policy text,p_worker text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='3s' AS $fn$
DECLARE ids uuid[]; gone integer;
BEGIN
  PERFORM public.lock_account_media_claim(p_actor,p_admin,p_request,p_token,p_generation,p_policy,p_worker);
  LOCK TABLE public.rent_buddy_earnings_entries IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.rent_buddy_bookings b WHERE b.status='declined'
    AND (b.traveler_id=p_actor OR b.buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE user_id=p_actor)) ORDER BY b.id FOR UPDATE;
  ids := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(public.declined_bookings_to_erase(p_actor)->'bookings'));
  IF cardinality(ids)=0 THEN RETURN 0; END IF;
  ALTER TABLE public.rent_buddy_earnings_entries DISABLE TRIGGER rbee_erasure_policy_undecided;
  DELETE FROM public.rent_buddy_earnings_entries WHERE booking_id=ANY(ids);
  ALTER TABLE public.rent_buddy_earnings_entries ENABLE TRIGGER rbee_erasure_policy_undecided;
  DELETE FROM public.rab_appointment_notices WHERE offer_id=ANY(ids);
  DELETE FROM public.rent_buddy_bookings WHERE id=ANY(ids);
  GET DIAGNOSTICS gone = ROW_COUNT;
  RETURN gone;
END;$fn$;

-- ── 2. Finished deletions that kept a file name without a mark ───────────────
CREATE OR REPLACE FUNCTION public.open_account_deletion_receipts(p_limit integer)
RETURNS TABLE(deletion_request_id uuid,generation uuid,completed_at timestamptz,worker_version text,file_count integer,files jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT r.deletion_request_id,r.recovery_generation,r.completed_at,r.worker_version,
    (SELECT count(*)::integer FROM public.account_deletion_files_unconfirmed f WHERE f.deletion_request_id=r.deletion_request_id),
    coalesce((SELECT jsonb_agg(jsonb_build_object('bucket',f.bucket,'path',f.path) ORDER BY f.bucket,f.path) FROM (
      SELECT bucket,path FROM public.account_deletion_files_unconfirmed x WHERE x.deletion_request_id=r.deletion_request_id
      ORDER BY bucket,path LIMIT 100) f),'[]'::jsonb)
  FROM public.user_deletion_requests r
  WHERE r.status='completed' AND (strpos(r.worker_version,'+')>0
      OR EXISTS(SELECT 1 FROM public.account_deletion_files_unconfirmed f WHERE f.deletion_request_id=r.deletion_request_id))
    AND NOT EXISTS(SELECT 1 FROM public.account_deletion_receipt_checks c WHERE c.deletion_request_id=r.deletion_request_id)
  ORDER BY r.completed_at,r.deletion_request_id LIMIT least(greatest(coalesce(p_limit,50),1),200);
$fn$;

-- ── 3. Copies of memories ────────────────────────────────────────────────────
-- Every id that a copy names, in its scope or anywhere in its content. The same ids
-- that a search through the text finds, so nothing is missed by using the index.
CREATE FUNCTION public.memory_copy_people(p_scope text,p_payload jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT coalesce(array_agg(DISTINCT found[1]),'{}') FROM regexp_matches(p_scope||' '||p_payload::text,
    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}','g') found;
$fn$;
CREATE INDEX memory_derivative_registry_people_idx ON public.memory_derivative_registry USING gin (public.memory_copy_people(scope_key,payload_json));

-- 4403's function. Only the search for other people's copies is different.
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
  DELETE FROM public.memory_derivative_registry WHERE public.memory_copy_people(scope_key,payload_json) @> ARRAY[p_user_id::text]
    AND (split_part(scope_key, '|person:', 2) = p_user_id::text OR strpos(scope_key, '|viewer:' || p_user_id::text) > 0);
  UPDATE public.memory_derivative_registry r SET payload_json = (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(e.item->'people') = 'array'
        THEN jsonb_set(e.item, '{people}', (e.item->'people') - p_user_id::text) ELSE e.item END ORDER BY e.place), '[]'::jsonb)
      FROM jsonb_array_elements(r.payload_json) WITH ORDINALITY AS e(item, place))
    WHERE public.memory_copy_people(r.scope_key,r.payload_json) @> ARRAY[p_user_id::text]
      AND jsonb_typeof(r.payload_json) = 'array' AND strpos(r.payload_json::text, p_user_id::text) > 0;
  DELETE FROM public.memory_derivative_registry WHERE public.memory_copy_people(scope_key,payload_json) @> ARRAY[p_user_id::text]
    AND strpos(payload_json::text, p_user_id::text) > 0;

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

-- ── 4. Readiness ─────────────────────────────────────────────────────────────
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
      'public.open_account_deletion_receipts(integer)','public.close_account_deletion_receipt(uuid,uuid,uuid,text)',
      'public.declined_bookings_to_erase(uuid)','public.erase_declined_bookings(uuid,uuid,uuid,uuid,uuid,text,text)',
      'public.memory_copy_people(text,jsonb)']) f)
    -- 3510's guard is on the ledger. An answer to C-11 takes it away, and whoever
    -- applies one decides about declined bookings too.
    AND (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.rent_buddy_earnings_entries'::regclass AND tgname='rbee_erasure_policy_undecided')=1
    -- The question about Trail payments is asked once. Its text is only read when it
    -- runs, so it can be there and fail: 4395's rollback drops what it asks.
    AND CASE WHEN to_regprocedure('public.trail_fare_settled(uuid)') IS NULL THEN false
      ELSE public.account_trail_payment_open('00000000-0000-0000-0000-000000000000') IS FALSE END;
$fn$;

REVOKE ALL ON FUNCTION public.declined_bookings_to_erase(uuid),public.erase_declined_bookings(uuid,uuid,uuid,uuid,uuid,text,text),
  public.memory_copy_people(text,jsonb) FROM PUBLIC,anon,authenticated;
-- Whoever writes a copy runs the function behind the index.
GRANT EXECUTE ON FUNCTION public.declined_bookings_to_erase(uuid),public.erase_declined_bookings(uuid,uuid,uuid,uuid,uuid,text,text),
  public.memory_copy_people(text,jsonb) TO service_role;

DO $$ BEGIN
  IF public.account_deletion_checks_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'the checks of 4409 are not in place'; END IF;
END $$;
COMMIT;
