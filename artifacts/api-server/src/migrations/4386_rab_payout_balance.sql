-- The chargeback already debits user_payable. Reserve only the difference
-- between earned and dispatched money, including uncertain dispatches.
BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE public.rent_buddy_monthly_payouts
 ADD COLUMN gross_minor bigint,
 ADD COLUMN adjustment_minor bigint NOT NULL DEFAULT 0,
 ADD COLUMN minimum_minor bigint,
 ADD COLUMN resolution jsonb;

CREATE INDEX rbmp_party_currency ON public.rent_buddy_monthly_payouts(recipient_party_id,currency,created_at DESC);
CREATE INDEX rbbp_party_currency ON public.rent_buddy_booking_payments(recipient_party_id,currency)
 WHERE payout_id IS NOT NULL OR state='reversed';

CREATE FUNCTION public.rab_payout_balance(p_party uuid,p_currency text,p_exclude uuid DEFAULT NULL)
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

-- Serialize claims against the same balance, including two different months.
CREATE FUNCTION public.rab_dispatch_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.resolution IS NOT NULL AND OLD.resolution IS NULL AND
    (OLD.state <> 'planned' OR OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' OR OLD.payout_ref IS NOT NULL
     OR NEW.state NOT IN ('paid','failed') OR NEW.resolution->>'outcome' IS DISTINCT FROM NEW.state
     OR NEW.payout_ref IS NULL OR NEW.resolution->>'reference' IS DISTINCT FROM NEW.payout_ref
     OR coalesce(length(trim(NEW.resolution->>'reason')),0) NOT BETWEEN 5 AND 2000
     OR coalesce(length(NEW.resolution->>'actor'),0)=0 OR NEW.resolution->>'at' IS NULL) THEN
   RAISE EXCEPTION 'invalid payout resolution';
 END IF;
 IF OLD.resolution IS NOT NULL AND NEW.resolution IS DISTINCT FROM OLD.resolution THEN
   RAISE EXCEPTION 'payout resolution is immutable';
 END IF;
 IF NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
   IF NEW.adjustment_minor <> public.rab_payout_balance(NEW.recipient_party_id,NEW.currency,NEW.id) THEN
     RAISE EXCEPTION 'payout balance changed';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_dispatch_guard BEFORE UPDATE ON public.rent_buddy_monthly_payouts
 FOR EACH ROW EXECUTE FUNCTION public.rab_dispatch_guard();
REVOKE ALL ON FUNCTION public.rab_payout_balance(uuid,text,uuid),public.rab_dispatch_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_payout_balance(uuid,text,uuid) TO service_role;

-- A verified payout already left the bank. Permit only its exact payable
-- debit through the floor. Other payouts, refunds and reversals keep 3822.
DO $migration$
DECLARE
 definition text := pg_get_functiondef('public.payment_post_transaction(jsonb)'::regprocedure);
 guard text := 'WHEN r.floor_enforced AND NOT (v_kind = ANY (r.overdraft_kinds))';
BEGIN
 IF array_length(string_to_array(definition,guard),1) <> 2 OR position('rab_confirmed_payout' in definition)>0 THEN
   RAISE EXCEPTION 'unexpected payment posting guard';
 END IF;
 EXECUTE replace(definition,guard,guard || $exception$
                  AND NOT (v_kind='payout' AND v_scope='rab_payments' AND a.account_type='user_payable'
                    AND EXISTS (
                      SELECT FROM public.rent_buddy_monthly_payouts rab_confirmed_payout
                       WHERE rab_confirmed_payout.state='paid' AND rab_confirmed_payout.payout_ref IS NOT NULL
                         AND rab_confirmed_payout.recipient_party_id=a.owner_id
                         AND rab_confirmed_payout.currency=v_currency AND rab_confirmed_payout.amount_minor=-d.delta_minor
                         AND v_key='rabpayout:'||rab_confirmed_payout.id::text||':paid'))
$exception$);
END $migration$;

-- One destination per party and currency. Recheck eligibility and balance
-- before planning and again under the dispatch lock.
CREATE FUNCTION public.rab_payout_credits() RETURNS jsonb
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
REVOKE ALL ON FUNCTION public.rab_payout_credits() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_payout_credits() TO service_role;
COMMIT;
