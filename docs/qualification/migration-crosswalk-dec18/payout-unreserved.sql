-- Keep clock compatibility observable independently of 4386's USD debt fixture.
-- Use a different currency for this synthetic party. All changes roll back.
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at)
VALUES ('00000000-0000-4000-bc00-000000000010','00000000-0000-4000-bb00-000000000001','fixture','2026-06','EUR',500,'planned','cw-payout-10','cw',now()-interval '4 days',now()-interval '4 days');
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at='2026-12-15' WHERE id='00000000-0000-4000-bc00-000000000010' AND state='planned' AND failure_code IS NULL;
SET LOCAL session_replication_role = replica;
UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=first_dispatch_attempted_at-interval '3 days' WHERE id='00000000-0000-4000-bc00-000000000010';
SET LOCAL session_replication_role = origin;
SELECT public.claim_rent_buddy_payout_dispatch('00000000-0000-4000-bc00-000000000010','2026-12-15');
SELECT updated_at>now()-interval '1 hour',first_dispatch_attempted_at>now()-interval '1 hour' FROM public.rent_buddy_monthly_payouts WHERE id='00000000-0000-4000-bc00-000000000010';
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at,first_dispatch_attempted_at)
VALUES ('00000000-0000-4000-bc00-000000000011','00000000-0000-4000-bb00-000000000001','fixture','2026-05','GBP',500,'planned','cw-payout-11','cw',now()-interval '4 days',now()-interval '3 days',now()-interval '3 days');
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now() WHERE id='00000000-0000-4000-bc00-000000000011' AND state='planned' AND failure_code IS NULL RETURNING 'marked, so it is sent again';
