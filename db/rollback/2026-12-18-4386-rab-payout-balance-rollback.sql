-- Drain payout workers first. Never discard a resolution or a new plan's basis.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.rent_buddy_monthly_payouts IN ACCESS EXCLUSIVE MODE;
DO $rollback$
DECLARE
 definition text := pg_get_functiondef('public.payment_post_transaction(jsonb)'::regprocedure);
 addition text := $exception$
                  AND NOT (v_kind='payout' AND v_scope='rab_payments' AND a.account_type='user_payable'
                    AND EXISTS (
                      SELECT FROM public.rent_buddy_monthly_payouts rab_confirmed_payout
                       WHERE rab_confirmed_payout.state='paid' AND rab_confirmed_payout.payout_ref IS NOT NULL
                         AND rab_confirmed_payout.recipient_party_id=a.owner_id
                         AND rab_confirmed_payout.currency=v_currency AND rab_confirmed_payout.amount_minor=-d.delta_minor
                         AND v_key='rabpayout:'||rab_confirmed_payout.id::text||':paid'))
$exception$;
BEGIN
 IF to_regclass('public.rab_payout_reconciliations') IS NOT NULL THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4386): roll back 4394 first';
 END IF;
 IF to_regclass('public.rab_finance_decisions') IS NOT NULL THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4386): roll back 4393 first';
 END IF;
 IF EXISTS (SELECT FROM public.rent_buddy_monthly_payouts
   WHERE resolution IS NOT NULL OR gross_minor IS NOT NULL OR adjustment_minor<>0 OR minimum_minor IS NOT NULL
      OR failure_code='no_answer_recorded') THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4386): payout history or unanswered dispatch requires 4386';
 END IF;
 IF array_length(string_to_array(definition,addition),1) <> 2 THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4386): unexpected payment posting guard';
 END IF;
 EXECUTE replace(definition,addition,'');
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
   DELETE FROM public.schema_migration_ledger WHERE filename='4386_rab_payout_balance.sql';
 END IF;
END $rollback$;
DROP TRIGGER rab_dispatch_guard ON public.rent_buddy_monthly_payouts;
DROP FUNCTION public.rab_dispatch_guard(),public.rab_payout_credits(),public.rab_payout_balance(uuid,text,uuid);
DROP INDEX public.rbmp_party_currency,public.rbbp_party_currency;
ALTER TABLE public.rent_buddy_monthly_payouts DROP COLUMN resolution, DROP COLUMN gross_minor,
 DROP COLUMN minimum_minor, DROP COLUMN adjustment_minor;
COMMIT;
