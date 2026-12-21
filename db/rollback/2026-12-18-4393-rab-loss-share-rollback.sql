-- Undo 4393. Drain the API workers that came with it first, and deploy the ones from before it afterwards: every payment
-- write of the new ones goes through rab_commit_payment, so in between they answer 503 and the provider sends again.
-- Refused once a share is booked or Finance has decided anything, because only 4393 can read or explain either.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.rent_buddy_booking_payments,public.rent_buddy_payment_refunds,public.rab_finance_decisions IN ACCESS EXCLUSIVE MODE;
DO $rollback$
DECLARE definition text; pair text[];
BEGIN
 IF EXISTS(SELECT FROM public.rab_finance_decisions) THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4393): a Finance decision is on record.'; END IF;
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE loss_adjustment_minor<>0)
   OR EXISTS(SELECT FROM public.payment_transactions WHERE scope='rab_payments' AND idempotency_key LIKE 'rabpay:%:lossshare:%') THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4393): a share of a lost dispute is booked.';
 END IF;
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL jsonb_each(p.disputes) x(k,v) WHERE v#>>'{reconcile,reason}'='unreadable') THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4393): a dispute that could not be read in full is held.';
 END IF;
 -- 4394's switch, guard and findings read functions that go here.
 IF to_regprocedure('public.rab_payout_findings()') IS NOT NULL THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4393): 4394 is in place and goes back first.'; END IF;
 -- 4347's two reads and 4344's two, as they defined them, and the journal's floor as 4386 left it.
 FOREACH pair SLICE 1 IN ARRAY ARRAY[
  ['public.trail_fare_losses(uuid)','WHEN EXISTS(SELECT FROM public.rab_finance_decisions w WHERE w.fare_key=j.key) THEN ''written_off''
   WHEN j.fits IS NOT TRUE THEN ''fare_differs''','WHEN j.fits IS NOT TRUE THEN ''fare_differs'''],
  ['public.trail_unposted_fare_losses(text,integer)','h.status NOT IN (''owed'',''posted'',''written_off'')','h.status NOT IN (''owed'',''posted'')'],
  ['public.rab_chargeback_fence()','  IF public.rab_standing_chargeback(m[1]::uuid, m[2]) <> NEW.idempotency_key THEN
    RAISE EXCEPTION ''ptx_rab_chargeback_fence: this dispute has a chargeback that still stands (4393)'' USING ERRCODE = ''RB409'';
  END IF;
',''],
  ['public.rab_chargeback_fence()',':lost(?::[0-9]{1,15})?$',':lost$'],['public.rab_booked_losses()',':lost(?::[0-9]{1,15})?$',':lost$'],
  ['public.payment_post_transaction(jsonb)','
                  AND NOT (a.account_type=''user_payable'' AND public.rab_may_owe(v_scope,v_kind,v_key,a.owner_id,v_currency,d.delta_minor))','']] LOOP
  definition:=pg_get_functiondef(pair[1]::regprocedure);
  IF array_length(string_to_array(definition,pair[2]),1)<>2 THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4393): % is not the function 4393 left.',pair[1]; END IF;
  EXECUTE replace(definition,pair[2],pair[3]);
 END LOOP;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4393_rab_loss_share.sql';
 END IF;
END $rollback$;

-- 4344's rule for one report, as it defined it.
CREATE OR REPLACE FUNCTION public.rab_dispute_facts_ok(f jsonb, held boolean) RETURNS boolean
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
-- 4386's balance, credits and index, as it defined them.
CREATE OR REPLACE FUNCTION public.rab_payout_balance(p_party uuid,p_currency text,p_exclude uuid DEFAULT NULL)
RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 WITH committed AS (
   SELECT id,amount_minor FROM public.rent_buddy_monthly_payouts
   WHERE recipient_party_id=p_party AND currency=p_currency AND id IS DISTINCT FROM p_exclude
     AND (state IN ('requested','pending','in_transit','paid') OR (state='planned' AND failure_code='no_answer_recorded'))
 ), earnings AS (
   SELECT p.payout_id,
     p.amount_captured_minor-p.platform_fee_collected_minor-p.amount_refunded_minor+p.platform_fee_refunded_minor
     - CASE WHEN p.settlement#>>'{providerFee,paidBy}'='recipient' AND p.settlement#>>'{providerFee,amount,currency}'=p_currency
            THEN (p.settlement#>>'{providerFee,amount,amountMinor}')::bigint ELSE 0 END
     - coalesce(d.lost,0) AS net, coalesce(d.held,0) AS held, d.contradiction
   FROM public.rent_buddy_booking_payments p
   CROSS JOIN LATERAL (
     SELECT bool_or(v->'reconcile'->>'reason' IS NOT NULL) contradiction,
       sum((v->'accepted'->>'amountMinor')::bigint) FILTER (WHERE v->'accepted'->>'state'='lost') lost,
       sum((v->'accepted'->>'amountMinor')::bigint) FILTER (WHERE v->'accepted'->>'state' IN ('needs_response','under_review')) held
     FROM jsonb_each(p.disputes) x(k,v)
   ) d
   WHERE p.recipient_party_id=p_party AND p.currency=p_currency
     AND (p.state='reversed' OR p.payout_id IS NOT NULL)
     AND (p.state='reversed' OR p.payout_id IN (SELECT id FROM committed))
 )
 SELECT (coalesce(sum(CASE WHEN payout_id IN (SELECT id FROM committed)
   AND NOT coalesce(contradiction,false) THEN greatest(net-held,least(net,0)) ELSE least(net,0) END),0)
   - coalesce((SELECT sum(amount_minor) FROM committed),0))::bigint FROM earnings
$$;
CREATE OR REPLACE FUNCTION public.rab_payout_credits() RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 WITH destinations AS MATERIALIZED (
   SELECT DISTINCT ON (recipient_party_id,currency) recipient_party_id,currency,recipient_ref,provider
     FROM public.rent_buddy_monthly_payouts
    WHERE state IN ('requested','pending','in_transit','paid') OR (state='planned' AND failure_code='no_answer_recorded')
    ORDER BY recipient_party_id,currency,created_at DESC,id
 )
 SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM destinations d
 WHERE public.rab_payout_balance(d.recipient_party_id,d.currency,NULL)>0
$$;
DROP INDEX public.rbbp_party_currency;
CREATE INDEX rbbp_party_currency ON public.rent_buddy_booking_payments(recipient_party_id,currency)
 WHERE payout_id IS NOT NULL OR state='reversed';

-- 4392's, as it left it.
CREATE OR REPLACE FUNCTION public.rab_rescue_finance_state(b public.rent_buddy_bookings)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state IN ('disputed','reversed')) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id
      WHERE p.booking_id=b.id AND p.state<>'refunded' AND r.state IN ('requested','pending','succeeded')) THEN 'requested'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND
      (provider_cancel_owed OR state NOT IN ('canceled','failed','refunded') OR state='failed' AND amount_captured_minor=0
        AND intent_ref IS NOT NULL AND intent_state IS DISTINCT FROM 'canceled')) THEN 'reconcile'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state='refunded') THEN 'refunded'
    WHEN b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(SELECT FROM public.rab_cash_reports WHERE booking_id=b.id) THEN 'cash_review'
    ELSE 'released' END
