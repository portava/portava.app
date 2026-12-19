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
--       `reversed`.
--   rbbp_dispute_fence            TRIGGER, for EVERY writer: a dispute changes a
--       payment only in the statement that records the evidence for it.
--   ptx_rab_chargeback_fence      TRIGGER on the journal: a Buddy chargeback is
--       booked only for a loss already accepted, at that amount and currency.
--   rab_replay_dispute_evidence() the pending-work replay, below.
--   rab_dispute_findings()        everything a person still has to settle.
--   rab_require_settled_disputes() raises while there is any. A release step.
--
-- THE PREVIOUS WORKER never writes `disputes`, and on a loss it books the
-- chargeback BEFORE it moves the state. The CHECK alone did not stop it: a won
-- dispute leaves the state free, so its stale opening or late loss was applied
-- and answered 200, and a processed event id is never examined again. From the
-- moment this file commits, each of its dispute writes is refused before it has
-- any effect. It answers 503, the receipt stays unprocessed, and the provider
-- retries until the 4344 worker decides. Nothing else it does is affected. The
-- two table locks below make it wait while the replay and the fence go in, so no
-- write lands between them.
--
-- PENDING WORK. rab_replay_dispute_evidence() compares every payment with the
-- journal (scope rab_payments, key rabpay:<payment>:dispute:<ref>:lost) and with
-- its own evidence. It books nothing, deletes nothing and replaces no accepted
-- closure. A chargeback that a reversal has corrected counts as no loss.
--   PROVABLE, restored
--     a booked loss with no evidence, or whose dispute was still open: accepted
--       as lost, and the payment is `reversed`;
--     an accepted loss whose payment was moved to `disputed`: `reversed` again.
--   CONTRADICTORY, held in `reconcile` for a person, out of payouts meanwhile
--     a booked loss against a dispute accepted as won, or at another amount or
--       currency, or beyond the charge: the booked loss is the held report;
--     a state that the evidence and the journal do not explain: `state_moved` on
--       that payment's disputes, restating their own accepted facts. What the
--       previous worker was told was never recorded, so it is not guessed.
--   UNDECIDABLE, counted and left alone: `disputed` or `reversed` with nothing
--       on record. A person checks the provider.
-- It answers counts only, and running it again changes nothing.
--
-- FORWARD RECOVERY IS THIS FILE. The rollback keeps `disputes` and its accepted
-- evidence and drops everything else. Applying this file again takes the kept
-- column over: it first checks the column's type, default, nullability and
-- grants, and that the kept evidence is well formed, and refuses as a whole
-- (nothing changed) when any differs or a function, CHECK or trigger of this
-- file is still there. Then it runs the same replay and installs the same fence.
--
-- A PERSON SETTLES a held dispute in ONE statement as the owner: the corrected
-- `disputes` (that reference's `reconcile` back to null) together with the state
-- that follows from it. The fence refuses the state alone, and the findings keep
-- listing a row whose evidence alone was changed.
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
-- DEPLOY ORDER
--   1. Apply 4344 (until then the service client's v2 capability check refuses
--      the new worker's dispute reads and writes; nothing else is gated).
--   2. SELECT * FROM public.rab_dispute_findings(); settle what it lists.
--   3. SELECT public.rab_require_settled_disputes(); it must not raise.
--   4. Roll the worker that reads `disputes` out. The overlap is safe in any
--      order; until step 4 finishes, disputes wait in the provider's retries, so
--      finish it well inside the provider's retry period.
-- Rollback: db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql.

-- Journal first, then payments: the order in which a posting reads them.
LOCK TABLE public.payment_transactions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.rent_buddy_booking_payments IN ACCESS EXCLUSIVE MODE;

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
         AND f->>'reason' IN ('outcome_changed','amount_changed','currency_differs','reopened_after_close','exceeds_charge','state_moved'))),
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

-- An accepted loss; and a dispute still open or held for a person. Both only for well-formed evidence.
CREATE FUNCTION public.rab_dispute_lost(e jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_each(e) AS x(ref, v) WHERE x.v->'accepted'->>'state' = 'lost')
$$;
CREATE FUNCTION public.rab_dispute_unsettled(e jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_each(e) AS x(ref, v)
                  WHERE x.v->'reconcile' IS DISTINCT FROM 'null'::jsonb
                     OR x.v->'accepted'->>'state' IN ('needs_response','under_review'))
$$;

