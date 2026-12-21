-- 4393 · Who bears a lost Buddy dispute, what an open one holds, and how Finance settles the rest (Payments owner, 2026-12-18).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4393
-- was free on every branch and worktree checked on 2026-12-18. It depends on
-- 4344, 4347, 4386 and 4392. Roll it back before any of them.
--
-- THE RULES (owner, 2026-12-18).
--   1. "Buddies are liable only for their proportional earnings from a lost dispute, capped at what they earned.
--      Portava absorbs its commission share."
--   2. "Hold only the disputed amount. Do not freeze unrelated earnings."
--   3. "Finance resolves contradictory dispute reports and deleted-account losses manually. Preserve the financial
--      history and require an audited decision for any write-off."
--
-- 1. THE SHARE. The provider takes the whole disputed amount from the Buddy's balance, and the journal keeps booking
--    that in full (4344). What Portava bears comes back to the Buddy: as fee returned at the provider, and for the part
--    no returned fee covers yet as `loss_adjustment_minor`, booked against platform_revenue. The API works it out
--    (bookingPayments/lossShare.ts) and stores it with its posting. Readers add the stored figure.
-- 2. ONE TRANSACTION. rab_commit_payment writes a payment and books what that write owes, or does neither. Before, the
--    posting came first and the row after it: a row that was not written, or two events at once, booked one change twice.
-- 3. THE BALANCE. rab_payout_balance holds only what is disputed, adds the stored adjustment, counts a refunded charge
--    whose remainder is below zero, and counts a debt Finance wrote off.
-- 4. FINANCE. rab_settle_dispute takes the provider's own closing answer where reports contradict each other.
--    rab_write_off_debt and rab_write_off_fare_loss give up a debt. Each writes one append-only row in
--    rab_finance_decisions, in the transaction that books it. Nothing here runs by itself.
-- 5. FAILED REFUNDS. One that fails at the bank gives its money back to the Buddy's balance while the traveller is still
--    owed it. It is held until a person asks for the refund again or rab_close_failed_refund records that it is not, and
--    how much the traveller was paid outside the provider. The rescue sweep does neither: 4392's rab_rescue_finance_state,
--    replaced here, leaves it to that person.
--
-- 6. THE FLOOR. 3822 lets only a chargeback take what a Buddy is owed below zero. rab_may_owe names three bookings that
--    may as well, because none of them makes anybody carry more than before: see there.
-- 7. NO JIT. The planner overrates these nested functions a thousandfold; compiling a query that takes 6 ms took 2 s a call.
-- 8. UNREADABLE REPORTS. A dispute the API could not read in full, such as one with a status that did not exist before, is
--    kept with null for what it did not say. All of its charge is held until Finance settles it with the provider's answer.
-- DEPLOY. Apply it, stop new traffic to the API workers from before it and let them finish, then look:
--   SELECT * FROM public.rab_payment_books() WHERE (payable_minor,clearing_minor) IS DISTINCT FROM (payable_booked,clearing_booked);
-- Start the new workers when it is empty. A payment listed there was booked by a worker that stopped before it wrote the
-- row. An old worker finishes it when the provider sends that event again; a new one would book it a second time.
--
-- A loss accepted before this file has no share booked yet. Nothing is booked here: rab_loss_findings() lists each one,
-- and the provider's next event for that dispute or `settle-dispute` books it.
BEGIN;
SET LOCAL lock_timeout='5s';