$$;

DROP TRIGGER rbprf_not_repeated_guard ON public.rent_buddy_payment_refunds;
DROP TRIGGER ptx_rab_finance_fence ON public.payment_transactions;
DROP FUNCTION public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid),public.rab_refund_covered(uuid,text,bigint,boolean),public.rab_journal_payable(uuid,text,uuid),
 public.rab_refund_not_repeated_guard(),public.rab_write_off_fare_loss(uuid,uuid,text,bigint,text),public.rab_settle_dispute(uuid,uuid,text,text,jsonb,jsonb,bigint,jsonb,jsonb),
 public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text),public.rab_take_back(uuid,uuid,text,uuid,text,jsonb),public.rab_buddy_debt(uuid,text),
 public.rab_charge_shortfalls(uuid,text),public.rab_standing_chargeback(uuid,text),public.rab_may_owe(text,text,text,uuid,text,bigint),
 public.rab_portava_account(text,text,text),public.rab_book_decision(uuid,uuid,uuid,text,bigint),public.rab_loss_findings(),
 public.rab_loss_share(public.rent_buddy_booking_payments),public.rab_payment_books(uuid),public.rab_commit_payment(uuid,jsonb,jsonb,jsonb),
 public.rab_write_payment(uuid,jsonb,jsonb,text,jsonb),public.rab_payout_position(uuid,text,uuid),public.rab_write_offs(uuid,text,uuid),public.rab_sent_payouts(uuid,text,uuid),public.rab_credit_payouts(uuid,text),public.rab_charge_position(public.rent_buddy_booking_payments),
 public.rab_paid_twice(public.rent_buddy_booking_payments,uuid,uuid),public.rab_loss_borne(public.rent_buddy_booking_payments,text[]),public.rab_charge_steps(uuid),public.rab_refunded_low(public.rent_buddy_booking_payments,timestamptz,bigint,bigint),
 public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint),public.rab_paid_for(public.rent_buddy_booking_payments,uuid),public.rab_finance_posting_fence(),
 public.rab_refund_owed(public.rent_buddy_booking_payments),public.rab_refund_position(public.rent_buddy_booking_payments),public.rab_refund_attempts(uuid);
ALTER TABLE public.rent_buddy_payment_refunds DROP CONSTRAINT rbprf_given_up,DROP COLUMN given_up_by_hand_minor,DROP COLUMN paid_outside_minor,DROP COLUMN given_up_minor,DROP COLUMN not_repeated_by;
DROP TABLE public.rab_finance_decisions;
ALTER TABLE public.rent_buddy_booking_payments DROP CONSTRAINT rbbp_loss_adjustment, DROP COLUMN loss_adjustment_minor;
COMMIT;