-- The state every writer must respect while the evidence is held (disputeEvidence.ts evidenceAllowsState).
CREATE FUNCTION public.rab_dispute_state_ok(payment_state text, e jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN jsonb_typeof(e) IS DISTINCT FROM 'object' THEN false
    WHEN public.rab_dispute_lost(e) THEN payment_state = 'reversed'
    WHEN public.rab_dispute_unsettled(e) THEN payment_state IN ('disputed','reversed')
    ELSE true END
$$;

-- A first install adds the column. After a rollback it is still there, with its evidence.
ALTER TABLE public.rent_buddy_booking_payments ADD COLUMN IF NOT EXISTS disputes jsonb NOT NULL DEFAULT '{}'::jsonb;
DO $column$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.rent_buddy_booking_payments'::regclass AND a.attname = 'disputes' AND NOT a.attisdropped
     AND a.atttypid = 'pg_catalog.jsonb'::regtype AND a.attnotnull AND a.attgenerated = '' AND a.attidentity = ''
     AND a.attacl IS NULL AND pg_get_expr(d.adbin, d.adrelid) = '''{}''::jsonb';
  IF n <> 1 THEN
    RAISE EXCEPTION '4344: rent_buddy_booking_payments.disputes is not the column this file defines (jsonb NOT NULL DEFAULT ''{}'', no column grants); nothing was changed';
  END IF;
  SELECT count(*) INTO n FROM public.rent_buddy_booking_payments WHERE NOT public.rab_dispute_evidence_ok(disputes);
  IF n <> 0 THEN
    RAISE EXCEPTION '4344: % payment(s) keep dispute evidence this file cannot read; nothing was changed', n;
  END IF;
END $column$;
COMMENT ON COLUMN public.rent_buddy_booking_payments.disputes IS
  '4344: per provider dispute reference, the accepted facts {state, amountMinor, currency, updatedAt} and the latest contradicting report held for reconciliation. Written with state in one compare-and-set by the Buddy webhook worker; rbbp_dispute_state binds state to it and rbbp_dispute_fence refuses a dispute state that moves without it, for every writer.';

-- Every standing Buddy dispute chargeback, by the payment and dispute its key names.
-- booked_at is the database's clock (ptx_admit); occurred_at is the provider's.
CREATE FUNCTION public.rab_booked_losses()
RETURNS TABLE (payment_id uuid, dispute_ref text, currency text, amount_minor bigint, occurred_at timestamptz, booked_at timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT m[1]::uuid, m[2], t.currency::text, t.original_amount_minor, date_trunc('milliseconds', t.occurred_at), t.created_at
    FROM public.payment_transactions t
    LEFT JOIN LATERAL regexp_match(t.idempotency_key,
      '^rabpay:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):dispute:(.{1,255}):lost$') AS m ON true
   WHERE t.scope = 'rab_payments' AND t.kind = 'chargeback'
     AND NOT EXISTS (SELECT 1 FROM public.payment_transactions r WHERE r.reverses_transaction_id = t.id)
$$;

-- What a person still has to settle. Owner-run only: it names payments and disputes.
--   <a reconcile reason>    a held contradiction
--   loss_not_booked         an accepted loss with no chargeback at that amount. The next
--                           delivery of that dispute books it; one that stays was lost.
--   booking_without_loss    a chargeback whose dispute is not accepted as lost at that amount
--   booking_without_payment a chargeback that names no payment
--   disputed_unexplained    `disputed`, and no dispute on record is open or held
--   reversed_unexplained    `reversed`, with neither an accepted loss nor a held dispute
CREATE FUNCTION public.rab_dispute_findings() RETURNS TABLE (payment_id uuid, dispute_ref text, finding text)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH entries AS (
    SELECT p.id, x.ref, x.v->'accepted' AS accepted, x.v->'reconcile'->>'reason' AS reason
      FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL jsonb_each(p.disputes) AS x(ref, v)
  ), booked AS MATERIALIZED (
    SELECT * FROM public.rab_booked_losses()
  )
  SELECT e.id, e.ref, e.reason FROM entries e WHERE e.reason IS NOT NULL
  UNION ALL
  SELECT e.id, e.ref, 'loss_not_booked' FROM entries e
   WHERE e.accepted->>'state' = 'lost' AND (e.accepted->>'amountMinor')::bigint > 0
     AND NOT EXISTS (SELECT 1 FROM booked b WHERE b.payment_id = e.id AND b.dispute_ref = e.ref
                        AND b.amount_minor = (e.accepted->>'amountMinor')::bigint AND b.currency = e.accepted->>'currency')
  UNION ALL
  SELECT b.payment_id, b.dispute_ref, CASE WHEN p.id IS NULL THEN 'booking_without_payment' ELSE 'booking_without_loss' END
    FROM booked b LEFT JOIN public.rent_buddy_booking_payments p ON p.id = b.payment_id
   WHERE NOT EXISTS (SELECT 1 FROM entries e WHERE e.id = b.payment_id AND e.ref = b.dispute_ref AND e.accepted->>'state' = 'lost'
                        AND (e.accepted->>'amountMinor')::bigint = b.amount_minor AND e.accepted->>'currency' = b.currency)
  UNION ALL
  SELECT p.id, NULL, p.state || '_unexplained' FROM public.rent_buddy_booking_payments p
   WHERE (p.state = 'disputed' AND NOT public.rab_dispute_unsettled(p.disputes))
      OR (p.state = 'reversed' AND NOT public.rab_dispute_lost(p.disputes)
          AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.id = p.id AND e.reason IS NOT NULL))
$$;

-- The release step: refuses while anything is unsettled. Counts only.
CREATE FUNCTION public.rab_require_settled_disputes() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE found_ text;
BEGIN
  SELECT string_agg(f.finding || '=' || f.n, ', ' ORDER BY f.finding) INTO found_
    FROM (SELECT finding, count(*) AS n FROM public.rab_dispute_findings() GROUP BY finding) f;
  IF found_ IS NOT NULL THEN
    RAISE EXCEPTION 'Buddy disputes are not settled: %', found_ USING ERRCODE = 'RB409',
      HINT = 'SELECT * FROM public.rab_dispute_findings() as the owner names each one.';
  END IF;
END $$;

-- The pending-work replay (see the header). Owner-run only: no client or service role may call it.
CREATE FUNCTION public.rab_replay_dispute_evidence() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  none CONSTANT jsonb := 'null';
  p record; l record;
  e jsonb; entry jsonb; acc jsonb; held jsonb; fact jsonb;
  why text; target text; others bigint; moved boolean;
  seeded integer := 0; restored integer := 0; contradictions integer := 0;
BEGIN
  FOR p IN
    SELECT q.id, q.state, q.disputes, q.currency, q.amount_minor, q.updated_at, b.losses, b.booked_at
      FROM public.rent_buddy_booking_payments q
      LEFT JOIN (SELECT r.payment_id, max(r.booked_at) AS booked_at, jsonb_agg(to_jsonb(r) ORDER BY r.occurred_at, r.dispute_ref) AS losses
                   FROM public.rab_booked_losses() r GROUP BY r.payment_id) b ON b.payment_id = q.id
     WHERE q.disputes <> '{}'::jsonb OR b.payment_id IS NOT NULL
     ORDER BY q.id FOR UPDATE OF q
  LOOP
    e := p.disputes; target := p.state; moved := false;

    -- 1. Each booked loss is accepted, already accepted, or held against what was accepted.
    FOR l IN SELECT b.* FROM jsonb_array_elements(p.losses) WITH ORDINALITY AS a(loss, n)
              CROSS JOIN LATERAL jsonb_to_record(a.loss) AS b(dispute_ref text, currency text, amount_minor bigint, occurred_at timestamptz)
              ORDER BY a.n LOOP
      entry := coalesce(e->l.dispute_ref, '{"accepted":null,"reconcile":null}'::jsonb);
      acc := entry->'accepted'; held := entry->'reconcile';
      fact := jsonb_build_object('state', 'lost', 'amountMinor', l.amount_minor, 'currency', l.currency,
                'updatedAt', to_char(l.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
      IF acc->>'state' IN ('won','lost') THEN
        why := CASE WHEN acc->>'state' = 'won' THEN 'outcome_changed' WHEN acc->>'currency' <> l.currency THEN 'currency_differs'
                    WHEN (acc->>'amountMinor')::bigint <> l.amount_minor THEN 'amount_changed' END;
        CONTINUE WHEN why IS NULL;
      ELSE
        SELECT coalesce(sum((x.v->'accepted'->>'amountMinor')::bigint), 0) INTO others FROM jsonb_each(e) AS x(ref, v)
         WHERE x.ref <> l.dispute_ref AND x.v->'accepted'->>'state' = 'lost';
        why := CASE WHEN l.currency <> p.currency THEN 'currency_differs' WHEN others + l.amount_minor > p.amount_minor THEN 'exceeds_charge' END;
      END IF;
      IF why IS NULL THEN
        seeded := seeded + 1;
        -- An opening reported after the loss is the contradiction (disputeEvidence.ts keeps the same pair).
        IF held = none AND acc <> none AND (acc->>'updatedAt')::timestamptz > l.occurred_at THEN
          held := acc || '{"reason":"reopened_after_close"}'::jsonb;
          contradictions := contradictions + 1;
        END IF;
        acc := fact;
      ELSIF held = none THEN -- never replaces a report already held: the findings list both
        held := fact || jsonb_build_object('reason', why);
        contradictions := contradictions + 1;
      END IF;
      e := e || jsonb_build_object(l.dispute_ref, jsonb_build_object('accepted', acc, 'reconcile', held));
    END LOOP;

    -- 2. The state that follows, and whether anything on record explains the one found.
    IF public.rab_dispute_lost(e) THEN
      target := 'reversed';
      -- A chargeback newer than the row's last write is a worker that stopped between the two. Otherwise a
      -- later report returned the money state, and only `reversed` and `disputed` are explained by the loss.
      moved := p.state NOT IN ('reversed','disputed') AND (public.rab_dispute_lost(p.disputes) OR p.updated_at > p.booked_at);
    ELSIF public.rab_dispute_unsettled(e) THEN
      moved := p.state NOT IN ('reversed','disputed') OR (p.state = 'reversed' AND p.booked_at IS NULL);
      IF p.state <> 'reversed' THEN target := 'disputed'; END IF;
    ELSE
      moved := p.state IN ('disputed','reversed');
    END IF;
    IF moved THEN
      SELECT e || coalesce(jsonb_object_agg(x.ref, x.v || jsonb_build_object('reconcile', x.v->'accepted' || '{"reason":"state_moved"}'::jsonb)), '{}'::jsonb),
             contradictions + count(*)
        INTO e, contradictions FROM jsonb_each(e) AS x(ref, v) WHERE x.v->'reconcile' = none;
    END IF;

    IF target <> p.state THEN restored := restored + 1; END IF;
    IF target <> p.state OR e <> p.disputes THEN
      UPDATE public.rent_buddy_booking_payments SET disputes = e, state = target,
             updated_at = greatest(clock_timestamp(), p.updated_at + interval '1 millisecond') WHERE id = p.id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('lossesSeeded', seeded, 'statesRestored', restored, 'contradictionsHeld', contradictions,
    'disputedWithoutEvidence', (SELECT count(*) FROM public.rent_buddy_booking_payments q WHERE q.state = 'disputed' AND NOT public.rab_dispute_unsettled(q.disputes)),
    'unsettled', (SELECT count(*) FROM public.rab_dispute_findings()));
END $$;

SELECT public.rab_replay_dispute_evidence();

ALTER TABLE public.rent_buddy_booking_payments
  ADD CONSTRAINT rbbp_dispute_evidence_shape CHECK (public.rab_dispute_evidence_ok(disputes)),
  ADD CONSTRAINT rbbp_dispute_state CHECK (public.rab_dispute_state_ok(state, disputes));

-- The fence. Neither message names a payment, a person or a dispute.
-- A write that leaves the evidence as it was is refused when
--   - the payment would enter or leave `disputed` or `reversed`; or
--   - it changes nothing but `state` and `updated_at`, and leaves one of the four
--     states a dispute report can: the previous worker's dispute write, also when
--     the state does not move (a win for a payment still `succeeded`, a second
--     opening for one already `disputed`). Answered 200, such a report is lost.
--     The intent path also writes its counters and snapshot, and checkout and
--     cancellation never leave a payment in these four states.
CREATE FUNCTION public.rab_dispute_state_fence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE moves boolean := NEW.state <> OLD.state AND (OLD.state IN ('disputed','reversed') OR NEW.state IN ('disputed','reversed'));
BEGIN
  IF (CASE WHEN NEW.disputes = OLD.disputes
          THEN moves OR (NEW.state IN ('succeeded','partially_refunded','disputed','reversed')
                 AND to_jsonb(NEW) - ARRAY['state','updated_at'] = to_jsonb(OLD) - ARRAY['state','updated_at'])
          ELSE moves AND ((NEW.state = 'reversed' AND NOT public.rab_dispute_lost(NEW.disputes))
                 OR (NEW.state = 'disputed' AND NOT public.rab_dispute_unsettled(NEW.disputes))) END) THEN
    RAISE EXCEPTION 'rbbp_dispute_fence: a dispute changes a payment only together with the evidence for it (4344)' USING ERRCODE = 'RB409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rbbp_dispute_fence BEFORE UPDATE OF state ON public.rent_buddy_booking_payments
  FOR EACH ROW EXECUTE FUNCTION public.rab_dispute_state_fence();

-- BEFORE INSERT also runs for a replay that ON CONFLICT then skips: an accepted loss passes it every time.
CREATE FUNCTION public.rab_chargeback_fence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE m text[]; accepted jsonb;
BEGIN
  m := regexp_match(NEW.idempotency_key, '^rabpay:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):dispute:(.{1,255}):lost$');
  SELECT p.disputes->m[2]->'accepted' INTO accepted FROM public.rent_buddy_booking_payments p WHERE p.id = m[1]::uuid;
  IF accepted->>'state' IS DISTINCT FROM 'lost' OR (accepted->>'amountMinor')::bigint IS DISTINCT FROM NEW.original_amount_minor
     OR accepted->>'currency' IS DISTINCT FROM NEW.currency::text THEN
    RAISE EXCEPTION 'ptx_rab_chargeback_fence: a Buddy chargeback is booked only for a dispute already accepted as lost (4344)' USING ERRCODE = 'RB409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ptx_rab_chargeback_fence BEFORE INSERT ON public.payment_transactions FOR EACH ROW
  WHEN (NEW.scope = 'rab_payments' AND NEW.kind = 'chargeback')
  EXECUTE FUNCTION public.rab_chargeback_fence();

REVOKE ALL ON FUNCTION public.rab_dispute_facts_ok(jsonb, boolean), public.rab_dispute_evidence_ok(jsonb),
  public.rab_dispute_lost(jsonb), public.rab_dispute_unsettled(jsonb), public.rab_dispute_state_ok(text, jsonb),
  public.rab_booked_losses(), public.rab_dispute_findings(), public.rab_require_settled_disputes(), public.rab_replay_dispute_evidence(),
  public.rab_dispute_state_fence(), public.rab_chargeback_fence() FROM PUBLIC, anon, authenticated, service_role;
-- The CHECKs and the fence run as the writing role: the worker writes as service_role.
GRANT EXECUTE ON FUNCTION public.rab_dispute_facts_ok(jsonb, boolean), public.rab_dispute_evidence_ok(jsonb),
  public.rab_dispute_lost(jsonb), public.rab_dispute_unsettled(jsonb), public.rab_dispute_state_ok(text, jsonb) TO service_role;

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
  SELECT count(*) INTO n FROM pg_trigger
   WHERE tgenabled = 'O' AND NOT tgisinternal AND (tgrelid, tgname) IN
     (('public.rent_buddy_booking_payments'::regclass, 'rbbp_dispute_fence'), ('public.payment_transactions'::regclass, 'ptx_rab_chargeback_fence'));
  IF n <> 2 THEN RAISE EXCEPTION '4344: POSTCONDITION FAILED: the dispute fence is missing (found %)', n; END IF;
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
  SELECT count(*) INTO n FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role)
   CROSS JOIN unnest(ARRAY['public.rab_replay_dispute_evidence()','public.rab_dispute_findings()','public.rab_booked_losses()',
     'public.rab_require_settled_disputes()']::regprocedure[]) AS f(fn)
   WHERE has_function_privilege(r.role, f.fn, 'EXECUTE');
  IF n <> 0 OR has_function_privilege('anon', 'public.rab_dispute_state_ok(text, jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.rab_dispute_state_ok(text, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '4344: POSTCONDITION FAILED: function privileges are wrong';
  END IF;
  SELECT count(*) INTO n FROM unnest(ARRAY['anon','authenticated']) AS r(role) CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE']) AS a(act)
   WHERE has_column_privilege(r.role, 'public.rent_buddy_booking_payments', 'disputes', a.act);
  IF n <> 0 THEN RAISE EXCEPTION '4344: POSTCONDITION FAILED: a client role can read or write dispute evidence'; END IF;
  -- Every standing loss the journal holds for an existing payment is accepted at its amount, or held for a person.
  SELECT count(*) INTO n FROM public.rab_booked_losses() b JOIN public.rent_buddy_booking_payments p ON p.id = b.payment_id
   WHERE NOT coalesce(p.disputes->b.dispute_ref->'reconcile' <> 'null'::jsonb
     OR (p.disputes->b.dispute_ref->'accepted'->>'state' = 'lost' AND p.disputes->b.dispute_ref->'accepted'->>'currency' = b.currency
         AND (p.disputes->b.dispute_ref->'accepted'->>'amountMinor')::bigint = b.amount_minor), false);
  IF n <> 0 THEN RAISE EXCEPTION '4344: POSTCONDITION FAILED: % booked loss(es) neither accepted nor held', n; END IF;
END $$;
COMMIT;
