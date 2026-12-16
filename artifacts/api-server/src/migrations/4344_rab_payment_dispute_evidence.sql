BEGIN;
-- 4344 · Buddy payment dispute evidence (Payments owner, 2026-12-16).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4344
-- was free on every branch and worktree checked on 2026-12-16. It depends on
-- 3821/3822 (journal) and 3931 (payments) only, and nothing depends on it, so
-- any later free number works.
--
-- THE DEFECT. The webhook receipt stops a repeat of ONE processed event id. An
-- older dispute event carries its own id, so the dispute event that arrived
-- LAST set rent_buddy_booking_payments.state: a closure delivered before its
-- opening left a won payment `disputed`, and a lost one `disputed` with its
-- chargeback booked. Nothing durable said which dispute had closed.
--
-- THE CHANGE
--   disputes                      per provider dispute reference: the facts the
--       worker ACCEPTED {state, amountMinor, currency, updatedAt} and the latest
--       report that contradicted them, held for a person (`reconcile`, with a
--       reason). No reason code, evidence, intent, recipient, person or raw
--       event. The worker orders reports per dispute and writes this column and
--       `state` in one compare-and-set (bookingPayments/disputeEvidence.ts).
--   rbbp_dispute_evidence_shape   CHECK: exactly that shape.
--   rbbp_dispute_state            CHECK, for EVERY writer: an accepted loss
--       means `reversed`; an open or held dispute means `disputed` or
--       `reversed`. A worker that predates this column can no longer move a
--       lost or open dispute's payment back. Its write is refused, and the
--       provider retries it until the 4344 worker answers.
--   rab_replay_dispute_evidence() the pending-work replay, below.
--
-- PENDING WORK. A loss booked before 4344 left only its journal posting (scope
-- rab_payments, key rabpay:<payment>:dispute:<ref>:lost). The replay seeds each
-- such loss as accepted evidence and sets its payment `reversed`. It is
-- idempotent, writes no journal row and answers counts only. It runs once
-- below and must run AGAIN once the 4344 worker has replaced the old one, for
-- losses the old worker booked in between. A payment left `disputed` with no
-- evidence (a won dispute whose opening arrived last) cannot be decided from
-- this database: the replay counts those for a person to check against the
-- provider. Nothing is recovered or redelivered automatically.
--
-- NOT CONFIGURED (open policy questions, unanswered on purpose)
--   - recovering a lost dispute from a buddy who was already paid out: no
--     future deduction is scheduled;
--   - who decides a held contradiction (one dispute reported won and lost, an
--     opening after a close, another amount or currency) and how it is cleared;
--   - two losses on one charge that together exceed it (the second is held);
--   - a won and a lost report at the SAME instant: whichever arrived first is
--     accepted, so a lost-first pair has already booked its chargeback.
--
-- DEPLOY ORDER: apply 4344 before the worker that reads `disputes` (until then
-- the service client's v2 capability check refuses that worker's dispute reads
-- and writes; nothing else is gated). Rollback:
-- db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql.

-- One report's facts. `reason` only on a held contradiction.
CREATE FUNCTION public.rab_dispute_facts_ok(f jsonb, held boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN jsonb_typeof(f) IS DISTINCT FROM 'object' THEN false ELSE COALESCE(
        (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(f) AS k)
          = CASE WHEN held THEN ARRAY['amountMinor','currency','reason','state','updatedAt']
                 ELSE ARRAY['amountMinor','currency','state','updatedAt'] END
    AND f->>'state' IN ('needs_response','under_review','won','lost')
    AND jsonb_typeof(f->'amountMinor') = 'number' AND (f->>'amountMinor') ~ '^[0-9]{1,15}$'
    AND jsonb_typeof(f->'currency') = 'string' AND (f->>'currency') ~ '^[A-Z]{3}$'
    AND jsonb_typeof(f->'updatedAt') = 'string'
    AND (f->>'updatedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    AND (NOT held OR (jsonb_typeof(f->'reason') = 'string'
         AND f->>'reason' IN ('outcome_changed','amount_changed','currency_differs','reopened_after_close','exceeds_charge'))),
    false) END
$$;

