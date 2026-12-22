-- Post-batch rehearsal only. The caller supplies a transaction and rolls it back.
-- Preserve the 4393 signature, invoker rights, search path and grants. Refuse to
-- replace a later Finance implementation with the archived 4393 definition.
DO $check$
BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb)'::regprocedure)
    IS DISTINCT FROM '6189ed753838c55adb547deded9336ce' THEN
  RAISE EXCEPTION 'unexpected_payment_writer_revision';
 END IF;
END;
$check$;

CREATE OR REPLACE FUNCTION public.rab_write_payment(p_payment uuid,p_held jsonb,p_row jsonb,p_reverse text,p_postings jsonb) RETURNS jsonb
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

 -- A BEFORE UPDATE trigger can suppress a row. Check the result of either UPDATE
 -- before looking up a reversal or touching any journal account.
 IF NOT FOUND THEN
  RAISE EXCEPTION 'payment_update_not_applied' USING ERRCODE='P0001';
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