DO $pre$
BEGIN
 IF to_regprocedure('public.rab_dispute_findings()') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): 4344 is not applied.'; END IF;
 IF to_regprocedure('public.trail_fare_losses(uuid)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): 4347 is not applied.'; END IF;
 IF to_regprocedure('public.rab_payout_balance(uuid,text,uuid)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): 4386 is not applied.'; END IF;
 IF to_regprocedure('public.rab_finance_operator(uuid)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): 4392 is not applied.'; END IF;
END $pre$;

-- ── 1. The share, stored ─────────────────────────────────────────────────────
ALTER TABLE public.rent_buddy_booking_payments ADD COLUMN loss_adjustment_minor bigint NOT NULL DEFAULT 0;
ALTER TABLE public.rent_buddy_booking_payments ADD CONSTRAINT rbbp_loss_adjustment CHECK (
 loss_adjustment_minor=0 OR (loss_adjustment_minor>0 AND jsonb_path_exists(disputes,'$.*.accepted ? (@.state=="lost")')));
COMMENT ON COLUMN public.rent_buddy_booking_payments.loss_adjustment_minor IS
 '4393: what Portava bears of this charge''s lost disputes and no returned fee covers yet. It states what is booked: rab_commit_payment and rab_settle_dispute write it with its posting, and rab_loss_findings shows a figure written any other way.';

-- The balance now reads every charge of one Buddy, refunded ones too.
DROP INDEX public.rbbp_party_currency;
CREATE INDEX rbbp_party_currency ON public.rent_buddy_booking_payments(recipient_party_id,currency);

-- ── 2. Every decision Finance makes about a dispute or a debt ────────────────
CREATE TABLE public.rab_finance_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('dispute_settled','debt_written_off','write_off_taken_back','fare_loss_written_off','refund_not_repeated')),
 payment_id uuid REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 dispute_ref text,
 refund_id uuid REFERENCES public.rent_buddy_payment_refunds(id) ON DELETE RESTRICT,
 -- For a write-off and for taking one back: the charge whose shortfall it covers, the payout that charge had left in, and
 -- for a charge that two payouts paid the other one, which it was in then. Then what it covers is measured by: the disputes
 -- of the charge that had been lost, what had been refunded, what the charge had for the Buddy with only those, and the
 -- payouts that had paid more than their own charges (rab_write_offs).
 payout_id uuid REFERENCES public.rent_buddy_monthly_payouts(id) ON DELETE RESTRICT,
 paid_again_in uuid REFERENCES public.rent_buddy_monthly_payouts(id) ON DELETE RESTRICT,
 losses text[],
 refunded_minor bigint,
 charge_net_minor bigint,
 credit_payouts uuid[],
 party_id uuid REFERENCES public.payment_parties(id) ON DELETE RESTRICT,
 fare_key text,
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 -- What Portava gave up by this decision; below zero when it took an earlier write-off back.
 amount_minor bigint NOT NULL,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 2000),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 previous jsonb NOT NULL CHECK(jsonb_typeof(previous)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT rfd_refund CHECK((kind='refund_not_repeated')=(refund_id IS NOT NULL)),
 CONSTRAINT rfd_charge CHECK(num_nulls(losses,refunded_minor,charge_net_minor,credit_payouts)=CASE WHEN kind IN ('debt_written_off','write_off_taken_back') THEN 0 ELSE 4 END
  AND (payout_id IS NULL OR charge_net_minor IS NOT NULL) AND (paid_again_in IS NULL OR coalesce(paid_again_in<>payout_id,false))),
 CONSTRAINT rfd_subject CHECK(CASE kind
  WHEN 'refund_not_repeated' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0
  WHEN 'dispute_settled' THEN payment_id IS NOT NULL AND dispute_ref IS NOT NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor>=0
  WHEN 'debt_written_off' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor>0
  WHEN 'write_off_taken_back' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor<0
  ELSE payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NOT NULL AND amount_minor>0 END),
 CONSTRAINT rfd_fare_once UNIQUE(fare_key)
);
CREATE INDEX rfd_party ON public.rab_finance_decisions(party_id,currency) WHERE party_id IS NOT NULL;
CREATE INDEX rfd_refund ON public.rab_finance_decisions(refund_id) WHERE refund_id IS NOT NULL;
COMMENT ON TABLE public.rab_finance_decisions IS
 '4393: every dispute Finance settled, every debt it wrote off and every failed refund it gave up, with the operator, the reason and what it rested on. Append only.';
ALTER TABLE public.rab_finance_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_finance_decisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_finance_decisions TO service_role;
CREATE TRIGGER rfd_append_only BEFORE UPDATE OR DELETE ON public.rab_finance_decisions
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rfd_no_truncate BEFORE TRUNCATE ON public.rab_finance_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

-- A refund that failed at the bank puts its money back on the Buddy's balance, and the traveller is still owed it. It is
-- held until the refund is asked for again, or until Finance decides here that it is not. Money given back by hand may
-- cover it. When that fails too it is owed again, and Finance decides about the same refund once more.
ALTER TABLE public.rent_buddy_payment_refunds ADD COLUMN not_repeated_by uuid REFERENCES public.rab_finance_decisions(id) ON DELETE RESTRICT;
ALTER TABLE public.rent_buddy_payment_refunds ADD COLUMN given_up_minor bigint;
ALTER TABLE public.rent_buddy_payment_refunds ADD COLUMN paid_outside_minor bigint;
ALTER TABLE public.rent_buddy_payment_refunds ADD COLUMN given_up_by_hand_minor bigint;
ALTER TABLE public.rent_buddy_payment_refunds ADD CONSTRAINT rbprf_given_up CHECK(num_nulls(not_repeated_by,given_up_minor,paid_outside_minor,given_up_by_hand_minor) IN (0,4)
  AND paid_outside_minor BETWEEN 0 AND given_up_minor AND given_up_by_hand_minor>=0);
COMMENT ON COLUMN public.rent_buddy_payment_refunds.not_repeated_by IS
 '4393: the last Finance decision that this failed refund is not asked for again. Only rab_close_failed_refund writes it and the three amounts.';
COMMENT ON COLUMN public.rent_buddy_payment_refunds.given_up_minor IS
 '4393: how much of this refund was still owed when Finance gave it up, over all its decisions. It is not asked for again under this request.';
COMMENT ON COLUMN public.rent_buddy_payment_refunds.paid_outside_minor IS
 '4393: how much of given_up_minor the traveller was paid outside the provider. No refund of this charge may send that much again.';
COMMENT ON COLUMN public.rent_buddy_payment_refunds.given_up_by_hand_minor IS
 '4393: how much of this refund was covered by money given back by hand at the provider when it was given up. It is owed again when that money comes back.';

-- The last attempt of each refund asked for on one charge. One refused before it was sent changes nothing about the one
-- before it. refundAttempts.ts reads the keys the same way.
CREATE FUNCTION public.rab_refund_attempts(p_payment uuid) RETURNS SETOF public.rent_buddy_payment_refunds
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT ON (regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$','')) r.* FROM public.rent_buddy_payment_refunds r
  WHERE r.booking_payment_id=p_payment AND r.state<>'refused'
  ORDER BY regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$',''),coalesce(substring(r.idempotency_key FROM ':again:([0-9]{1,6})$')::integer,1) DESC
$$;
-- What was decided to go back on one charge and has not. refundPosition() in refundAttempts.ts is the same rule with the same
-- figures. `owed` is all of it: every refund that is not given up, and what money given by hand had covered of those that are,
-- but never more than the charge took less what the traveller was paid outside the provider.
--   open         the part of it that no refund on its way asks for: what those that failed may be owed at most
--   again        the part of that for refunds Finance gave up, because money that covered them came back since
--   unexplained  what the charge has given back that neither a refund of ours nor one given up explains
--   unclear      as much of that as refunds that failed may be covered by: the provider still counts one, or money was given
--                back by hand, in its place or for something else. One that was asked for again counts until it is made.
CREATE FUNCTION public.rab_refund_position(p public.rent_buddy_booking_payments) RETURNS TABLE(owed_minor bigint,open_minor bigint,again_minor bigint,unexplained_minor bigint,unclear_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH a AS (
  SELECT coalesce(r.amount_minor,p.amount_captured_minor) AS minor,r.not_repeated_by IS NULL AS stands,r.state='succeeded' AS made,r.state IN ('requested','pending') AS under_way,
    r.state IN ('failed','canceled') OR r.state IN ('requested','pending') AND EXISTS(SELECT FROM public.rent_buddy_payment_refunds e WHERE e.booking_payment_id=p.id AND e.state IN ('failed','canceled')
      AND regexp_replace(e.idempotency_key,':again:[0-9]{1,6}$','')=regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$','')) AS failed,
    coalesce(r.paid_outside_minor,0) AS outside,coalesce(r.given_up_by_hand_minor,0) AS by_hand
   FROM public.rab_refund_attempts(p.id) r
 ), t AS (
  SELECT coalesce(sum(minor) FILTER(WHERE stands),0)+coalesce(sum(by_hand),0) AS decided,coalesce(sum(minor) FILTER(WHERE stands AND under_way),0) AS under_way,
    coalesce(sum(minor) FILTER(WHERE stands AND failed),0) AS failed,coalesce(sum(by_hand),0) AS by_hand,p.amount_captured_minor-coalesce(sum(outside),0) AS most,
    greatest(0,p.amount_refunded_minor-coalesce(sum(minor) FILTER(WHERE made),0)) AS beside FROM a
 ), o AS (
  SELECT t.*,greatest(0,least(most,decided)-p.amount_refunded_minor) AS owed,greatest(0,least(most,decided-under_way)-p.amount_refunded_minor) AS open FROM t
 )
 SELECT owed::bigint,open::bigint,least(open,greatest(0,by_hand-beside))::bigint,greatest(0,beside-by_hand)::bigint,least(failed,greatest(0,beside-by_hand))::bigint FROM o
$$;
CREATE FUNCTION public.rab_refund_owed(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$ SELECT owed_minor FROM public.rab_refund_position(p) $$;

-- No writer can give a refund up without the decision for exactly that refund, the one that follows the last, and with the
-- amounts it names. Nobody can ask again for one that was given up. An insert waits for a decision being taken on the same
-- charge; an update already holds its row, which the decision locks as well. So the last look before a refund is sent is
-- here: what a decision has just recorded as paid outside the provider does not go out with a refund of everything that was
-- checked before it (recheck in refunds.ts, which then sends the rest). It holds for a server that does not check as well.
CREATE FUNCTION public.rab_refund_not_repeated_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE was public.rent_buddy_payment_refunds; outside bigint; room bigint;
BEGIN
 IF TG_OP='UPDATE' THEN was:=OLD; END IF;
 IF (NEW.not_repeated_by,NEW.given_up_minor,NEW.paid_outside_minor,NEW.given_up_by_hand_minor) IS DISTINCT FROM (was.not_repeated_by,was.given_up_minor,was.paid_outside_minor,was.given_up_by_hand_minor)
   AND NOT EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.id=NEW.not_repeated_by AND d.kind='refund_not_repeated' AND d.refund_id=NEW.id
     AND d.previous->>'decisionId' IS NOT DISTINCT FROM was.not_repeated_by::text
     AND NEW.given_up_minor=coalesce(was.given_up_minor,0)+(d.evidence->>'owedMinor')::bigint AND NEW.paid_outside_minor=coalesce(was.paid_outside_minor,0)+(d.evidence->>'paidOutsideMinor')::bigint
     AND NEW.given_up_by_hand_minor=(d.evidence->>'coveredByHandMinor')::bigint) THEN
  RAISE EXCEPTION 'Only a Finance decision gives a failed refund up (4393).' USING ERRCODE='RB409';
 END IF;
 IF NEW.state IN ('requested','pending') THEN
  IF TG_OP='INSERT' THEN PERFORM 1 FROM public.rent_buddy_booking_payments p WHERE p.id=NEW.booking_payment_id FOR KEY SHARE; END IF;
  IF EXISTS(SELECT FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=NEW.booking_payment_id AND r.not_repeated_by IS NOT NULL
     AND regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$','')=regexp_replace(NEW.idempotency_key,':again:[0-9]{1,6}$','')) THEN
   RAISE EXCEPTION 'Finance decided that this refund is not asked for again (4393).' USING ERRCODE='RB409';
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND NEW.state='pending' AND was.state='requested' THEN
  SELECT coalesce(sum(r.paid_outside_minor),0),p.amount_captured_minor-greatest(p.amount_refunded_minor,coalesce(sum(coalesce(r.amount_minor,p.amount_captured_minor)) FILTER(WHERE r.state IN ('requested','pending','succeeded') AND r.id<>NEW.id),0))
    INTO outside,room FROM public.rent_buddy_booking_payments p LEFT JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id WHERE p.id=NEW.booking_payment_id GROUP BY p.id;
  IF outside>0 AND coalesce(NEW.amount_minor,room)>room-outside THEN
   RAISE EXCEPTION 'The traveller was paid % of this charge outside the provider, and this refund would send it again (4393).',outside USING ERRCODE='RB409';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rbprf_not_repeated_guard BEFORE INSERT OR UPDATE OF state,not_repeated_by,given_up_minor,paid_outside_minor,given_up_by_hand_minor ON public.rent_buddy_payment_refunds
 FOR EACH ROW EXECUTE FUNCTION public.rab_refund_not_repeated_guard();

-- What one charge has left for its Buddy after every accepted loss, and how much of that is held: by an unsettled dispute,
-- as heldMinor() in lossShare.ts says for one charge at a time, and for refunds that are owed and have not been made.
-- `beyond` is what an unsettled dispute takes besides. The provider takes the whole disputed amount from the Buddy's balance
-- when it opens, with Portava's fee in it, so that much of their other earnings cannot be paid out until it is closed.
CREATE FUNCTION public.rab_charge_position(p public.rent_buddy_booking_payments) RETURNS TABLE(net_minor bigint,held_minor bigint,beyond_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH d AS (
  SELECT coalesce(v#>>'{accepted,state}','') AS state,coalesce((v#>>'{accepted,amountMinor}')::bigint,0) AS accepted,
    coalesce((v#>>'{reconcile,amountMinor}')::bigint,0) AS contradicting,v->'reconcile'<>'null'::jsonb AS contradicted,
    coalesce(v#>>'{accepted,currency}',p.currency)<>p.currency OR coalesce(v#>>'{reconcile,currency}',p.currency)<>p.currency
      OR coalesce(v#>>'{reconcile,reason}','') IN ('state_moved','unreadable') AS unknown
   FROM jsonb_each(p.disputes) x(k,v)
 ), t AS (
  SELECT coalesce(sum(accepted) FILTER(WHERE state='lost'),0) AS lost,
    coalesce(sum(greatest(0,greatest(CASE WHEN contradicted OR state IN ('needs_response','under_review') THEN accepted ELSE 0 END,contradicting)
      -CASE WHEN state='lost' THEN accepted ELSE 0 END)),0) AS held,
    coalesce(bool_or(unknown),false)
      -- Disputed or lost, and no report says which dispute or how much.
      OR (p.state='disputed' AND NOT coalesce(bool_or(contradicted OR state IN ('needs_response','under_review')),false))
      OR (p.state='reversed' AND NOT coalesce(bool_or(contradicted OR state='lost'),false)) AS unknown FROM d
 ), n AS (
  SELECT t.*,p.amount_captured_minor-p.platform_fee_collected_minor-p.amount_refunded_minor+p.platform_fee_refunded_minor
    -CASE WHEN p.settlement#>>'{providerFee,paidBy}'='recipient' AND p.settlement#>>'{providerFee,amount,currency}'=p.currency
      THEN (p.settlement#>>'{providerFee,amount,amountMinor}')::bigint ELSE 0 END
    +p.loss_adjustment_minor-t.lost AS net FROM t
 )
 SELECT net::bigint,CASE WHEN unknown THEN greatest(net,0) ELSE least(held+public.rab_refund_owed(p),greatest(net,0)) END::bigint,
   CASE WHEN unknown THEN 0 ELSE greatest(0,held-greatest(net,0)) END::bigint FROM n
$$;

-- lossShare() of lossShare.ts: what Portava bears of this charge's losses that no returned fee covers, and the fee that has
-- to be back in all. It finds a payment whose stored share is not the rule's, and checks what Finance settles. `approved` is
-- the fee that goes back with the refund a review decided (`reviewed`); anything refunded beyond it takes its ordinary part,
-- and more where the Buddy would lose more than the charge earned them.
CREATE FUNCTION public.rab_loss_share(p public.rent_buddy_booking_payments) RETURNS TABLE(adjustment_minor bigint,fee_target_minor bigint,earned_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH f AS (
  SELECT p.amount_captured_minor::numeric AS c,p.amount_refunded_minor::numeric AS r,p.platform_fee_collected_minor::numeric AS fee,p.platform_fee_refunded_minor::numeric AS back,
    CASE WHEN p.settlement#>>'{providerFee,paidBy}'='recipient' AND p.settlement#>>'{providerFee,amount,currency}'=p.currency
      THEN (p.settlement#>>'{providerFee,amount,amountMinor}')::numeric ELSE 0 END AS provider,
    (SELECT coalesce(sum((v#>>'{accepted,amountMinor}')::numeric),0) FROM jsonb_each(p.disputes) x(k,v) WHERE v#>>'{accepted,state}'='lost') AS lost,
    (SELECT (t.tax_credit_minor+t.commission_credit_minor)::numeric FROM public.rab_segment_correction_terms t WHERE t.payment_id=p.id) AS approved,
    (SELECT (p.service_minor-d.due_minor+t.tax_credit_minor)::numeric FROM public.rab_segment_correction_terms t JOIN public.rab_segment_decisions d ON d.booking_id=t.booking_id WHERE t.payment_id=p.id) AS reviewed
 ), g AS (
  SELECT f.*,CASE WHEN r<=0 THEN 0 WHEN r>=c THEN fee WHEN approved IS NOT NULL
    THEN least(fee,greatest(approved+div(fee*greatest(0,r-coalesce(reviewed,r)),c),CASE WHEN r>reviewed THEN r-c+fee ELSE 0 END)) ELSE div(fee*r,c) END AS refund_fee,greatest(0,c-r) AS remaining FROM f
 ), h AS (
  -- The fee that has to come back counts a refund's own fee as back already: while that is missing the Buddy has earned
  -- less, and Portava's share of the loss is not to be returned for it a second time.
  SELECT g.*,CASE WHEN lost=0 THEN 0 WHEN remaining=0 THEN lost
    ELSE lost-div(greatest(0,c-fee-r+least(back,refund_fee)-provider)*least(lost,remaining),remaining) END AS platform,
   CASE WHEN lost=0 THEN 0 WHEN remaining=0 THEN lost
    ELSE lost-div(greatest(0,c-fee-r+refund_fee-provider)*least(lost,remaining),remaining) END AS owed FROM g
 )
 SELECT CASE WHEN lost=0 THEN 0 ELSE greatest(0,platform-greatest(0,back-refund_fee)) END::bigint,least(fee,refund_fee+owed)::bigint,greatest(0,c-fee-r+least(back,refund_fee)-provider)::bigint FROM h
$$;

-- What the Buddy bears of these of the charge's accepted losses, or of all of them.
CREATE FUNCTION public.rab_loss_borne(p public.rent_buddy_booking_payments,p_only text[] DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN r.left_minor<=0 THEN 0 ELSE div(x.earned_minor::numeric*least(r.lost,r.left_minor),r.left_minor) END::bigint FROM public.rab_loss_share(p) x CROSS JOIN (
  SELECT p.amount_captured_minor-p.amount_refunded_minor AS left_minor,coalesce(sum((v#>>'{accepted,amountMinor}')::numeric),0) AS lost
   FROM jsonb_each(p.disputes) e(k,v) WHERE v#>>'{accepted,state}'='lost' AND (p_only IS NULL OR k=ANY(p_only))) r
$$;

-- What the journal booked for one charge, step by step: what its Buddy had from it after each, and for a step that moved a
-- refund what was refunded and what of the fee was back by then, as its key says (planPaymentPostings in ledgerPostings.ts).
-- What was booked together is one step: a loss and Portava's share of it, for one.
CREATE FUNCTION public.rab_charge_steps(p_payment uuid) RETURNS TABLE(n bigint,at timestamptz,level_minor bigint,refunded_minor bigint,fee_back_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH RECURSIVE t AS (
  SELECT x.id,x.created_at,string_to_array(x.idempotency_key,':') AS key FROM public.payment_transactions x
   WHERE x.scope='rab_payments' AND x.reverses_transaction_id IS NULL AND starts_with(x.idempotency_key,'rabpay:'||p_payment||':')
  UNION ALL SELECT r.id,r.created_at,NULL FROM t JOIN public.payment_transactions r ON r.reverses_transaction_id=t.id
 )
 SELECT row_number() OVER (ORDER BY t.created_at),t.created_at,(sum(sum(e.minor)) OVER (ORDER BY t.created_at))::bigint,max(t.key[4]::bigint) FILTER(WHERE t.key[3]='refunded'),max(t.key[6]::bigint) FILTER(WHERE t.key[3]='refunded')
  FROM t CROSS JOIN LATERAL (SELECT coalesce(sum(l.amount_minor),0) AS minor FROM public.payment_ledger_entries l JOIN public.payment_accounts a ON a.id=l.account_id
   WHERE l.transaction_id=t.id AND a.account_type='user_payable') e GROUP BY t.created_at
$$;
-- The least that was refunded on a charge since a time at which it was `p_refunded`, with the fee that was back last while it
-- was so little. What is refunded beyond it went back later. Which of two refunds made by hand failed no total can say: one
-- of them stands, and it counts as the first.
CREATE FUNCTION public.rab_refunded_low(p public.rent_buddy_booking_payments,p_since timestamptz,p_refunded bigint,p_fee bigint) RETURNS TABLE(refunded_minor bigint,fee_back_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT x.refunded,x.fee FROM (SELECT 0::bigint,p_refunded,p_fee UNION ALL SELECT s.n,s.refunded_minor,s.fee_back_minor FROM public.rab_charge_steps(p.id) s WHERE s.at>p_since AND s.refunded_minor IS NOT NULL
   UNION ALL SELECT 9223372036854775807,p.amount_refunded_minor,p.platform_fee_refunded_minor) x(n,refunded,fee) ORDER BY x.refunded,x.n DESC LIMIT 1
$$;
-- What a charge would have for its Buddy if only these losses had been accepted and no more than that had been refunded.
CREATE FUNCTION public.rab_charge_with(p public.rent_buddy_booking_payments,p_losses text[],p_refunded bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT c.net_minor-(x.earned_minor-public.rab_loss_borne(p))+(y.earned_minor-public.rab_loss_borne(q,p_losses)) FROM public.rab_charge_position(p) c CROSS JOIN LATERAL public.rab_loss_share(p) x
  CROSS JOIN LATERAL jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',least(p.amount_refunded_minor,p_refunded))) q CROSS JOIN LATERAL public.rab_loss_share(q) y
$$;
-- What a payout paid for one of its charges: as it noted when it left (4394), or else the most it can have been.
CREATE FUNCTION public.rab_paid_for(p public.rent_buddy_booking_payments,p_payout uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT (to_jsonb(o)#>>ARRAY['refunds_counted',p.id::text,'paidMinor'])::bigint FROM public.rent_buddy_monthly_payouts o WHERE o.id=p_payout),x.earned_minor)
  FROM public.rab_loss_share(jsonb_populate_record(p,'{"amount_refunded_minor":0,"platform_fee_refunded_minor":0}')) x
$$;

-- ── 3. What a Buddy is owed beyond the charges being paid out, or owes ───────
-- The payouts of one Buddy that left or may have left. A held one that carries the mark may have left too.
CREATE FUNCTION public.rab_sent_payouts(p_party uuid,p_currency text,p_exclude uuid) RETURNS TABLE(id uuid,amount_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT o.id,o.amount_minor FROM public.rent_buddy_monthly_payouts o
  WHERE o.recipient_party_id=p_party AND o.currency=p_currency AND o.id IS DISTINCT FROM p_exclude
    AND (o.state IN ('requested','pending','in_transit','paid') OR (o.state IN ('planned','held') AND o.failure_code='no_answer_recorded'))
$$;
-- Those of them that paid more than their own charges: what came back to a charge after its payout had left, for one.
CREATE FUNCTION public.rab_credit_payouts(p_party uuid,p_currency text) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT ARRAY(SELECT o.id FROM public.rab_sent_payouts(p_party,p_currency,NULL) s JOIN public.rent_buddy_monthly_payouts o ON o.id=s.id WHERE o.adjustment_minor>0 ORDER BY 1)
$$;
-- Did `p_payout` pay this charge although another payout, the one it is in now, did as well? Both have left or may have.
CREATE FUNCTION public.rab_paid_twice(p public.rent_buddy_booking_payments,p_payout uuid,p_exclude uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT p_payout<>p.payout_id AND 2=(SELECT count(*) FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,p_exclude) s WHERE s.id IN (p_payout,p.payout_id))
  AND EXISTS(SELECT FROM public.rent_buddy_monthly_payouts o WHERE o.id=p_payout AND p.id=ANY(o.booking_payment_ids))
$$;
-- What Finance wrote off per charge, and how much of it still covers something. It forgives what that charge took and no
-- other, and only the losses and refunds that Finance had before it. A decision states what had been paid out for the charge
-- and not come back (`had`: all that was written off until then, and what the charge had). What the charge has more since, with
-- every later loss and refund left out, comes off that first, and only the rest of it is the Buddy's. With several decisions the one that covers most
-- counts, because each knows losses that those before it did not. Taking some back says again what stands, so only the last
-- take-back and what came after it count (`restated`). It covers nothing once the payout the charge left in came back, and
-- one for a charge that two payouts had paid (`paid_again_in`) covers that only while the charge is in the same other payout.
-- Some of it may have been paid beside another payout's charges (`credit_payouts`). When such a payout comes back, so does what
-- was written off beyond what the charge's own payout paid for it.
CREATE FUNCTION public.rab_write_offs(p_party uuid,p_currency text,p_exclude uuid) RETURNS TABLE(payment_id uuid,payout_id uuid,paid_again_in uuid,written_off bigint,standing bigint,net_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH sent AS (SELECT s.id FROM public.rab_sent_payouts(p_party,p_currency,p_exclude) s), d AS (
  SELECT f.payment_id,f.payout_id,f.paid_again_in,f.losses,f.refunded_minor,f.recorded_at,f.credit_payouts,sum(f.amount_minor) OVER w AS total,f.charge_net_minor+sum(f.amount_minor) OVER (w ORDER BY f.recorded_at,f.id) AS had,
    count(*) FILTER(WHERE f.kind='write_off_taken_back') OVER (w ORDER BY f.recorded_at DESC,f.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS restated
   FROM public.rab_finance_decisions f WHERE f.party_id=p_party AND f.currency=p_currency WINDOW w AS (PARTITION BY f.payment_id,f.payout_id,f.paid_again_in)
 ), w AS (
  SELECT d.payment_id,d.payout_id,d.paid_again_in,c.net_minor,max(d.total) AS total,
    max(d.had-least(gone.minor,greatest(0,d.had-public.rab_paid_for(p,d.payout_id)))-public.rab_charge_with(p,d.losses,l.refunded_minor)) AS covers
   FROM d JOIN public.rent_buddy_booking_payments p ON p.id=d.payment_id CROSS JOIN LATERAL public.rab_charge_position(p) c CROSS JOIN LATERAL public.rab_refunded_low(p,d.recorded_at,d.refunded_minor,0) l
   CROSS JOIN LATERAL (SELECT coalesce(sum(o.adjustment_minor),0) AS minor FROM public.rent_buddy_monthly_payouts o WHERE o.id=ANY(d.credit_payouts) AND o.id NOT IN (SELECT sent.id FROM sent)) gone
   WHERE d.restated=0 GROUP BY 1,2,3,4
 )
 SELECT w.payment_id,w.payout_id,w.paid_again_in,w.total::bigint,greatest(0,CASE
   WHEN w.paid_again_in IS NOT NULL THEN CASE WHEN p.payout_id=w.paid_again_in AND public.rab_paid_twice(p,w.payout_id,p_exclude) THEN w.total ELSE 0 END
   WHEN w.payout_id IS NULL THEN CASE WHEN p.payout_id IS NULL THEN least(w.total,w.covers,-w.net_minor) ELSE 0 END
   WHEN w.payout_id IN (SELECT sent.id FROM sent) AND (p.payout_id=w.payout_id OR public.rab_paid_twice(p,w.payout_id,p_exclude)) THEN least(w.total,w.covers)
   ELSE 0 END)::bigint,w.net_minor
  FROM w JOIN public.rent_buddy_booking_payments p ON p.id=w.payment_id
$$;
-- 4386's function with the four changes above. `standing` is what of `written_off` still covers something. `unclear` is held
-- for failed refunds of charges that were paid out (rab_refund_position): the balance has money that nobody else explains,
-- and it may be what such a refund gave back. The figures cannot tell a failed refund that the provider still counts as made
-- from one whose money did come back. So up to that much of what other charges released to this Buddy waits too, until
-- somebody has looked the refund up and given it up.
CREATE FUNCTION public.rab_payout_position(p_party uuid,p_currency text,p_exclude uuid) RETURNS TABLE(before_write_offs bigint,written_off bigint,standing bigint,unclear bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH sent AS (SELECT s.id,s.amount_minor FROM public.rab_sent_payouts(p_party,p_currency,p_exclude) s),
  w AS (SELECT coalesce(sum(x.written_off),0)::bigint AS total,coalesce(sum(x.standing),0)::bigint AS standing FROM public.rab_write_offs(p_party,p_currency,p_exclude) x),
  charge AS (SELECT c.*,u.unclear_minor,p.payout_id IN (SELECT id FROM sent) AS paid_out FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c
    CROSS JOIN LATERAL public.rab_refund_position(p) u WHERE p.recipient_party_id=p_party AND p.currency=p_currency),
  t AS (SELECT coalesce(sum(CASE WHEN paid_out THEN net_minor-held_minor ELSE least(net_minor,0) END-beyond_minor),0)-coalesce((SELECT sum(amount_minor) FROM sent),0) AS minor,
    coalesce(sum(unclear_minor) FILTER(WHERE paid_out),0) AS unclear FROM charge)
 SELECT (t.minor-least(t.unclear,greatest(t.minor,0)))::bigint,w.total,w.standing,least(t.unclear,greatest(t.minor,0))::bigint FROM w CROSS JOIN t
$$;
-- A write-off covers a debt and never becomes money to pay out: it stands only for what its own charge still takes.
CREATE OR REPLACE FUNCTION public.rab_payout_balance(p_party uuid,p_currency text,p_exclude uuid DEFAULT NULL)
RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT before_write_offs+standing FROM public.rab_payout_position(p_party,p_currency,p_exclude)
$$;
CREATE OR REPLACE FUNCTION public.rab_payout_credits() RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH destinations AS MATERIALIZED (
   SELECT DISTINCT ON (recipient_party_id,currency) recipient_party_id,currency,recipient_ref,provider
     FROM public.rent_buddy_monthly_payouts
    WHERE state IN ('requested','pending','in_transit','paid') OR (state IN ('planned','held') AND failure_code='no_answer_recorded')
    ORDER BY recipient_party_id,currency,created_at DESC,id
 )
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM destinations d
 WHERE public.rab_payout_balance(d.recipient_party_id,d.currency,NULL)>0
$$;

-- What the journal still owes one Buddy once every payout that has left is booked. A payout booked as paid and then
-- reversed by hand counts as not booked. So does one that was paid again after its return, until that is booked as well.
CREATE FUNCTION public.rab_journal_payable(p_party uuid,p_currency text,p_exclude uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT (coalesce((SELECT b.balance_minor FROM public.payment_accounts a JOIN public.payment_account_balances b ON b.account_id=a.id
    WHERE a.owner_kind='user' AND a.owner_id=p_party AND a.account_type='user_payable' AND a.currency=p_currency AND NOT a.livemode),0)
   -coalesce((SELECT sum(o.amount_minor) FROM public.rab_sent_payouts(p_party,p_currency,p_exclude) o
    WHERE NOT EXISTS(SELECT FROM public.payment_transactions t WHERE t.scope='rab_payments' AND t.cause_kind='adjustment' AND t.cause_id='rab_payout:'||o.id
        AND NOT EXISTS(SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id)
      HAVING count(*) FILTER(WHERE split_part(t.idempotency_key,':',3)='paid')>count(*) FILTER(WHERE split_part(t.idempotency_key,':',3)='returned'))),0))::bigint
$$;
-- May `p_minor` of what is owed on this charge go back although its payout has left? Only while the money a failed refund
-- gave back is still held here, as owed or as unclear, and the Buddy's account in the journal has it, beside every other refund that is on its way
-- and not booked yet. `p_key` is the request, which may be on record already. With `p_fee` Portava's part of the fee comes
-- back with it, and the Buddy pays that much less.
CREATE FUNCTION public.rab_refund_covered(p_payment uuid,p_key text,p_minor bigint,p_fee boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT coalesce((SELECT p_minor>0 AND p_minor<=h.owed_minor+least(h.unclear_minor,(SELECT x.unclear FROM public.rab_payout_position(p.recipient_party_id,p.currency,NULL) x))
   AND p_minor-CASE WHEN p_fee THEN div(p.platform_fee_collected_minor::numeric*p_minor,p.amount_captured_minor) ELSE 0 END
     +coalesce((SELECT sum(greatest(0,least(public.rab_refund_owed(q)-CASE WHEN q.id=p.id THEN p_minor ELSE 0 END,
        (SELECT coalesce(sum(coalesce(a.amount_minor,q.amount_captured_minor)),0) FROM public.rab_refund_attempts(q.id) a WHERE a.state IN ('requested','pending','succeeded')
          AND regexp_replace(a.idempotency_key,':again:[0-9]{1,6}$','')<>regexp_replace(p_key,':again:[0-9]{1,6}$','')))))
       FROM public.rent_buddy_booking_payments q WHERE q.recipient_party_id=p.recipient_party_id AND q.currency=p.currency),0)
     <=public.rab_journal_payable(p.recipient_party_id,p.currency,NULL)
  FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_refund_position(p) h WHERE p.id=p_payment AND p.amount_captured_minor>0),false)
$$;

-- 4392's, and it waits for a person where one has to decide: while a refund that failed is neither asked for again nor given
-- up, or is owed again after it was, once all that is left on the charge is what the traveller was paid outside the provider,
-- and once a refund of everything was given up. The sweep asks for none of it: refundCharge() in refunds.ts refuses it.
CREATE OR REPLACE FUNCTION public.rab_rescue_finance_state(b public.rent_buddy_bookings)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
  WITH pay AS (
    SELECT p.*,f.asked,f.made,p.state<>'refunded' AND (f.undecided OR f.all_given_up OR f.outside>0 AND p.amount_captured_minor-p.amount_refunded_minor<=f.outside) AS waits
      FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL (
        SELECT coalesce(bool_or(r.state IN ('requested','pending')),false) AS asked,coalesce(bool_or(r.state='succeeded'),false) AS made,
          coalesce(bool_or(r.state IN ('failed','canceled') AND (r.not_repeated_by IS NULL OR least(r.given_up_by_hand_minor,o.again_minor)>0)),false) AS undecided,
          coalesce(bool_or(r.not_repeated_by IS NOT NULL AND r.idempotency_key~':full(:again:[0-9]{1,6})?$'),false) AS all_given_up,coalesce(sum(r.paid_outside_minor),0) AS outside
        FROM public.rab_refund_position(p) o LEFT JOIN LATERAL public.rab_refund_attempts(p.id) r ON true) f
      WHERE p.booking_id=b.id)
  SELECT CASE
    WHEN EXISTS(SELECT FROM pay WHERE state IN ('disputed','reversed')) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM pay WHERE state<>'refunded' AND (asked OR made AND NOT waits)) THEN 'requested'
    WHEN EXISTS(SELECT FROM pay WHERE provider_cancel_owed OR NOT waits AND (state NOT IN ('canceled','failed','refunded') OR state='failed' AND amount_captured_minor=0
        AND intent_ref IS NOT NULL AND intent_state IS DISTINCT FROM 'canceled')) THEN 'reconcile'
    WHEN EXISTS(SELECT FROM pay WHERE waits) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM pay WHERE state='refunded') THEN 'refunded'
    WHEN b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(SELECT FROM public.rab_cash_reports WHERE booking_id=b.id) THEN 'cash_review'
    ELSE 'released' END
$$;

-- ── 4. A payment and what it owes the journal, written together ──────────────
-- `p_held` is the row as the caller read it. {"conflict":…} when it has changed since; nothing is written then. Any
-- refusal of the journal is raised, and takes the row back with it. `p_reverse` names a booking to take back first.
CREATE FUNCTION public.rab_write_payment(p_payment uuid,p_held jsonb,p_row jsonb,p_reverse text,p_postings jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rent_buddy_booking_payments; n public.rent_buddy_booking_payments; undo jsonb; posting jsonb; postings jsonb:=coalesce(p_postings,'[]'); posted jsonb:='[]';
BEGIN
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"conflict":"no_such_payment"}'; END IF;
 IF p.updated_at IS DISTINCT FROM (p_held->>'updated_at')::timestamptz OR p.state::text IS DISTINCT FROM p_held->>'state'
   OR p.intent_state::text IS DISTINCT FROM p_held->>'intent_state' OR p.amount_captured_minor IS DISTINCT FROM (p_held->>'amount_captured_minor')::bigint
   OR p.amount_refunded_minor IS DISTINCT FROM (p_held->>'amount_refunded_minor')::bigint THEN RETURN '{"conflict":"payment_changed"}'; END IF;
 IF NOT coalesce(jsonb_typeof(p_row)='object' AND jsonb_typeof(postings)='array' AND (p_row->>'updated_at')::timestamptz>p.updated_at,false)
   OR EXISTS(SELECT FROM jsonb_object_keys(p_row) k WHERE k NOT IN ('state','intent_state','amount_captured_minor','amount_refunded_minor','platform_fee_collected_minor',
     'platform_fee_refunded_minor','loss_adjustment_minor','settlement','last_snapshot','failure_reason','provider_cancel_owed','disputes','updated_at'))
   OR EXISTS(SELECT FROM jsonb_array_elements(postings) y WHERE NOT coalesce(starts_with(y->>'idempotency_key','rabpay:'||p_payment||':'),false))
   THEN RAISE EXCEPTION 'payment_invalid_request: not_a_payment_write (4393)' USING ERRCODE='PL422'; END IF;
 n:=jsonb_populate_record(p,p_row);
 -- The row first: 4344 books a chargeback only for a loss the row already accepts.
 IF p_row ? 'state' THEN
  UPDATE public.rent_buddy_booking_payments SET state=n.state,disputes=n.disputes,intent_state=n.intent_state,amount_captured_minor=n.amount_captured_minor,
    amount_refunded_minor=n.amount_refunded_minor,platform_fee_collected_minor=n.platform_fee_collected_minor,platform_fee_refunded_minor=n.platform_fee_refunded_minor,
    loss_adjustment_minor=n.loss_adjustment_minor,settlement=n.settlement,last_snapshot=n.last_snapshot,failure_reason=n.failure_reason,
    provider_cancel_owed=n.provider_cancel_owed,updated_at=n.updated_at WHERE id=p.id;
 ELSE
  UPDATE public.rent_buddy_booking_payments SET disputes=n.disputes,intent_state=n.intent_state,amount_captured_minor=n.amount_captured_minor,
    amount_refunded_minor=n.amount_refunded_minor,platform_fee_collected_minor=n.platform_fee_collected_minor,platform_fee_refunded_minor=n.platform_fee_refunded_minor,
    loss_adjustment_minor=n.loss_adjustment_minor,settlement=n.settlement,last_snapshot=n.last_snapshot,failure_reason=n.failure_reason,
    provider_cancel_owed=n.provider_cancel_owed,updated_at=n.updated_at WHERE id=p.id;
 END IF;

 IF p_reverse IS NOT NULL THEN
  SELECT jsonb_build_object('scope',t.scope,'idempotency_key',t.idempotency_key||':reversed','kind','reversal','reverses_transaction_id',t.id,'currency',t.currency,'livemode',false,
    'original_currency',t.original_currency,'original_amount_minor',t.original_amount_minor::text,'cause_kind',t.cause_kind,'cause_id',t.cause_id,'subject_kind',t.subject_kind,
    'subject_id',t.subject_id,'attribution_version',t.attribution_version,'occurred_at',p_row->>'updated_at',
    'beneficiary_account_id',(SELECT e.account_id FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id AND e.amount_minor<0 ORDER BY e.amount_minor LIMIT 1),
    'entries',(SELECT jsonb_agg(jsonb_build_object('account_id',e.account_id,'amount_minor',(-e.amount_minor)::text,'entry_reason',e.entry_reason)) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id))
   INTO undo FROM public.payment_transactions t WHERE t.scope='rab_payments' AND t.idempotency_key=p_reverse
    AND NOT EXISTS(SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id);
  IF FOUND THEN postings:=jsonb_build_array(undo)||postings; END IF;
 END IF;
 -- Two payments may book on the same accounts in different orders. Taking every account first, with the lock and in the
 -- order the journal takes them for one posting (3822), keeps them and every other posting from blocking each other.
 -- Portava's revenue and the Buddy's own account are always among them: a settlement may take a write-off back after this (rab_take_back).
 PERFORM 1 FROM public.payment_accounts a WHERE a.id IN (
   SELECT (e->>'account_id')::uuid FROM jsonb_array_elements(postings) y CROSS JOIN LATERAL jsonb_array_elements(y->'entries') e)
   OR (a.currency=p.currency AND NOT a.livemode AND (a.owner_kind='platform' AND a.account_type='platform_revenue' OR a.owner_kind='user' AND a.owner_id=p.recipient_party_id AND a.account_type='user_payable'))
   ORDER BY a.id FOR NO KEY UPDATE;
 FOR posting IN SELECT y FROM jsonb_array_elements(postings) WITH ORDINALITY q(y,i) ORDER BY i LOOP
  posted:=posted||jsonb_build_array(public.payment_post_transaction(posting));
 END LOOP;
 RETURN jsonb_build_object('postings',posted);
END $$;

CREATE FUNCTION public.rab_commit_payment(p_payment uuid,p_held jsonb,p_row jsonb,p_postings jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT public.rab_write_payment(p_payment,p_held,p_row,NULL,p_postings) $$;

-- ── 5. Does the journal say what the payments say ────────────────────────────
-- Per payment: what the Buddy has from it and what the processor holds for it, by its own figures and by the journal.
-- A booking somebody reversed by hand counts with its reversal.
CREATE FUNCTION public.rab_payment_books(p_payment uuid DEFAULT NULL)
RETURNS TABLE(payment_id uuid,payable_minor bigint,payable_booked bigint,clearing_minor bigint,clearing_booked bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH RECURSIVE t AS (
  SELECT x.id,substr(x.idempotency_key,8,36) AS payment FROM public.payment_transactions x WHERE x.scope='rab_payments' AND x.reverses_transaction_id IS NULL
    AND starts_with(x.idempotency_key,'rabpay:'||coalesce(p_payment::text,''))
  UNION ALL SELECT r.id,t.payment FROM t JOIN public.payment_transactions r ON r.reverses_transaction_id=t.id
 ), booked AS (
  SELECT t.payment,coalesce(sum(e.amount_minor) FILTER(WHERE a.account_type='user_payable'),0)::bigint AS payable,
    coalesce(-sum(e.amount_minor) FILTER(WHERE a.account_type='processor_clearing'),0)::bigint AS clearing
   FROM t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id GROUP BY 1
 )
 SELECT p.id,c.net_minor,coalesce(b.payable,0),
   (c.net_minor-p.loss_adjustment_minor+p.platform_fee_collected_minor-p.platform_fee_refunded_minor)::bigint,coalesce(b.clearing,0)
  FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c LEFT JOIN booked b ON b.payment=p.id::text
  WHERE p_payment IS NULL OR p.id=p_payment
$$;

-- The charges that left less than was paid out for them, and how much of that is still owed and not written off. A payout
-- settles all that is between Portava and the Buddy, and says for each charge how much of it was that charge's (`settled`,
-- 4394). So what one charge took is all that was settled for it, less what it has now. One that two payouts paid is listed for the
-- other payout too. Later earnings pay the oldest debt first, so what is owed now is from the charges that fell last.
-- What an open dispute only holds is not owed yet.
CREATE FUNCTION public.rab_charge_shortfalls(p_party uuid,p_currency text) RETURNS TABLE(payment_id uuid,payout_id uuid,net_minor bigint,short_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH sent AS (SELECT s.id,s.amount_minor,o.updated_at,o.booking_payment_ids,to_jsonb(o)->'settled' AS settled FROM public.rab_sent_payouts(p_party,p_currency,NULL) s JOIN public.rent_buddy_monthly_payouts o ON o.id=s.id),
 off AS (SELECT w.payment_id,w.payout_id,sum(w.standing) AS standing FROM public.rab_write_offs(p_party,p_currency,NULL) w GROUP BY 1,2),
 charge AS (SELECT p AS of,p.id,s.id AS payout,c.net_minor AS net,CASE WHEN s.id IS NULL THEN least(c.net_minor,0) ELSE c.net_minor END AS worth
   FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c LEFT JOIN sent s ON s.id=p.payout_id WHERE p.recipient_party_id=p_party AND p.currency=p_currency),
 owed AS (SELECT greatest(0,coalesce((SELECT sum(amount_minor) FROM sent),0)-coalesce((SELECT sum(worth) FROM charge),0)-coalesce((SELECT sum(standing) FROM off),0)) AS minor),
 -- One that left without a note paid for its own charges, at most what they had earned.
 paid AS (SELECT c.id,s.id AS payout,s.updated_at AS at,s.id<>c.payout AND c.id=ANY(s.booking_payment_ids) AS beside,
   CASE WHEN jsonb_typeof(s.settled)='object' THEN coalesce((s.settled->>c.id::text)::bigint,0) WHEN s.id=c.payout OR c.payout IS NOT NULL AND c.id=ANY(s.booking_payment_ids) THEN public.rab_paid_for(c.of,s.id) ELSE 0 END AS minor FROM charge c CROSS JOIN sent s),
 took AS (SELECT c.id,c.net,coalesce((SELECT sum(x.minor) FROM paid x WHERE x.id=c.id),0)-c.worth-coalesce((SELECT sum(w.standing) FROM off w WHERE w.payment_id=c.id),0) AS minor FROM charge c),
 part AS (
  SELECT x.id,x.payout,x.at,greatest(0,x.minor-coalesce((SELECT w.standing FROM off w WHERE w.payment_id=x.id AND w.payout_id=x.payout),0)) AS most,1 AS n FROM paid x WHERE x.beside
  UNION ALL SELECT c.id,c.payout,(SELECT max(f.at) FROM (SELECT s.at,s.level_minor<lag(s.level_minor,1,0::bigint) OVER (ORDER BY s.n) AS fell FROM public.rab_charge_steps(c.id) s) f WHERE f.fell),9223372036854775807,2 FROM charge c
 ), listed AS (
  SELECT y.id,y.payout,t.net,y.at,y.n,least(y.most,greatest(0,t.minor-(sum(y.most) OVER (PARTITION BY y.id ORDER BY y.n,y.payout)-y.most))) AS minor FROM part y JOIN took t ON t.id=y.id
 ), due AS (
  SELECT l.id,l.payout,l.net,least(l.minor,greatest(0,o.minor-(sum(l.minor) OVER (ORDER BY l.at DESC NULLS LAST,l.id,l.n,l.payout)-l.minor))) AS minor FROM listed l CROSS JOIN owed o WHERE l.minor>0
 )
 SELECT d.id,d.payout,d.net,d.minor::bigint FROM due d WHERE d.minor>0
$$;

-- What is left to do or does not agree, for the owner's report. `record` is a payment, or a party for the last one.
--   loss_share_not_booked         a loss whose share is not the rule's: one accepted before this file
--   loss_fee_not_returned         Portava's share is booked, and its fee is not back at the provider yet
--   loss_cover_not_funded         Portava's share is more than its whole fee. Nothing sends that part: Finance funds it.
--                                 Neither counts a loss that another report contradicts: what went out for it could not be fetched back.
--   refund_fee_not_returned       money went back and Portava's part of the fee did not, beyond the provider's rounding
--   journal_differs_from_payment  the journal does not add up to what the payment says
--   write_off_exceeds_debt        more was written off than its charge still takes: that debt went away since. Take it back.
--   paid_twice                    two payouts paid this charge, and the Buddy still owes this much of it
CREATE FUNCTION public.rab_loss_findings() RETURNS TABLE(record uuid,finding text,currency text,minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH lost AS MATERIALIZED (
  SELECT p.id,p.currency,p.loss_adjustment_minor AS stored,x.adjustment_minor AS due,p.platform_fee_collected_minor-p.platform_fee_refunded_minor AS fee,
    n.disputed,CASE WHEN n.disputed THEN greatest(0,n.target-p.platform_fee_refunded_minor) ELSE p.loss_adjustment_minor END AS certain
   FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_loss_share(p) x CROSS JOIN LATERAL (
    SELECT coalesce(bool_or(v->'reconcile'<>'null'::jsonb),false) AS disputed,CASE WHEN coalesce(bool_or(v->'reconcile'='null'::jsonb AND v#>>'{accepted,state}'='lost'),false) THEN
      (SELECT y.fee_target_minor FROM public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('disputes',coalesce(jsonb_object_agg(k,v) FILTER(WHERE v->'reconcile'='null'::jsonb),'{}'::jsonb)))) y) ELSE 0 END AS target
     FROM jsonb_each(p.disputes) e(k,v)) n WHERE p.state='reversed'
 )
 SELECT id,'loss_share_not_booked',currency,due-stored FROM lost WHERE due<>stored
 UNION ALL SELECT id,'loss_fee_not_returned',currency,least(stored,fee,certain) FROM lost WHERE least(stored,fee,certain)>0
 UNION ALL SELECT id,'loss_cover_not_funded',currency,stored-fee FROM lost WHERE stored>fee AND NOT disputed
 UNION ALL SELECT p.id,'refund_fee_not_returned',p.currency,x.fee_target_minor-p.platform_fee_refunded_minor
   FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_loss_share(p) x WHERE p.state IN ('refunded','partially_refunded')
    AND x.fee_target_minor-p.platform_fee_refunded_minor>CASE WHEN p.amount_refunded_minor>=p.amount_captured_minor THEN 0
     ELSE (SELECT greatest(1,count(*)) FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id AND r.state='succeeded') END
 UNION ALL SELECT b.payment_id,'journal_differs_from_payment',p.currency,CASE WHEN b.payable_minor<>b.payable_booked THEN b.payable_minor-b.payable_booked ELSE b.clearing_minor-b.clearing_booked END
   FROM public.rab_payment_books() b JOIN public.rent_buddy_booking_payments p ON p.id=b.payment_id WHERE (b.payable_minor,b.clearing_minor) IS DISTINCT FROM (b.payable_booked,b.clearing_booked)
 UNION ALL SELECT w.party_id,'write_off_exceeds_debt',w.currency,x.written_off-x.standing
   FROM (SELECT DISTINCT party_id,currency FROM public.rab_finance_decisions WHERE party_id IS NOT NULL) w
   CROSS JOIN LATERAL public.rab_payout_position(w.party_id,w.currency,NULL) x WHERE x.written_off>x.standing
 UNION ALL SELECT s.payment_id,'paid_twice',o.currency,s.short_minor
   FROM (SELECT DISTINCT o.id,o.recipient_party_id,o.currency FROM public.rent_buddy_monthly_payouts o JOIN public.rent_buddy_booking_payments p ON p.id=ANY(o.booking_payment_ids) AND p.payout_id<>o.id) o
   CROSS JOIN LATERAL public.rab_charge_shortfalls(o.recipient_party_id,o.currency) s JOIN public.rent_buddy_booking_payments p ON p.id=s.payment_id AND p.payout_id<>o.id
   WHERE s.payout_id=o.id AND s.short_minor>0
$$;

-- The bookings, besides a chargeback (3822) and a payout that was confirmed (4386), that may leave a Buddy's account below
-- zero. A Buddy who owes something from one charge would otherwise stop the books of every other charge.
--   a refund       no more than its own charge had credited, also when a payout with that charge has left: a refund that
--                  somebody made by hand after it comes off the Buddy's next payouts, like a lost dispute (owner,
--                  2026-12-18). Where Portava's part of the fee was kept, that much more: the money is gone at the
--                  provider, and the report names the fee until it is returned (rab_loss_findings, refund_fee_not_returned).
--                  The same for the provider's processing fee where the Buddy pays it, which no refund gives back.
--   Portava's part of a loss that is none, or is smaller, after all: no more than was booked as that part before, and
--                  no more than its own charge has.
--   a write-off that Finance takes back: exactly the decision's amount.
CREATE FUNCTION public.rab_may_owe(p_scope text,p_kind text,p_key text,p_party uuid,p_currency text,p_minor bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN p_scope='rab_payments' AND split_part(p_key,':',1)='rabpay' AND (p_kind='refund' OR (p_kind='fee' AND split_part(p_key,':',3)='lossshare')) THEN EXISTS(
   SELECT FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_payment_books(p.id) b CROSS JOIN LATERAL public.rab_loss_share(p) x
    WHERE p.id::text=split_part(p_key,':',2) AND p.recipient_party_id=p_party AND p.currency=p_currency AND CASE p_kind
     WHEN 'fee' THEN b.payable_booked>=0 AND 0<=(SELECT sum(e.amount_minor) FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
       JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.scope='rab_payments' AND starts_with(t.idempotency_key,'rabpay:'||p.id||':lossshare:') AND a.account_type='user_payable')
     ELSE b.payable_booked>=-greatest(0,x.fee_target_minor-p.platform_fee_refunded_minor)
       -CASE WHEN p.settlement#>>'{providerFee,paidBy}'='recipient' AND p.settlement#>>'{providerFee,amount,currency}'=p.currency THEN (p.settlement#>>'{providerFee,amount,amountMinor}')::bigint ELSE 0 END END)
  WHEN p_scope='rab_finance' THEN EXISTS(
   SELECT FROM public.rab_finance_decisions d WHERE p_key='decision:'||d.id AND d.kind='write_off_taken_back' AND d.party_id=p_party AND d.currency=p_currency AND d.amount_minor=p_minor)
  ELSE false END
$$;
DO $floor$
DECLARE definition text:=pg_get_functiondef('public.payment_post_transaction(jsonb)'::regprocedure); guard text:='OR (r.normal_side = ''debit''  AND m.balance_minor > 0 AND d.delta_minor > 0))';
BEGIN
 IF array_length(string_to_array(definition,guard),1)<>2 OR position('rab_may_owe' IN definition)>0 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): payment_post_transaction is not the function 4386 left.'; END IF;
 -- Last, so it is asked only about an account that would stand below zero.
 EXECUTE replace(definition,guard,guard||'
                  AND NOT (a.account_type=''user_payable'' AND public.rab_may_owe(v_scope,v_kind,v_key,a.owner_id,v_currency,d.delta_minor))');
END $floor$;

-- A dispute lost again after its loss was taken back, or lost for another amount, is a new booking with a key of its own:
-- `…:lost:` and the time of the row it starts from. 4344's fence and its reader of booked losses know it too, and now that
-- one dispute can have several keys, the fence also keeps a second chargeback out while the first one stands.
--
-- 4344's rule for one report gets one more reason to hold it. A report that could not be read in full is kept with what it
-- did say: only there may the state, the amount or the currency be null. An accepted report is as strict as it was.
-- This block is run again whenever 4344's file was, as 4344's rollback says.
DO $lost$
DECLARE definition text; f text; part text[]; old text:=':dispute:(.{1,255}):lost$'; done text:='  RETURN NEW;';
BEGIN
 FOREACH f IN ARRAY ARRAY['public.rab_chargeback_fence()','public.rab_booked_losses()'] LOOP
  definition:=pg_get_functiondef(f::regprocedure);
  IF array_length(string_to_array(definition,old),1)<>2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): % is not the function 4344 defined.',f; END IF;
  EXECUTE replace(definition,old,':dispute:(.{1,255}):lost(?::[0-9]{1,15})?$');
 END LOOP;
 definition:=pg_get_functiondef('public.rab_chargeback_fence()'::regprocedure);
 IF array_length(string_to_array(definition,done),1)<>2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): rab_chargeback_fence is not the function 4344 defined.'; END IF;
 EXECUTE replace(definition,done,'  IF public.rab_standing_chargeback(m[1]::uuid, m[2]) <> NEW.idempotency_key THEN
    RAISE EXCEPTION ''ptx_rab_chargeback_fence: this dispute has a chargeback that still stands (4393)'' USING ERRCODE = ''RB409'';
  END IF;
'||done);

 definition:=pg_get_functiondef('public.rab_dispute_facts_ok(jsonb,boolean)'::regprocedure);
 FOREACH part SLICE 1 IN ARRAY ARRAY[
  ['state','f->>''state'' IN (''needs_response'',''under_review'',''won'',''lost'')'],
  ['amountMinor','jsonb_typeof(f->''amountMinor'') = ''number'' AND (f->>''amountMinor'') ~ ''^[0-9]{1,15}$'''],
  ['currency','jsonb_typeof(f->''currency'') = ''string'' AND (f->>''currency'') ~ ''^[A-Z]{3}$'''],
  [NULL,'''state_moved'')']] LOOP
  IF array_length(string_to_array(definition,part[2]),1)<>2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): rab_dispute_facts_ok is not the function 4344 defined.'; END IF;
  definition:=replace(definition,part[2],CASE WHEN part[1] IS NULL THEN '''state_moved'',''unreadable'')'
    ELSE format('(%s OR held AND f->>''reason'' = ''unreadable'' AND f->%L = ''null''::jsonb)',part[2],part[1]) END);
 END LOOP;
 EXECUTE definition;
END $lost$;
-- The chargeback that stands for one dispute, by its key. NULL when none is booked or it was taken back.
CREATE FUNCTION public.rab_standing_chargeback(p_payment uuid,p_dispute text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT t.idempotency_key FROM public.payment_transactions t CROSS JOIN (SELECT 'rabpay:'||p_payment||':dispute:'||p_dispute||':lost' AS key) k
  WHERE t.scope='rab_payments' AND t.kind='chargeback' AND starts_with(t.idempotency_key,k.key) AND substr(t.idempotency_key,length(k.key)+1) ~ '^(:[0-9]{1,15})?$'
   AND NOT EXISTS(SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id) ORDER BY t.created_at DESC LIMIT 1
$$;

-- ── 6. Finance settles ───────────────────────────────────────────────────────
-- Moves one amount between Portava's revenue and what a party is owed, or the processor's clearing account, under the
-- key of the decision it belongs to.
CREATE FUNCTION public.rab_book_decision(p_decision uuid,p_debit uuid,p_credit uuid,p_currency text,p_amount bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM public.payment_post_transaction(jsonb_build_object('scope','rab_finance','idempotency_key','decision:'||p_decision,'kind','fee','currency',p_currency,'livemode',false,
   'original_currency',p_currency,'original_amount_minor',p_amount::text,'cause_kind','adjustment','cause_id','rab_finance_decision:'||p_decision,'subject_kind','experience','subject_id','rent_a_buddy',
   'beneficiary_account_id',p_credit,'attribution_version','rab-finance/2026-12-18/v1','occurred_at',clock_timestamp(),'entries',jsonb_build_array(
     jsonb_build_object('account_id',p_debit,'amount_minor',(-p_amount)::text,'entry_reason','adjustment'),jsonb_build_object('account_id',p_credit,'amount_minor',p_amount::text,'entry_reason','adjustment'))));
END $$;
-- And nobody else books under it. One decision is undone by another one, never by a reversal.
CREATE FUNCTION public.rab_finance_posting_fence() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.reverses_transaction_id IS NOT NULL AND EXISTS(SELECT FROM public.payment_transactions t WHERE t.id=NEW.reverses_transaction_id AND t.scope='rab_finance')
   OR NEW.scope='rab_finance' AND NOT EXISTS(SELECT FROM public.rab_finance_decisions d JOIN public.payment_accounts a ON a.id=NEW.beneficiary_account_id WHERE NEW.idempotency_key='decision:'||d.id AND NEW.kind='fee'
     AND NEW.currency::text=d.currency AND NEW.original_amount_minor=abs(d.amount_minor) AND CASE d.kind WHEN 'debt_written_off' THEN a.owner_id=d.party_id AND a.account_type='user_payable'
      WHEN 'write_off_taken_back' THEN a.account_type='platform_revenue' ELSE d.kind='fare_loss_written_off' END)
 THEN RAISE EXCEPTION 'ptx_rab_finance_fence: only a Finance decision on record is booked as one (4393)' USING ERRCODE='RB409'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ptx_rab_finance_fence BEFORE INSERT ON public.payment_transactions FOR EACH ROW
 WHEN (NEW.scope='rab_finance' OR NEW.reverses_transaction_id IS NOT NULL) EXECUTE FUNCTION public.rab_finance_posting_fence();
CREATE FUNCTION public.rab_portava_account(p_type text,p_currency text,p_processor text DEFAULT NULL) RETURNS uuid
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 SELECT (public.payment_account_ensure(jsonb_build_object('owner_kind',CASE WHEN p_processor IS NULL THEN 'platform' ELSE 'processor' END,
   'owner_label',coalesce(p_processor,'portava'),'account_type',p_type,'currency',p_currency,'livemode',false))->>'account_id')::uuid
$$;

-- What one party owes, by the payments and by the journal. `unused` was written off for a debt that is gone. `charges` are
-- the ones it comes from (rab_charge_shortfalls).
CREATE FUNCTION public.rab_buddy_debt(p_party uuid,p_currency text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT jsonb_build_object('debtMinor',greatest(0,-x.before_write_offs-x.standing),'journalDebtMinor',greatest(0,-coalesce(b.balance_minor,0)),
   'writtenOffMinor',x.written_off,'unusedWriteOffMinor',x.written_off-x.standing,'charges',(
    SELECT coalesce(jsonb_agg(jsonb_build_object('paymentId',s.payment_id,'shortMinor',s.short_minor) ORDER BY s.payment_id),'[]'::jsonb) FROM public.rab_charge_shortfalls(p_party,p_currency) s WHERE s.short_minor>0))
  FROM public.rab_payout_position(p_party,p_currency,NULL) x LEFT JOIN public.payment_accounts a ON a.owner_kind='user' AND a.owner_id=p_party AND a.account_type='user_payable' AND a.currency=p_currency AND NOT a.livemode
  LEFT JOIN public.payment_account_balances b ON b.account_id=a.id
$$;

-- Takes back what was written off for a debt that no longer exists: one charge's, or with NULL everybody's of this party.
-- One decision per charge. Returns how much.
CREATE FUNCTION public.rab_take_back(p_operator uuid,p_party uuid,p_currency text,p_payment uuid,p_reason text,p_evidence jsonb) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE before_ jsonb:=public.rab_buddy_debt(p_party,p_currency); w record; total bigint:=0; decision uuid; known text[]; refunded bigint;
BEGIN
 FOR w IN SELECT x.*,x.written_off-x.standing AS unused FROM public.rab_write_offs(p_party,p_currency,NULL) x
   WHERE x.written_off>x.standing AND (p_payment IS NULL OR x.payment_id=p_payment) ORDER BY x.payment_id,x.payout_id,x.paid_again_in LOOP
  -- What is left standing was written off for the losses and refunds known before, as far as they still are.
  SELECT coalesce(array_agg(DISTINCT l) FILTER(WHERE p.disputes#>>ARRAY[l,'accepted','state']='lost'),'{}'),max(r.refunded_minor) INTO known,refunded
   FROM public.rab_finance_decisions d JOIN public.rent_buddy_booking_payments p ON p.id=d.payment_id CROSS JOIN LATERAL public.rab_refunded_low(p,d.recorded_at,d.refunded_minor,0) r LEFT JOIN LATERAL unnest(d.losses) l ON true
   WHERE (d.payment_id,d.payout_id,d.paid_again_in) IS NOT DISTINCT FROM (w.payment_id,w.payout_id,w.paid_again_in)
    AND NOT EXISTS(SELECT FROM public.rab_finance_decisions t WHERE t.kind='write_off_taken_back' AND (t.payment_id,t.payout_id,t.paid_again_in) IS NOT DISTINCT FROM (d.payment_id,d.payout_id,d.paid_again_in) AND (t.recorded_at,t.id)>(d.recorded_at,d.id));
  INSERT INTO public.rab_finance_decisions(kind,payment_id,payout_id,paid_again_in,losses,refunded_minor,charge_net_minor,credit_payouts,party_id,currency,amount_minor,operator_id,reason,evidence,previous)
  SELECT 'write_off_taken_back',w.payment_id,w.payout_id,w.paid_again_in,known,refunded,public.rab_charge_with(p,known,refunded),public.rab_credit_payouts(p_party,p_currency),
    p_party,p_currency,-w.unused,p_operator,trim(p_reason),p_evidence,before_ FROM public.rent_buddy_booking_payments p WHERE p.id=w.payment_id RETURNING id INTO decision;
  PERFORM public.rab_book_decision(decision,(SELECT id FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode),
    public.rab_portava_account('platform_revenue',p_currency),p_currency,w.unused);
  total:=total+w.unused;
 END LOOP;
 RETURN total;
END $$;

-- Gives up `p_amount` of what a Buddy owes because of the charge `p_payment`. `p_seen` is the debt the operator was shown:
-- one that has changed since is shown again and nothing is written, so the same press twice writes one thing off. A debt
-- the journal does not hold cannot be written off. p_payment and p_amount NULL take unused write-offs back instead.
CREATE FUNCTION public.rab_write_off_debt(p_operator uuid,p_party uuid,p_currency text,p_payment uuid,p_amount bigint,p_seen bigint,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE before_ jsonb; decision uuid; unused bigint; short record; p public.rent_buddy_booking_payments;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_party IS NULL OR coalesce(p_currency,'') !~ '^[A-Z]{3}$' OR p_seen IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 OR p_amount<=0 OR (p_payment IS NULL)<>(p_amount IS NULL) THEN RETURN '{"refused":"invalid_request"}'; END IF;
 IF NOT EXISTS(SELECT FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode) THEN RETURN '{"refused":"not_found"}'; END IF;
 -- The lock a payout takes before it leaves (4386): neither sees the balance half-way through the other. Then the charge, before
 -- anything is read: a loss that is being recorded just now is there for all of what follows, or for none of it. This is the order of
 -- rab_settle_dispute, and as in rab_write_payment the accounts come last. Taking back books for several charges, so it keeps
 -- those writers off all of them first. Its lock is the weaker one that only they wait for: what moves many charges to
 -- another payout at once takes them in no order.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_party::text||p_currency,0));
 IF p_payment IS NOT NULL THEN SELECT * INTO p FROM public.rent_buddy_booking_payments x WHERE x.id=p_payment AND x.recipient_party_id=p_party AND x.currency=p_currency FOR UPDATE;
 ELSE PERFORM 1 FROM public.rent_buddy_booking_payments x WHERE x.id IN (SELECT d.payment_id FROM public.rab_finance_decisions d WHERE d.party_id=p_party AND d.currency=p_currency) ORDER BY x.id FOR KEY SHARE; END IF;
 before_:=public.rab_buddy_debt(p_party,p_currency);
 IF p_amount IS NULL THEN
  IF (before_->>'unusedWriteOffMinor')::bigint<>p_seen THEN RETURN jsonb_build_object('refused','debt_changed')||before_; END IF;
  unused:=public.rab_take_back(p_operator,p_party,p_currency,NULL,p_reason,before_);
  RETURN jsonb_build_object('takenBackMinor',unused)||public.rab_buddy_debt(p_party,p_currency);
 END IF;
 IF (before_->>'debtMinor')::bigint<>p_seen THEN RETURN jsonb_build_object('refused','debt_changed')||before_; END IF;
 IF p_amount>p_seen THEN RETURN jsonb_build_object('refused','more_than_owed')||before_; END IF;
 -- One charge's earlier write-off first: a new one would otherwise hide that it covers nothing any more.
 IF EXISTS(SELECT FROM public.rab_write_offs(p_party,p_currency,NULL) w WHERE w.payment_id=p_payment AND w.written_off>w.standing) THEN RETURN jsonb_build_object('refused','take_back_first')||before_; END IF;
 SELECT * INTO short FROM public.rab_charge_shortfalls(p_party,p_currency) s WHERE s.payment_id=p_payment ORDER BY s.short_minor DESC,s.payout_id LIMIT 1;
 IF NOT FOUND OR p_amount>short.short_minor THEN RETURN jsonb_build_object('refused','not_this_charge')||before_; END IF;
 IF p_amount>(before_->>'journalDebtMinor')::bigint THEN RETURN jsonb_build_object('refused','journal_differs')||before_; END IF;
 INSERT INTO public.rab_finance_decisions(kind,payment_id,payout_id,paid_again_in,losses,refunded_minor,charge_net_minor,credit_payouts,party_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('debt_written_off',p_payment,short.payout_id,CASE WHEN p.payout_id<>short.payout_id THEN p.payout_id END,
   ARRAY(SELECT e.k FROM jsonb_each(p.disputes) e(k,v) WHERE e.v#>>'{accepted,state}'='lost' ORDER BY 1),p.amount_refunded_minor,short.net_minor,public.rab_credit_payouts(p_party,p_currency),
   p_party,p_currency,p_amount,p_operator,trim(p_reason),jsonb_build_object('debtSeenMinor',p_seen),before_) RETURNING id INTO decision;
 PERFORM public.rab_book_decision(decision,public.rab_portava_account('platform_revenue',p_currency),
   (SELECT id FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode),p_currency,p_amount);
 RETURN jsonb_build_object('decisionId',decision,'writtenOffNowMinor',p_amount)||public.rab_buddy_debt(p_party,p_currency);
END $$;

-- Settles a dispute whose reports contradict each other with the provider's own closing answer, read just now.
--   `p_evidence`   the reading: provider, account, intentRef, disputeRef, currency, livemode, state, amountMinor,
--                  requestIds, checkedAt. What becomes of the dispute is worked out here from it.
--   `p_row`, `p_postings`  the payment as the rule leaves it, and what that owes the journal (the API's lossShare). Where the
--                          journal could not take the charge's own newer counters before this, they come with it.
--   `p_fee_given_up`       fee Portava already returned for a loss that now is none, or is smaller. It cannot be fetched
--                          back, so the operator has to name the exact amount; it is recorded as what this decision cost,
--                          without what an earlier one had given up already.
-- The journal must agree with the payment afterwards, or all of it is taken back.
CREATE FUNCTION public.rab_settle_dispute(p_operator uuid,p_payment uuid,p_dispute text,p_reason text,p_held jsonb,p_evidence jsonb,p_fee_given_up bigint,p_row jsonb,p_postings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE p public.rent_buddy_booking_payments; entry jsonb; was text; said text:=p_evidence->>'state'; amount bigint; same boolean; others bigint; settled jsonb; target text; q public.rent_buddy_booking_payments; n public.rent_buddy_booking_payments; given bigint; due bigint; decision uuid; done jsonb; back bigint; undo text;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_payment IS NULL OR p_dispute IS NULL OR coalesce(p_fee_given_up,-1)<0 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 IF p.updated_at IS DISTINCT FROM (p_held->>'updated_at')::timestamptz THEN RETURN '{"refused":"payment_changed"}'; END IF;
 entry:=p.disputes->p_dispute; was:=coalesce(entry#>>'{accepted,state}','');
 -- The payment with the counters that come with this, and its disputes as they were.
 n:=jsonb_populate_record(p,p_row-ARRAY['state','disputes','loss_adjustment_minor','updated_at']);
 IF n.last_snapshot IS DISTINCT FROM p.last_snapshot AND NOT coalesce((n.last_snapshot->>'updatedAt')::timestamptz>=coalesce((p.last_snapshot->>'updatedAt')::timestamptz,'-infinity'),false) THEN RETURN '{"refused":"payment_changed"}'; END IF;
 IF entry IS NULL THEN RETURN '{"refused":"not_found"}'; END IF;
 IF entry->'reconcile'='null'::jsonb THEN RETURN '{"refused":"nothing_to_settle"}'; END IF;

 IF NOT coalesce(jsonb_typeof(p_evidence)='object' AND p_evidence->>'provider'=p.provider AND p_evidence->>'account'=p.recipient_ref AND p_evidence->>'intentRef'=p.intent_ref
   AND p_evidence->>'disputeRef'=p_dispute AND p_evidence->>'currency'=p.currency AND p_evidence->'livemode'=coalesce(p.last_snapshot->'livemode','false'::jsonb)
   AND p_evidence->>'amountMinor' ~ '^[1-9][0-9]{0,14}$' AND p_evidence->>'checkedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
   AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0,false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF said NOT IN ('won','lost') THEN RETURN '{"refused":"not_conclusive","why":"still_open"}'; END IF;
 amount:=(p_evidence->>'amountMinor')::bigint;
 same:=was='lost' AND said='lost' AND (entry#>>'{accepted,amountMinor}')::bigint=amount;
 SELECT coalesce(sum((v#>>'{accepted,amountMinor}')::bigint),0) INTO others FROM jsonb_each(p.disputes) x(k,v) WHERE k<>p_dispute AND v#>>'{accepted,state}'='lost';
 -- What was won takes nothing, whatever amount the provider names for it.
 IF said='lost' AND amount+others>n.amount_captured_minor THEN RETURN '{"refused":"exceeds_charge"}'; END IF;

 -- A loss that was booked keeps the time it was booked with; everything else is as of this reading.
 settled:=p.disputes||jsonb_build_object(p_dispute,jsonb_build_object('reconcile',NULL,'accepted',CASE WHEN same THEN entry->'accepted'
   ELSE jsonb_build_object('state',said,'amountMinor',amount,'currency',p.currency,'updatedAt',p_evidence->>'checkedAt') END));
 target:=CASE WHEN public.rab_dispute_lost(settled) THEN 'reversed' WHEN public.rab_dispute_unsettled(settled) THEN 'disputed'
   WHEN n.amount_refunded_minor<=0 THEN 'succeeded' WHEN n.amount_refunded_minor>=n.amount_captured_minor THEN 'refunded' ELSE 'partially_refunded' END;
 IF p_row->'disputes' IS DISTINCT FROM settled OR p_row->>'state' IS DISTINCT FROM target
   OR EXISTS(SELECT FROM jsonb_object_keys(p_row) k WHERE k NOT IN ('state','disputes','loss_adjustment_minor','updated_at',
     'intent_state','amount_captured_minor','amount_refunded_minor','platform_fee_collected_minor','platform_fee_refunded_minor','settlement','last_snapshot')) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 q:=n; q.disputes:=settled;
 SELECT x.adjustment_minor,CASE WHEN was='lost' AND NOT same THEN greatest(0,greatest(0,n.platform_fee_refunded_minor-x.fee_target_minor)-greatest(0,n.platform_fee_refunded_minor-o.fee_target_minor)) ELSE 0 END
  INTO due,given FROM public.rab_loss_share(q) x CROSS JOIN public.rab_loss_share(n) o;
 IF (p_row->>'loss_adjustment_minor')::bigint IS DISTINCT FROM due THEN RETURN '{"refused":"share_differs"}'; END IF;
 IF p_fee_given_up<>given THEN RETURN jsonb_build_object('refused','fee_given_up','feeGivenUpMinor',given,'currency',p.currency); END IF;
 undo:=CASE WHEN was='lost' AND NOT same THEN public.rab_standing_chargeback(p.id,p_dispute) END;

 INSERT INTO public.rab_finance_decisions(kind,payment_id,dispute_ref,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('dispute_settled',p.id,p_dispute,p.currency,p_fee_given_up,p_operator,trim(p_reason),p_evidence,
   jsonb_build_object('state',p.state,'dispute',entry,'lossAdjustmentMinor',p.loss_adjustment_minor,'updatedAt',p.updated_at)) RETURNING id INTO decision;
 done:=public.rab_write_payment(p.id,p_held,p_row,undo,p_postings);
 IF done ? 'conflict' THEN RAISE EXCEPTION 'the payment changed while it was being settled (4393)' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public.rab_payment_books(p.id) b WHERE (b.payable_minor,b.clearing_minor) IS DISTINCT FROM (b.payable_booked,b.clearing_booked)) THEN
  RAISE EXCEPTION 'journal_differs: the journal would not agree with this payment (4393)' USING ERRCODE='RB409';
 END IF;
 -- The debt this loss left may have been written off since. With the loss gone, so is what the write-off was for.
 back:=public.rab_take_back(p_operator,p.recipient_party_id,p.currency,p.id,p_reason,jsonb_build_object('decision',decision));
 RETURN jsonb_build_object('outcome',said,'state',target,'decisionId',decision,'feeGivenUpMinor',p_fee_given_up,'writeOffTakenBackMinor',back);
END $$;

-- A lost fare dispute can only be booked against its payer. Once the payer's account is erased it never can be, and one
-- booked before that is never repaid. Finance writes it off: Portava bears it. Any other loss is refused.
CREATE FUNCTION public.rab_write_off_fare_loss(p_operator uuid,p_fare uuid,p_dispute text,p_amount bigint,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE l record; decision uuid; trip uuid; covers uuid;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_fare IS NULL OR p_dispute IS NULL OR coalesce(p_amount,0)<=0 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT g.trip_id INTO trip FROM public.trail_fare_instructions g WHERE g.id=p_fare;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 -- The locks under which a fare's losses are recorded and booked (4347).
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=p_fare FOR UPDATE;
 SELECT x.* INTO l FROM public.trail_fare_losses(p_fare) x WHERE x.dispute=p_dispute;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.fare_key=l.journal_key) THEN
  RETURN (SELECT jsonb_build_object('decisionId',d.id,'writtenOffNowMinor',d.amount_minor,'currency',d.currency,'replayed',true) FROM public.rab_finance_decisions d WHERE d.fare_key=l.journal_key);
 END IF;
 -- Booked already: it stands on the erased payer's account, as long as nobody reversed it. Otherwise the processor has it.
 IF l.status='posted' THEN
  SELECT a.id INTO covers FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
    JOIN public.payment_account_balances b ON b.account_id=a.id
   WHERE t.scope='trail_fare' AND t.idempotency_key=l.journal_key AND a.account_type='user_receivable' AND b.balance_minor<=-l.amount_minor
    AND NOT EXISTS(SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id);
 END IF;
 IF l.status<>'owed' AND covers IS NULL THEN RETURN jsonb_build_object('refused','not_owed','status',l.status); END IF;
 IF EXISTS(SELECT FROM public.profiles u WHERE u.id=l.payer) THEN RETURN '{"refused":"payer_still_has_an_account"}'; END IF;
 IF l.amount_minor<>p_amount THEN RETURN jsonb_build_object('refused','amount_differs','amountMinor',l.amount_minor,'currency',l.currency); END IF;
 INSERT INTO public.rab_finance_decisions(kind,fare_key,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('fare_loss_written_off',l.journal_key,l.currency,l.amount_minor,p_operator,trim(p_reason),
   jsonb_build_object('processor',l.processor,'dispute',l.dispute,'fare',l.instruction,'lostAt',l.at),jsonb_build_object('status',l.status)) RETURNING id INTO decision;
 PERFORM public.rab_book_decision(decision,public.rab_portava_account('platform_revenue',l.currency),coalesce(covers,public.rab_portava_account('processor_clearing',l.currency,l.processor)),l.currency,l.amount_minor);
 RETURN jsonb_build_object('decisionId',decision,'writtenOffNowMinor',l.amount_minor,'currency',l.currency,'replayed',false);
END $$;

-- Decides that a failed refund is not asked for again: the traveller has the money some other way, or is not owed it. What
-- it held for them is the Buddy's again. `p_amount` is what the operator was shown as still owed for it, 0 when the charge's
-- own total covers it, and `p_outside` how much of that the traveller was paid outside the provider: only that is kept out of
-- every later refund of the charge. Nothing is booked: the failure itself already put the money back.
--
-- It can be decided once more when money that had covered it came back. The operator then names the last decision in `p_after`:
-- the same command run again after a lost answer names none, and is answered with the decision on record, whatever is owed by
-- then. Otherwise one payment outside the provider could be counted twice.
CREATE FUNCTION public.rab_close_failed_refund(p_operator uuid,p_refund uuid,p_amount bigint,p_outside bigint,p_reason text,p_after uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE r public.rent_buddy_payment_refunds; p public.rent_buddy_booking_payments; whole bigint; owed bigint; covered bigint; decision uuid; held jsonb;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_refund IS NULL OR coalesce(p_amount,-1)<0 OR coalesce(p_outside,-1) NOT BETWEEN 0 AND p_amount OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT q.* INTO p FROM public.rent_buddy_booking_payments q JOIN public.rent_buddy_payment_refunds x ON x.booking_payment_id=q.id WHERE x.id=p_refund;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 -- The lock a payout takes before it leaves (4386), then the charge and all its refunds: nobody asks again meanwhile.
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p.id FOR UPDATE;
 PERFORM 1 FROM public.rent_buddy_payment_refunds x WHERE x.booking_payment_id=p.id ORDER BY x.id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.rent_buddy_payment_refunds WHERE id=p_refund;
 IF r.state NOT IN ('failed','canceled') THEN RETURN jsonb_build_object('refused','refund_not_failed','state',r.state); END IF;
 IF NOT EXISTS(SELECT FROM public.rab_refund_attempts(p.id) x WHERE x.id=r.id) THEN RETURN '{"refused":"asked_again_since"}'; END IF;
 -- The refund of a reviewed settlement: rab_segment_statement counts only money that went back on the charge, so the booking
 -- could never be settled without it. An older server's request for everything names no review, so each of those counts as one.
 IF (r.idempotency_key~(':support_decision:req:segment/'||p.booking_id||'(:again:[0-9]{1,6})?$') OR r.idempotency_key~':support_decision:full(:again:[0-9]{1,6})?$')
   AND EXISTS(SELECT FROM public.rent_buddy_bookings b WHERE b.id=p.booking_id AND b.rab_settlement_hold) THEN RETURN '{"refused":"settlement_open"}'; END IF;
 whole:=coalesce(r.amount_minor,p.amount_captured_minor);
 -- The report shows the same figure (sql/rab-dispute-payout-reconciliation.sql).
 SELECT CASE WHEN r.not_repeated_by IS NULL THEN least(whole,o.open_minor) ELSE least(r.given_up_by_hand_minor,o.again_minor) END INTO owed FROM public.rab_refund_position(p) o;
 IF r.not_repeated_by IS NULL AND p_after IS NOT NULL THEN RETURN '{"refused":"not_given_up_before"}'; END IF;
 IF r.not_repeated_by IS NOT NULL AND (owed=0 OR p_after IS DISTINCT FROM r.not_repeated_by) THEN
  SELECT d.evidence INTO STRICT held FROM public.rab_finance_decisions d WHERE d.id=r.not_repeated_by;
  IF (held->>'owedMinor')::bigint<>p_amount OR (held->>'paidOutsideMinor')::bigint<>p_outside THEN
   RETURN jsonb_build_object('refused','already_given_up','decisionId',r.not_repeated_by,'givenUpMinor',r.given_up_minor,'paidOutsideMinor',r.paid_outside_minor,'owedAgainMinor',owed,'currency',r.currency); END IF;
  RETURN jsonb_build_object('refundId',r.id,'decisionId',r.not_repeated_by,'state',r.state,'currency',r.currency,'releasedMinor',p_amount,'paidOutsideMinor',p_outside,'replayed',true)||CASE WHEN owed>0 THEN jsonb_build_object('owedAgainMinor',owed) ELSE '{}' END;
 END IF;
 IF owed<>p_amount THEN RETURN jsonb_build_object('refused','amount_differs','owedMinor',owed,'currency',r.currency); END IF;
 -- What is not owed for it any more was given back by hand, unless a refund of ours or another one given up explains that money.
 SELECT least(whole-coalesce(r.given_up_minor,0)-owed,greatest(0,p.amount_refunded_minor-coalesce(sum(CASE WHEN x.state='succeeded' THEN coalesce(x.amount_minor,p.amount_captured_minor)
   WHEN x.id<>r.id THEN x.given_up_by_hand_minor END),0))) INTO covered FROM public.rab_refund_attempts(p.id) x;
 INSERT INTO public.rab_finance_decisions(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('refund_not_repeated',p.id,r.id,r.currency,0,p_operator,trim(p_reason),jsonb_build_object('owedMinor',owed,'paidOutsideMinor',p_outside,'coveredByHandMinor',covered,'refundRef',r.refund_ref,'provider',r.provider),
   jsonb_build_object('state',r.state,'amountMinor',r.amount_minor,'updatedAt',r.updated_at,'capturedMinor',p.amount_captured_minor,'refundedMinor',p.amount_refunded_minor)
    ||CASE WHEN r.not_repeated_by IS NULL THEN '{}' ELSE jsonb_build_object('decisionId',r.not_repeated_by,'givenUpMinor',r.given_up_minor,'paidOutsideMinor',r.paid_outside_minor,'coveredByHandMinor',r.given_up_by_hand_minor) END) RETURNING id INTO decision;
 UPDATE public.rent_buddy_payment_refunds SET not_repeated_by=decision,given_up_minor=coalesce(r.given_up_minor,0)+owed,paid_outside_minor=coalesce(r.paid_outside_minor,0)+p_outside,given_up_by_hand_minor=covered,
  updated_at=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond') WHERE id=r.id;
 -- A closed rescue waited for this: what is left beside it is the sweep's again.
 UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE offer_id=p.booking_id AND outcome IN ('closed','replaced');
 RETURN jsonb_build_object('refundId',r.id,'decisionId',decision,'state',r.state,'currency',r.currency,'releasedMinor',owed,'paidOutsideMinor',p_outside,'replayed',false);
END $$;

-- 4347's two reads, which now know a loss that was written off. The first gains the `written_off` line, before `fare_differs`.
DO $fare$
DECLARE definition text; old text; new text; pair text[];
BEGIN
 FOREACH pair SLICE 1 IN ARRAY ARRAY[
  ['public.trail_fare_losses(uuid)','WHEN j.fits IS NOT TRUE THEN ''fare_differs''','WHEN EXISTS(SELECT FROM public.rab_finance_decisions w WHERE w.fare_key=j.key) THEN ''written_off''
   WHEN j.fits IS NOT TRUE THEN ''fare_differs'''],
  ['public.trail_unposted_fare_losses(text,integer)','h.status NOT IN (''owed'',''posted'')','h.status NOT IN (''owed'',''posted'',''written_off'')']] LOOP
  definition:=pg_get_functiondef(pair[1]::regprocedure); old:=pair[2]; new:=pair[3];
  IF array_length(string_to_array(definition,old),1)<>2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4393): % is not the function 4347 defined.',pair[1]; END IF;
  EXECUTE replace(definition,old,new);
 END LOOP;
END $fare$;

-- ── 7. Who may call what ─────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.rab_loss_borne(public.rent_buddy_booking_payments,text[]),public.rab_charge_steps(uuid),public.rab_refunded_low(public.rent_buddy_booking_payments,timestamptz,bigint,bigint),public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint),public.rab_paid_for(public.rent_buddy_booking_payments,uuid),public.rab_finance_posting_fence(),public.rab_sent_payouts(uuid,text,uuid),public.rab_credit_payouts(uuid,text),public.rab_write_offs(uuid,text,uuid),public.rab_charge_shortfalls(uuid,text),public.rab_may_owe(text,text,text,uuid,text,bigint),public.rab_standing_chargeback(uuid,text),
 public.rab_refund_attempts(uuid),public.rab_refund_position(public.rent_buddy_booking_payments),public.rab_paid_twice(public.rent_buddy_booking_payments,uuid,uuid),public.rab_refund_owed(public.rent_buddy_booking_payments),public.rab_refund_not_repeated_guard(),public.rab_journal_payable(uuid,text,uuid),
 public.rab_refund_covered(uuid,text,bigint,boolean),public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid),public.rab_charge_position(public.rent_buddy_booking_payments),public.rab_payout_position(uuid,text,uuid),public.rab_payout_balance(uuid,text,uuid),public.rab_payout_credits(),
 public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb),public.rab_commit_payment(uuid,jsonb,jsonb,jsonb),public.rab_payment_books(uuid),public.rab_loss_share(public.rent_buddy_booking_payments),
 public.rab_loss_findings(),public.rab_book_decision(uuid,uuid,uuid,text,bigint),public.rab_portava_account(text,text,text),public.rab_buddy_debt(uuid,text),public.rab_take_back(uuid,uuid,text,uuid,text,jsonb),
 public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text),public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb),public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_loss_share(public.rent_buddy_booking_payments),public.rab_loss_borne(public.rent_buddy_booking_payments,text[]),public.rab_charge_steps(uuid),public.rab_refunded_low(public.rent_buddy_booking_payments,timestamptz,bigint,bigint),public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint),public.rab_paid_for(public.rent_buddy_booking_payments,uuid),public.rab_sent_payouts(uuid,text,uuid),public.rab_write_offs(uuid,text,uuid),public.rab_standing_chargeback(uuid,text),public.rab_refund_attempts(uuid),public.rab_refund_position(public.rent_buddy_booking_payments),public.rab_paid_twice(public.rent_buddy_booking_payments,uuid,uuid),public.rab_refund_owed(public.rent_buddy_booking_payments),public.rab_journal_payable(uuid,text,uuid),public.rab_refund_covered(uuid,text,bigint,boolean),
 public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid),public.rab_charge_position(public.rent_buddy_booking_payments),public.rab_payout_position(uuid,text,uuid),public.rab_payout_balance(uuid,text,uuid),public.rab_payout_credits(),
 public.rab_commit_payment(uuid,jsonb,jsonb,jsonb),public.rab_buddy_debt(uuid,text),public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text),
 public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb),public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text) TO service_role;

DO $post$
DECLARE f regprocedure; api text;
BEGIN
 FOREACH f IN ARRAY ARRAY['public.rab_commit_payment(uuid,jsonb,jsonb,jsonb)','public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)','public.rab_buddy_debt(uuid,text)',
   'public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb)','public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text)',
   'public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid)','public.rab_refund_covered(uuid,text,bigint,boolean)']::regprocedure[] LOOP
  FOREACH api IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_function_privilege(api,f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): % can call %.',api,f; END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb)','public.rab_take_back(uuid,uuid,text,uuid,text,jsonb)','public.rab_book_decision(uuid,uuid,uuid,text,bigint)']::regprocedure[] LOOP
  IF has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): service_role can call % without a decision.',f; END IF;
 END LOOP;
 FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF has_table_privilege(api,'public.rab_finance_decisions','INSERT') OR has_table_privilege(api,'public.rab_finance_decisions','UPDATE') OR has_table_privilege(api,'public.rab_finance_decisions','DELETE')
    OR has_table_privilege(api,'public.rab_finance_decisions','TRUNCATE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): % can write a Finance decision.',api; END IF;
 END LOOP;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.rab_finance_decisions'::regclass) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): Finance decisions have no row security.'; END IF;
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgname='rfd_append_only' AND tgenabled='O') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): a Finance decision can be changed.'; END IF;
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgname='ptx_rab_finance_fence' AND tgenabled='O') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): the journal takes a Finance posting without its decision.'; END IF;
END $post$;
COMMIT;