-- The column: an object of dispute reference -> {accepted, reconcile}, at least one of them set.
CREATE FUNCTION public.rab_dispute_evidence_ok(e jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN jsonb_typeof(e) IS DISTINCT FROM 'object' THEN false ELSE NOT EXISTS (
    SELECT 1 FROM jsonb_each(e) AS x(ref, v)
     WHERE NOT CASE WHEN jsonb_typeof(x.v) IS DISTINCT FROM 'object' THEN false ELSE COALESCE(
           length(x.ref) BETWEEN 1 AND 255
       AND (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(x.v) AS k) = ARRAY['accepted','reconcile']
       AND NOT (x.v->'accepted' = 'null'::jsonb AND x.v->'reconcile' = 'null'::jsonb)
       AND (x.v->'accepted' = 'null'::jsonb OR public.rab_dispute_facts_ok(x.v->'accepted', false))
       AND (x.v->'reconcile' = 'null'::jsonb OR public.rab_dispute_facts_ok(x.v->'reconcile', true)),
       false) END) END
$$;

-- The state every writer must respect while the evidence is held (disputeEvidence.ts evidenceAllowsState).
CREATE FUNCTION public.rab_dispute_state_ok(payment_state text, e jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN jsonb_typeof(e) IS DISTINCT FROM 'object' THEN false
    WHEN EXISTS (SELECT 1 FROM jsonb_each(e) AS x(ref, v) WHERE x.v->'accepted'->>'state' = 'lost')
      THEN payment_state = 'reversed'
    WHEN EXISTS (SELECT 1 FROM jsonb_each(e) AS x(ref, v)
                  WHERE x.v->'reconcile' IS DISTINCT FROM 'null'::jsonb
                     OR x.v->'accepted'->>'state' IN ('needs_response','under_review'))
      THEN payment_state IN ('disputed','reversed')
    ELSE true END
$$;

ALTER TABLE public.rent_buddy_booking_payments ADD COLUMN disputes jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.rent_buddy_booking_payments
  ADD CONSTRAINT rbbp_dispute_evidence_shape CHECK (public.rab_dispute_evidence_ok(disputes)),
  ADD CONSTRAINT rbbp_dispute_state CHECK (public.rab_dispute_state_ok(state, disputes));
COMMENT ON COLUMN public.rent_buddy_booking_payments.disputes IS
  '4344: per provider dispute reference, the accepted facts {state, amountMinor, currency, updatedAt} and the latest contradicting report held for reconciliation. Written with state in one compare-and-set by the Buddy webhook worker; rbbp_dispute_state binds state to it for every writer.';

-- The pending-work replay. Owner-run only: no client or service role may call it.
CREATE FUNCTION public.rab_replay_dispute_evidence() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE seeded integer; undecided integer;
BEGIN
  WITH losses AS (
    SELECT m[1]::uuid AS payment_id, m[2] AS ref, t.currency::text AS currency, t.occurred_at,
           (SELECT (sum(abs(e.amount_minor)) / 2)::bigint FROM public.payment_ledger_entries e WHERE e.transaction_id = t.id) AS amount_minor
      FROM public.payment_transactions t
      CROSS JOIN LATERAL regexp_match(t.idempotency_key,
        '^rabpay:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):dispute:(.{1,255}):lost$') AS m
     WHERE t.scope = 'rab_payments' AND t.kind = 'chargeback'
  ), fresh AS (
    SELECT l.payment_id, jsonb_object_agg(l.ref, jsonb_build_object(
             'accepted', jsonb_build_object('state', 'lost', 'amountMinor', l.amount_minor, 'currency', l.currency,
                           'updatedAt', to_char(l.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
             'reconcile', 'null'::jsonb)) AS evidence
      FROM losses l JOIN public.rent_buddy_booking_payments p ON p.id = l.payment_id
     WHERE NOT (p.disputes ? l.ref)
     GROUP BY l.payment_id
  ), seeded_rows AS (
    UPDATE public.rent_buddy_booking_payments p
       SET disputes = p.disputes || f.evidence, state = 'reversed',
           updated_at = greatest(clock_timestamp(), p.updated_at + interval '1 millisecond')
      FROM fresh f WHERE p.id = f.payment_id
    RETURNING p.id
  )
  SELECT count(*) INTO seeded FROM seeded_rows;
  SELECT count(*) INTO undecided FROM public.rent_buddy_booking_payments WHERE state = 'disputed' AND disputes = '{}'::jsonb;
  RETURN jsonb_build_object('lossesSeeded', seeded, 'disputedWithoutEvidence', undecided);
END $$;

REVOKE ALL ON FUNCTION public.rab_dispute_facts_ok(jsonb, boolean), public.rab_dispute_evidence_ok(jsonb),
  public.rab_dispute_state_ok(text, jsonb), public.rab_replay_dispute_evidence() FROM PUBLIC, anon, authenticated, service_role;
-- The CHECKs run as the writing role: the worker writes as service_role.
GRANT EXECUTE ON FUNCTION public.rab_dispute_facts_ok(jsonb, boolean), public.rab_dispute_evidence_ok(jsonb),
  public.rab_dispute_state_ok(text, jsonb) TO service_role;

SELECT public.rab_replay_dispute_evidence();

-- ── POSTCONDITIONS ──────────────────────────────────────────────────────────
DO $$
DECLARE n integer;
  ev_lost jsonb := '{"d1":{"accepted":{"state":"lost","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00.000Z"},"reconcile":null}}';
  ev_open jsonb := '{"d1":{"accepted":{"state":"needs_response","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00.000Z"},"reconcile":null}}';
  ev_held jsonb := '{"d1":{"accepted":{"state":"won","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00.000Z"},"reconcile":{"state":"lost","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00.000Z","reason":"outcome_changed"}}}';
  ev_won jsonb := '{"d1":{"accepted":{"state":"won","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00.000Z"},"reconcile":null}}';
BEGIN
  SELECT count(*) INTO n FROM pg_constraint
   WHERE conrelid = 'public.rent_buddy_booking_payments'::regclass AND conname IN ('rbbp_dispute_evidence_shape', 'rbbp_dispute_state') AND convalidated;
  IF n <> 2 THEN RAISE EXCEPTION '4344: POSTCONDITION FAILED: the dispute CHECKs are missing (found %)', n; END IF;
  IF NOT (public.rab_dispute_evidence_ok('{}') AND public.rab_dispute_evidence_ok(ev_lost) AND public.rab_dispute_evidence_ok(ev_held)) THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: well-formed evidence is refused';
  END IF;
  IF public.rab_dispute_evidence_ok('[]') OR public.rab_dispute_evidence_ok('{"d1":{"accepted":null,"reconcile":null}}')
     OR public.rab_dispute_evidence_ok('{"d1":{"accepted":{"state":"lost","amountMinor":44.5,"currency":"USD","updatedAt":"2026-08-10T12:00:00Z"},"reconcile":null}}')
     OR public.rab_dispute_evidence_ok('{"d1":{"accepted":{"state":"lost","amountMinor":4400,"currency":"USD","updatedAt":"2026-08-10T12:00:00Z","reasonCode":"fraudulent"},"reconcile":null}}') THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: malformed or over-wide evidence is admitted';
  END IF;
  IF public.rab_dispute_state_ok('disputed', ev_lost) OR public.rab_dispute_state_ok('succeeded', ev_open)
     OR public.rab_dispute_state_ok('succeeded', ev_held) OR NOT public.rab_dispute_state_ok('reversed', ev_lost)
     OR NOT public.rab_dispute_state_ok('refunded', ev_won) OR NOT public.rab_dispute_state_ok('succeeded', '{}') THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: the state rule is wrong';
  END IF;
  IF has_function_privilege('service_role', 'public.rab_replay_dispute_evidence()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rab_replay_dispute_evidence()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.rab_dispute_state_ok(text, jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.rab_dispute_state_ok(text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: function privileges are wrong';
  END IF;
  IF has_column_privilege('anon', 'public.rent_buddy_booking_payments', 'disputes', 'SELECT')
     OR has_column_privilege('authenticated', 'public.rent_buddy_booking_payments', 'disputes', 'SELECT') THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: a client role can read dispute evidence';
  END IF;
  -- Every loss the journal holds for an existing payment is now evidence.
  SELECT count(*) INTO n FROM public.payment_transactions t
   CROSS JOIN LATERAL regexp_match(t.idempotency_key,
     '^rabpay:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):dispute:(.{1,255}):lost$') AS m
   JOIN public.rent_buddy_booking_payments p ON p.id = m[1]::uuid
   WHERE t.scope = 'rab_payments' AND t.kind = 'chargeback' AND NOT (p.disputes ? m[2]);
  IF n <> 0 THEN RAISE EXCEPTION '4344: POSTCONDITION FAILED: % booked loss(es) not replayed', n; END IF;
END $$;
COMMIT;
