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
 '4393: what Portava bears of this charge''s lost disputes and no returned fee covers yet. It states what is booked; only rab_commit_payment and rab_settle_dispute write it, with its posting.';

-- The balance now reads every charge of one Buddy, refunded ones too.
DROP INDEX public.rbbp_party_currency;
CREATE INDEX rbbp_party_currency ON public.rent_buddy_booking_payments(recipient_party_id,currency);

-- What one charge has left for its Buddy after every accepted loss, and how much of that an unsettled dispute holds.
-- heldMinor() in lossShare.ts is the same rule for one charge at a time.
CREATE FUNCTION public.rab_charge_position(p public.rent_buddy_booking_payments) RETURNS TABLE(net_minor bigint,held_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH d AS (
  SELECT coalesce(v#>>'{accepted,state}','') AS state,coalesce((v#>>'{accepted,amountMinor}')::bigint,0) AS accepted,
    coalesce((v#>>'{reconcile,amountMinor}')::bigint,0) AS contradicting,v->'reconcile'<>'null'::jsonb AS contradicted,
    coalesce(v#>>'{accepted,currency}',p.currency)<>p.currency OR coalesce(v#>>'{reconcile,currency}',p.currency)<>p.currency
      OR coalesce(v#>>'{reconcile,reason}','')='state_moved' AS unknown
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
 SELECT net::bigint,CASE WHEN unknown THEN greatest(net,0) ELSE least(held,greatest(net,0)) END::bigint FROM n
$$;

-- ── 2. Every decision Finance makes about a dispute or a debt ────────────────
CREATE TABLE public.rab_finance_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('dispute_settled','debt_written_off','write_off_taken_back','fare_loss_written_off')),
 payment_id uuid REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 dispute_ref text,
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
 CONSTRAINT rfd_subject CHECK(CASE kind
  WHEN 'dispute_settled' THEN payment_id IS NOT NULL AND dispute_ref IS NOT NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor>=0
  WHEN 'debt_written_off' THEN payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor>0
  WHEN 'write_off_taken_back' THEN payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor<0
  ELSE payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NOT NULL AND amount_minor>0 END),
 CONSTRAINT rfd_fare_once UNIQUE(fare_key)
);
CREATE INDEX rfd_party ON public.rab_finance_decisions(party_id,currency) WHERE party_id IS NOT NULL;
COMMENT ON TABLE public.rab_finance_decisions IS
 '4393: every dispute Finance settled and every debt it wrote off, with the operator, the reason and what it rested on. Append only.';
ALTER TABLE public.rab_finance_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_finance_decisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_finance_decisions TO service_role;
CREATE TRIGGER rfd_append_only BEFORE UPDATE OR DELETE ON public.rab_finance_decisions
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rfd_no_truncate BEFORE TRUNCATE ON public.rab_finance_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

-- ── 3. What a Buddy is owed beyond the charges being paid out, or owes ───────
-- 4386's function with the four changes above. A held payout that carries the mark may have left too.
CREATE FUNCTION public.rab_payout_position(p_party uuid,p_currency text,p_exclude uuid) RETURNS TABLE(before_write_offs bigint,written_off bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH sent AS (
  SELECT id,amount_minor FROM public.rent_buddy_monthly_payouts
   WHERE recipient_party_id=p_party AND currency=p_currency AND id IS DISTINCT FROM p_exclude
     AND (state IN ('requested','pending','in_transit','paid') OR (state IN ('planned','held') AND failure_code='no_answer_recorded'))
 )
 SELECT (coalesce((SELECT sum(CASE WHEN p.payout_id IN (SELECT id FROM sent) THEN c.net_minor-c.held_minor ELSE least(c.net_minor,0) END)
    FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.recipient_party_id=p_party AND p.currency=p_currency),0)
   -coalesce((SELECT sum(amount_minor) FROM sent),0))::bigint,
  coalesce((SELECT sum(amount_minor) FROM public.rab_finance_decisions WHERE party_id=p_party AND currency=p_currency),0)::bigint
$$;
-- A write-off covers a debt and never becomes money to pay out, also when the debt it was for goes away later.
CREATE OR REPLACE FUNCTION public.rab_payout_balance(p_party uuid,p_currency text,p_exclude uuid DEFAULT NULL)
RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 SELECT before_write_offs+least(written_off,greatest(-before_write_offs,0)) FROM public.rab_payout_position(p_party,p_currency,p_exclude)
$$;
CREATE OR REPLACE FUNCTION public.rab_payout_credits() RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 WITH destinations AS MATERIALIZED (
   SELECT DISTINCT ON (recipient_party_id,currency) recipient_party_id,currency,recipient_ref,provider
     FROM public.rent_buddy_monthly_payouts
    WHERE state IN ('requested','pending','in_transit','paid') OR (state IN ('planned','held') AND failure_code='no_answer_recorded')
    ORDER BY recipient_party_id,currency,created_at DESC,id
 )
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM destinations d
 WHERE public.rab_payout_balance(d.recipient_party_id,d.currency,NULL)>0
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
 -- Two payments may book on the same accounts in different orders. Taking every balance first, in one order, keeps them from blocking each other.
 PERFORM 1 FROM public.payment_account_balances b WHERE b.account_id IN (
   SELECT (e->>'account_id')::uuid FROM jsonb_array_elements(postings) y CROSS JOIN LATERAL jsonb_array_elements(y->'entries') e) ORDER BY b.account_id FOR UPDATE;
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
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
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

-- lossShare() of lossShare.ts: what Portava bears of this charge's losses that no returned fee covers, and the fee that has
-- to be back in all. It finds a payment whose stored share is not the rule's, and checks what Finance settles.
CREATE FUNCTION public.rab_loss_share(p public.rent_buddy_booking_payments) RETURNS TABLE(adjustment_minor bigint,fee_target_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH f AS (
  SELECT p.amount_captured_minor::numeric AS c,p.amount_refunded_minor::numeric AS r,p.platform_fee_collected_minor::numeric AS fee,p.platform_fee_refunded_minor::numeric AS back,
    CASE WHEN p.settlement#>>'{providerFee,paidBy}'='recipient' AND p.settlement#>>'{providerFee,amount,currency}'=p.currency
      THEN (p.settlement#>>'{providerFee,amount,amountMinor}')::numeric ELSE 0 END AS provider,
    (SELECT coalesce(sum((v#>>'{accepted,amountMinor}')::numeric),0) FROM jsonb_each(p.disputes) x(k,v) WHERE v#>>'{accepted,state}'='lost') AS lost,
    (SELECT (t.tax_credit_minor+t.commission_credit_minor)::numeric FROM public.rab_segment_correction_terms t WHERE t.payment_id=p.id) AS approved
 ), g AS (
  SELECT f.*,CASE WHEN r<=0 THEN 0 WHEN r>=c THEN fee WHEN approved IS NOT NULL THEN least(approved,fee) ELSE div(fee*r,c) END AS refund_fee,greatest(0,c-r) AS remaining FROM f
 ), h AS (
  SELECT g.*,CASE WHEN lost=0 THEN 0 WHEN remaining=0 THEN lost
    ELSE lost-div(greatest(0,c-fee-r+least(back,refund_fee)-provider)*least(lost,remaining),remaining) END AS platform FROM g
 )
 SELECT CASE WHEN lost=0 THEN 0 ELSE greatest(0,platform-greatest(0,back-refund_fee)) END::bigint,least(fee,refund_fee+platform)::bigint FROM h
$$;

-- What is left to do or does not agree, for the owner's report. `record` is a payment, or a party for the last one.
--   loss_share_not_booked         a loss whose share is not the rule's: one accepted before this file
--   loss_fee_not_returned         Portava's share is booked, and its fee is not back at the provider yet
--   loss_cover_not_funded         Portava's share is more than its whole fee. Nothing sends that part: Finance funds it.
--   journal_differs_from_payment  the journal does not add up to what the payment says
--   write_off_exceeds_debt        more was written off than is owed now: the debt went away since. Take it back.
CREATE FUNCTION public.rab_loss_findings() RETURNS TABLE(record uuid,finding text,currency text,minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH lost AS MATERIALIZED (
  SELECT p.id,p.currency,p.loss_adjustment_minor AS stored,x.adjustment_minor AS due,p.platform_fee_collected_minor-p.platform_fee_refunded_minor AS fee
   FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_loss_share(p) x WHERE p.state='reversed'
 )
 SELECT id,'loss_share_not_booked',currency,due-stored FROM lost WHERE due<>stored
 UNION ALL SELECT id,'loss_fee_not_returned',currency,least(stored,fee) FROM lost WHERE stored>0 AND fee>0
 UNION ALL SELECT id,'loss_cover_not_funded',currency,stored-fee FROM lost WHERE stored>fee
 UNION ALL SELECT b.payment_id,'journal_differs_from_payment',p.currency,CASE WHEN b.payable_minor<>b.payable_booked THEN b.payable_minor-b.payable_booked ELSE b.clearing_minor-b.clearing_booked END
   FROM public.rab_payment_books() b JOIN public.rent_buddy_booking_payments p ON p.id=b.payment_id WHERE (b.payable_minor,b.clearing_minor) IS DISTINCT FROM (b.payable_booked,b.clearing_booked)
 UNION ALL SELECT w.party_id,'write_off_exceeds_debt',w.currency,w.total-greatest(-x.before_write_offs,0)
   FROM (SELECT party_id,currency,sum(amount_minor)::bigint AS total FROM public.rab_finance_decisions WHERE party_id IS NOT NULL GROUP BY 1,2) w
   CROSS JOIN LATERAL public.rab_payout_position(w.party_id,w.currency,NULL) x WHERE w.total>greatest(-x.before_write_offs,0)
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
CREATE FUNCTION public.rab_portava_account(p_type text,p_currency text,p_processor text DEFAULT NULL) RETURNS uuid
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 SELECT (public.payment_account_ensure(jsonb_build_object('owner_kind',CASE WHEN p_processor IS NULL THEN 'platform' ELSE 'processor' END,
   'owner_label',coalesce(p_processor,'portava'),'account_type',p_type,'currency',p_currency,'livemode',false))->>'account_id')::uuid
$$;

-- What one party owes, by the payments and by the journal. `unused` was written off for a debt that is gone.
CREATE FUNCTION public.rab_buddy_debt(p_party uuid,p_currency text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('debtMinor',greatest(0,-x.before_write_offs-x.written_off),'journalDebtMinor',greatest(0,-coalesce(b.balance_minor,0)),
   'writtenOffMinor',x.written_off,'unusedWriteOffMinor',greatest(0,x.written_off-greatest(-x.before_write_offs,0)))
  FROM public.rab_payout_position(p_party,p_currency,NULL) x LEFT JOIN public.payment_accounts a ON a.owner_kind='user' AND a.owner_id=p_party AND a.account_type='user_payable' AND a.currency=p_currency AND NOT a.livemode
  LEFT JOIN public.payment_account_balances b ON b.account_id=a.id
$$;

-- Takes back what was written off for a debt that no longer exists. Returns how much.
CREATE FUNCTION public.rab_take_back(p_operator uuid,p_party uuid,p_currency text,p_reason text,p_evidence jsonb) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE before_ jsonb:=public.rab_buddy_debt(p_party,p_currency); unused bigint:=(before_->>'unusedWriteOffMinor')::bigint; decision uuid;
BEGIN
 IF unused=0 THEN RETURN 0; END IF;
 INSERT INTO public.rab_finance_decisions(kind,party_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('write_off_taken_back',p_party,p_currency,-unused,p_operator,trim(p_reason),p_evidence,before_) RETURNING id INTO decision;
 PERFORM public.rab_book_decision(decision,(SELECT id FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode),
   public.rab_portava_account('platform_revenue',p_currency),p_currency,unused);
 RETURN unused;
END $$;

-- Gives up `p_amount` of what a Buddy owes. `p_seen` is the debt the operator was shown: one that has changed since is
-- shown again and nothing is written, so the same press twice writes one thing off. A debt the journal does not hold
-- cannot be written off. p_amount NULL takes an unused write-off back instead.
CREATE FUNCTION public.rab_write_off_debt(p_operator uuid,p_party uuid,p_currency text,p_amount bigint,p_seen bigint,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_ jsonb; decision uuid; unused bigint;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_party IS NULL OR coalesce(p_currency,'') !~ '^[A-Z]{3}$' OR p_seen IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 OR p_amount<=0 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 IF NOT EXISTS(SELECT FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode) THEN RETURN '{"refused":"not_found"}'; END IF;
 -- The lock a payout takes before it leaves (4386): neither sees the balance half-way through the other.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_party::text||p_currency,0));
 before_:=public.rab_buddy_debt(p_party,p_currency);
 IF p_amount IS NULL THEN
  IF (before_->>'unusedWriteOffMinor')::bigint<>p_seen THEN RETURN jsonb_build_object('refused','debt_changed')||before_; END IF;
  unused:=public.rab_take_back(p_operator,p_party,p_currency,p_reason,before_);
  RETURN jsonb_build_object('takenBackMinor',unused)||public.rab_buddy_debt(p_party,p_currency);
 END IF;
 IF (before_->>'debtMinor')::bigint<>p_seen THEN RETURN jsonb_build_object('refused','debt_changed')||before_; END IF;
 IF p_amount>p_seen THEN RETURN jsonb_build_object('refused','more_than_owed')||before_; END IF;
 IF p_amount>(before_->>'journalDebtMinor')::bigint THEN RETURN jsonb_build_object('refused','journal_differs')||before_; END IF;
 INSERT INTO public.rab_finance_decisions(kind,party_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('debt_written_off',p_party,p_currency,p_amount,p_operator,trim(p_reason),jsonb_build_object('debtSeenMinor',p_seen),before_) RETURNING id INTO decision;
 PERFORM public.rab_book_decision(decision,public.rab_portava_account('platform_revenue',p_currency),
   (SELECT id FROM public.payment_accounts WHERE owner_kind='user' AND owner_id=p_party AND account_type='user_payable' AND currency=p_currency AND NOT livemode),p_currency,p_amount);
 RETURN jsonb_build_object('decisionId',decision,'writtenOffNowMinor',p_amount)||public.rab_buddy_debt(p_party,p_currency);
END $$;

-- Settles a dispute whose reports contradict each other with the provider's own closing answer, read just now.
--   `p_evidence`   the reading: provider, account, intentRef, disputeRef, currency, livemode, state, amountMinor,
--                  requestIds, checkedAt. What becomes of the dispute is worked out here from it.
--   `p_row`, `p_postings`  the payment as the rule leaves it, and what that owes the journal (the API's lossShare)
--   `p_fee_given_up`       fee Portava already returned for a loss that now is none. It cannot be fetched back, so the
--                          operator has to name the exact amount; it is recorded as what this decision cost.
-- The journal must agree with the payment afterwards, or all of it is taken back.
CREATE FUNCTION public.rab_settle_dispute(p_operator uuid,p_payment uuid,p_dispute text,p_reason text,p_held jsonb,p_evidence jsonb,p_fee_given_up bigint,p_row jsonb,p_postings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p public.rent_buddy_booking_payments; entry jsonb; was text; said text:=p_evidence->>'state'; amount bigint; others bigint; settled jsonb; target text; q public.rent_buddy_booking_payments; given bigint; due bigint; decision uuid; done jsonb; back bigint; undo text;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_payment IS NULL OR p_dispute IS NULL OR coalesce(p_fee_given_up,-1)<0 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 IF p.updated_at IS DISTINCT FROM (p_held->>'updated_at')::timestamptz THEN RETURN '{"refused":"payment_changed"}'; END IF;
 entry:=p.disputes->p_dispute; was:=coalesce(entry#>>'{accepted,state}','');
 IF entry IS NULL THEN RETURN '{"refused":"not_found"}'; END IF;
 IF entry->'reconcile'='null'::jsonb THEN RETURN '{"refused":"nothing_to_settle"}'; END IF;

 IF NOT coalesce(jsonb_typeof(p_evidence)='object' AND p_evidence->>'provider'=p.provider AND p_evidence->>'account'=p.recipient_ref AND p_evidence->>'intentRef'=p.intent_ref
   AND p_evidence->>'disputeRef'=p_dispute AND p_evidence->>'currency'=p.currency AND p_evidence->'livemode'=coalesce(p.last_snapshot->'livemode','false'::jsonb)
   AND p_evidence->>'amountMinor' ~ '^[1-9][0-9]{0,14}$' AND p_evidence->>'checkedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
   AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0,false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF said NOT IN ('won','lost') THEN RETURN '{"refused":"not_conclusive","why":"still_open"}'; END IF;
 amount:=(p_evidence->>'amountMinor')::bigint;
 IF was='lost' AND (entry#>>'{accepted,amountMinor}')::bigint<>amount THEN RETURN '{"refused":"amount_differs"}'; END IF;
 SELECT coalesce(sum((v#>>'{accepted,amountMinor}')::bigint),0) INTO others FROM jsonb_each(p.disputes) x(k,v) WHERE k<>p_dispute AND v#>>'{accepted,state}'='lost';
 IF amount+(CASE said WHEN 'lost' THEN others ELSE 0 END)>p.amount_captured_minor THEN RETURN '{"refused":"exceeds_charge"}'; END IF;

 -- A loss that was booked keeps the time it was booked with; everything else is as of this reading.
 settled:=p.disputes||jsonb_build_object(p_dispute,jsonb_build_object('reconcile',NULL,'accepted',CASE WHEN was=said AND was='lost' THEN entry->'accepted'
   ELSE jsonb_build_object('state',said,'amountMinor',amount,'currency',p.currency,'updatedAt',p_evidence->>'checkedAt') END));
 target:=CASE WHEN public.rab_dispute_lost(settled) THEN 'reversed' WHEN public.rab_dispute_unsettled(settled) THEN 'disputed'
   WHEN p.amount_refunded_minor<=0 THEN 'succeeded' WHEN p.amount_refunded_minor>=p.amount_captured_minor THEN 'refunded' ELSE 'partially_refunded' END;
 IF p_row->'disputes' IS DISTINCT FROM settled OR p_row->>'state' IS DISTINCT FROM target
   OR EXISTS(SELECT FROM jsonb_object_keys(p_row) k WHERE k NOT IN ('state','disputes','loss_adjustment_minor','updated_at')) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 q:=p; q.disputes:=settled;
 SELECT x.adjustment_minor,CASE WHEN was='lost' AND said='won' THEN greatest(0,p.platform_fee_refunded_minor-x.fee_target_minor) ELSE 0 END INTO due,given FROM public.rab_loss_share(q) x;
 IF (p_row->>'loss_adjustment_minor')::bigint IS DISTINCT FROM due THEN RETURN '{"refused":"share_differs"}'; END IF;
 IF p_fee_given_up<>given THEN RETURN jsonb_build_object('refused','fee_given_up','feeGivenUpMinor',given,'currency',p.currency); END IF;
 undo:=CASE WHEN was='lost' AND said='won' THEN 'rabpay:'||p.id||':dispute:'||p_dispute||':lost' END;

 INSERT INTO public.rab_finance_decisions(kind,payment_id,dispute_ref,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('dispute_settled',p.id,p_dispute,p.currency,p_fee_given_up,p_operator,trim(p_reason),p_evidence,
   jsonb_build_object('state',p.state,'dispute',entry,'lossAdjustmentMinor',p.loss_adjustment_minor,'updatedAt',p.updated_at)) RETURNING id INTO decision;
 done:=public.rab_write_payment(p.id,p_held,p_row,undo,p_postings);
 IF done ? 'conflict' THEN RAISE EXCEPTION 'the payment changed while it was being settled (4393)' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public.rab_payment_books(p.id) b WHERE (b.payable_minor,b.clearing_minor) IS DISTINCT FROM (b.payable_booked,b.clearing_booked)) THEN
  RAISE EXCEPTION 'journal_differs: the journal would not agree with this payment (4393)' USING ERRCODE='RB409';
 END IF;
 -- The debt this loss left may have been written off since. With the loss gone, so is what the write-off was for.
 back:=public.rab_take_back(p_operator,p.recipient_party_id,p.currency,p_reason,jsonb_build_object('decision',decision));
 RETURN jsonb_build_object('outcome',said,'state',target,'decisionId',decision,'feeGivenUpMinor',p_fee_given_up,'writeOffTakenBackMinor',back);
END $$;

-- A lost fare dispute can only be booked against its payer. Once the payer's account is erased it never can be, so
-- Finance writes it off: Portava bears it. Any other loss is refused.
CREATE FUNCTION public.rab_write_off_fare_loss(p_operator uuid,p_fare uuid,p_dispute text,p_amount bigint,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE l record; decision uuid; trip uuid;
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
 IF l.status='written_off' THEN
  RETURN (SELECT jsonb_build_object('decisionId',d.id,'writtenOffNowMinor',d.amount_minor,'currency',d.currency,'replayed',true) FROM public.rab_finance_decisions d WHERE d.fare_key=l.journal_key);
 END IF;
 IF l.status<>'owed' THEN RETURN jsonb_build_object('refused','not_owed','status',l.status); END IF;
 IF EXISTS(SELECT FROM public.profiles u WHERE u.id=l.payer) THEN RETURN '{"refused":"payer_still_has_an_account"}'; END IF;
 IF l.amount_minor<>p_amount THEN RETURN jsonb_build_object('refused','amount_differs','amountMinor',l.amount_minor,'currency',l.currency); END IF;
 INSERT INTO public.rab_finance_decisions(kind,fare_key,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('fare_loss_written_off',l.journal_key,l.currency,l.amount_minor,p_operator,trim(p_reason),
   jsonb_build_object('processor',l.processor,'dispute',l.dispute,'fare',l.instruction,'lostAt',l.at),jsonb_build_object('status',l.status)) RETURNING id INTO decision;
 PERFORM public.rab_book_decision(decision,public.rab_portava_account('platform_revenue',l.currency),public.rab_portava_account('processor_clearing',l.currency,l.processor),l.currency,l.amount_minor);
 RETURN jsonb_build_object('decisionId',decision,'writtenOffNowMinor',l.amount_minor,'currency',l.currency,'replayed',false);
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
REVOKE ALL ON FUNCTION public.rab_charge_position(public.rent_buddy_booking_payments),public.rab_payout_position(uuid,text,uuid),public.rab_payout_balance(uuid,text,uuid),public.rab_payout_credits(),
 public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb),public.rab_commit_payment(uuid,jsonb,jsonb,jsonb),public.rab_payment_books(uuid),public.rab_loss_share(public.rent_buddy_booking_payments),
 public.rab_loss_findings(),public.rab_book_decision(uuid,uuid,uuid,text,bigint),public.rab_portava_account(text,text,text),public.rab_buddy_debt(uuid,text),public.rab_take_back(uuid,uuid,text,text,jsonb),
 public.rab_write_off_debt(uuid,uuid,text,bigint,bigint,text),public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb),public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_charge_position(public.rent_buddy_booking_payments),public.rab_payout_position(uuid,text,uuid),public.rab_payout_balance(uuid,text,uuid),public.rab_payout_credits(),
 public.rab_commit_payment(uuid,jsonb,jsonb,jsonb),public.rab_buddy_debt(uuid,text),public.rab_write_off_debt(uuid,uuid,text,bigint,bigint,text),
 public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb),public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text) TO service_role;

DO $post$
DECLARE f regprocedure; api text;
BEGIN
 FOREACH f IN ARRAY ARRAY['public.rab_commit_payment(uuid,jsonb,jsonb,jsonb)','public.rab_write_off_debt(uuid,uuid,text,bigint,bigint,text)','public.rab_buddy_debt(uuid,text)',
   'public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb)','public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text)']::regprocedure[] LOOP
  FOREACH api IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_function_privilege(api,f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): % can call %.',api,f; END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb)','public.rab_take_back(uuid,uuid,text,text,jsonb)','public.rab_book_decision(uuid,uuid,uuid,text,bigint)']::regprocedure[] LOOP
  IF has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): service_role can call % without a decision.',f; END IF;
 END LOOP;
 FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF has_table_privilege(api,'public.rab_finance_decisions','INSERT') OR has_table_privilege(api,'public.rab_finance_decisions','UPDATE') OR has_table_privilege(api,'public.rab_finance_decisions','DELETE')
    OR has_table_privilege(api,'public.rab_finance_decisions','TRUNCATE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): % can write a Finance decision.',api; END IF;
 END LOOP;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.rab_finance_decisions'::regclass) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): Finance decisions have no row security.'; END IF;
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgname='rfd_append_only' AND tgenabled='O') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4393): a Finance decision can be changed.'; END IF;
END $post$;
COMMIT;
