-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a disposable database.
-- Finance's decision about a booking that was paid twice (Chat 02; owner, 2026-12-22). It needs 4392 to 4394 and nothing
-- else, and is applied before bookingSupplementaryCaptureProposal.sql (Chat 01), which reads rab_finance_duplicate_decision.
--
--   * A second payment holds the booking until Finance has decided about that very payment. A refund alone never settles it.
--   * A decision says that one payment counts for nothing: it was one too many (`duplicate_returned`), or another one takes
--     its place (`duplicate_replacement`). All of its money has to be gone, by refunds, by confirmed transfers and by the lost disputes it names.
--   * It stands only while that stays so. Nothing is written when it ends, and it is never made valid again by hand:
--     the same question is asked every time (rab_duplicate_decision_stands; duplicateDecisions.ts is the same rule).
--   * The payment that pays for the booking is never "one too many" beside a mere second payment. That one takes its place, or
--     nothing would be left that the booking was paid with.
--   * A refund that failed and was paid by bank transfer counts as a refund once Finance has confirmed that transfer, with the
--     bank's reference (owner, 2026-12-22). What the refund would have taken from the Buddy is kept back then.
--   * What the Buddy owes for a payment that counts for nothing is not written off while the other one may still pay for it.
--     Where it had been written off before, that is taken back in the same step, up to what the other one brings (owner, 2026-12-22).
--   * Nobody decides about a booking of their own.
--   * A lost dispute that is won after all gives the Buddy nothing by itself once the other payment has been paid out.
--   * Both payments, their class and every earlier decision stay as they are.
--
-- Order: deploy the servers that know of confirmed transfers (deps.transfers) first and then run this file, or keep payouts off in
-- between. A server without them plans a payment whose transfer is not confirmed again and again, together with the Buddy's other
-- bookings. The database refuses that payout each time, so nothing is paid wrongly, but the other bookings are not paid either.
BEGIN;
SET LOCAL lock_timeout='5s';

DO $pre$
BEGIN
 IF to_regclass('public.rab_finance_decisions') IS NULL OR to_regprocedure('public.rab_write_offs(uuid,text,uuid)') IS NULL
   OR to_regprocedure('public.rab_finance_operator(uuid)') IS NULL OR to_regclass('public.rab_payout_reconciliations') IS NULL THEN RAISE EXCEPTION 'duplicate_decisions_prerequisite_missing'; END IF;
END $pre$;

-- ── The record ───────────────────────────────────────────────────────────────
-- Finance keeps one history, so these are two more kinds of decision in 4393's table. `payment_id` is the payment that the
-- decision is about: the one too many, or the one that stays. `replaces_id` is the one whose place that takes.
-- evidence.lost: the lost disputes it relies on, each with its amount and the time of the report. Empty when refunds cover it.
ALTER TABLE public.rab_finance_decisions
 ADD COLUMN replaces_id uuid REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 DROP CONSTRAINT rab_finance_decisions_kind_check,
 DROP CONSTRAINT rfd_subject,
 DROP CONSTRAINT rfd_refund,
 ADD CONSTRAINT rfd_refund CHECK((kind IN ('refund_not_repeated','transfer_confirmed','transfer_taken_back','refund_open_again','refund_made_after_all'))=(refund_id IS NOT NULL)),
 ADD CONSTRAINT rab_finance_decisions_kind_check CHECK(kind IN ('dispute_settled','debt_written_off','write_off_taken_back','fare_loss_written_off','refund_not_repeated','duplicate_returned','duplicate_replacement','transfer_confirmed','transfer_taken_back','refund_open_again','refund_made_after_all')),
 ADD CONSTRAINT rfd_subject CHECK(CASE kind
  WHEN 'refund_not_repeated' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0
  WHEN 'dispute_settled' THEN payment_id IS NOT NULL AND dispute_ref IS NOT NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor>=0
  WHEN 'debt_written_off' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor>0
  WHEN 'write_off_taken_back' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor<0
  WHEN 'fare_loss_written_off' THEN payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NOT NULL AND amount_minor>0
  WHEN 'transfer_confirmed' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0
   AND coalesce(evidence->>'amountMinor' ~ '^[1-9][0-9]{0,14}$' AND length(evidence->>'reference')>=4 AND evidence ? 'paidOn',false)
  WHEN 'transfer_taken_back' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0 AND coalesce(evidence->>'confirmation'<>'',false)
  WHEN 'refund_open_again' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0 AND coalesce(evidence->>'closedBy'<>'',false)
  WHEN 'refund_made_after_all' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0 AND coalesce(evidence->>'closedBy'<>'' AND evidence->>'twiceMinor' ~ '^(0|[1-9][0-9]{0,14})$',false)
  ELSE payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0 AND coalesce(jsonb_typeof(evidence->'lost')='array',false) END),
 ADD CONSTRAINT rfd_replaces CHECK((kind='duplicate_replacement')=(replaces_id IS NOT NULL) AND (replaces_id IS NULL OR replaces_id<>payment_id));
CREATE INDEX rfd_duplicate ON public.rab_finance_decisions(payment_id) WHERE kind IN ('duplicate_returned','duplicate_replacement');
CREATE INDEX rfd_replaced ON public.rab_finance_decisions(replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX rfd_transfer ON public.rab_finance_decisions(payment_id) WHERE kind IN ('transfer_confirmed','transfer_taken_back');
CREATE UNIQUE INDEX rfd_transfer_back_once ON public.rab_finance_decisions((evidence->>'confirmation')) WHERE kind='transfer_taken_back';
CREATE UNIQUE INDEX rfd_open_again_once ON public.rab_finance_decisions((evidence->>'closedBy')) WHERE kind IN ('refund_open_again','refund_made_after_all');
COMMENT ON COLUMN public.rab_finance_decisions.replaces_id IS
 'For duplicate_replacement: the payment of the same booking whose place payment_id takes. All of its money had gone back.';

-- ── Money that the traveller got outside the provider ────────────────────────
-- A refund failed at the bank, and Finance paid the traveller by bank transfer. 4393 keeps how much (`paid_outside_minor`), as
-- somebody entered it. It counts as a refund once Finance has confirmed the transfer, with the bank's reference and its day.
-- Until then it counts for nothing in this file, and no refund sends it again either (4393). Each confirmation is a decision of
-- its own. So is taking one back, because the transfer came back or was entered wrongly: what relied on it ends with it.
-- Should the provider report after all that the refund itself went through, that refund counts and the transfer does not. The
-- report says so until Finance has looked at it (rab_settle_made_refund). A confirmation belongs to the entry it was made for: it
-- is over once Finance opened the refund again or settled it so, and that transfer can then be confirmed for another refund.
CREATE FUNCTION public.rab_transfers(p_payment uuid) RETURNS TABLE(id uuid,refund_id uuid,amount_minor bigint,reference text,paid_on text,refund_failed boolean,stands boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT d.id,d.refund_id,(d.evidence->>'amountMinor')::bigint,d.evidence->>'reference',d.evidence->>'paidOn',r.state IN ('failed','canceled'),
   r.state IN ('failed','canceled') AND r.not_repeated_by IS NOT NULL AND NOT EXISTS(SELECT FROM public.rab_finance_decisions t WHERE t.kind='transfer_taken_back' AND t.evidence->>'confirmation'=d.id::text)
  FROM public.rab_finance_decisions d JOIN public.rent_buddy_payment_refunds r ON r.id=d.refund_id WHERE d.payment_id=p_payment AND d.kind='transfer_confirmed'
   AND NOT EXISTS(SELECT FROM public.rab_finance_decisions e WHERE e.refund_id=d.refund_id AND e.kind IN ('refund_open_again','refund_made_after_all') AND (e.recorded_at,e.id)>(d.recorded_at,d.id))
$$;
-- The decision that ended this confirmation, or null while it is on record as one: it was taken back, or its entry is over.
CREATE FUNCTION public.rab_transfer_ended(d public.rab_finance_decisions) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT e.id FROM public.rab_finance_decisions e WHERE e.kind='transfer_taken_back' AND e.evidence->>'confirmation'=d.id::text
  OR e.kind IN ('refund_open_again','refund_made_after_all') AND e.refund_id=d.refund_id AND (e.recorded_at,e.id)>(d.recorded_at,d.id) ORDER BY e.recorded_at DESC,e.id DESC LIMIT 1
$$;
-- The decision that ended the last closing of this refund, or null: nobody closed it, or it was never opened again. Whoever
-- closes it once more names that decision, so that a command which is only repeated does not undo it.
CREATE FUNCTION public.rab_refund_opened_by(p_refund uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT e.id FROM public.rab_finance_decisions e WHERE e.refund_id=p_refund AND e.kind IN ('refund_open_again','refund_made_after_all') ORDER BY e.recorded_at DESC,e.id DESC LIMIT 1
$$;
-- Whose transfer is it? Each refund that counts this reference now: by a confirmation that is on record, or because the refund was
-- made after all and its settlement names the transfer. The later refund has it (`at`).
CREATE FUNCTION public.rab_transfer_claims(p_reference text) RETURNS TABLE(refund_id uuid,minor bigint,at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH named AS (SELECT d.*,CASE WHEN d.kind='transfer_confirmed' THEN d.evidence->>'amountMinor' ELSE d.evidence->'transfers'->>p_reference END::bigint AS minor FROM public.rab_finance_decisions d
   WHERE d.kind='transfer_confirmed' AND d.evidence->>'reference'=p_reference OR d.kind='refund_made_after_all' AND d.evidence->'transfers' ? p_reference)
 SELECT n.refund_id,max(n.minor),coalesce((SELECT max(c.recorded_at) FROM named c WHERE c.refund_id=n.refund_id AND c.kind='transfer_confirmed'),(SELECT min(c.recorded_at) FROM named c WHERE c.refund_id=n.refund_id)) FROM named n
  WHERE CASE n.kind WHEN 'transfer_confirmed' THEN NOT EXISTS(SELECT FROM public.rab_finance_decisions e WHERE e.kind='transfer_taken_back' AND e.evidence->>'confirmation'=n.id::text OR e.kind IN ('refund_open_again','refund_made_after_all') AND e.refund_id=n.refund_id AND (e.recorded_at,e.id)>(n.recorded_at,n.id))
   ELSE NOT EXISTS(SELECT FROM public.rab_finance_decisions e WHERE e.kind IN ('refund_not_repeated','refund_open_again','refund_made_after_all') AND e.refund_id=n.refund_id AND (e.recorded_at,e.id)>(n.recorded_at,n.id)) END
  GROUP BY 1
$$;
-- The bookings whose travellers had this transfer twice, at some time: what they have changes when it counts for another refund.
CREATE FUNCTION public.rab_transfer_bookings(p_reference text) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT DISTINCT q.booking_id FROM public.rab_finance_decisions d JOIN public.rent_buddy_booking_payments q ON q.id=d.payment_id WHERE d.kind='refund_made_after_all' AND d.evidence->'transfers' ? p_reference
$$;
-- How much of these transfers of a refund, by their references, counts for another refund since. When it went on from there to a
-- third one, what was returned in between is not back here: the largest of them says how much left this refund.
CREATE FUNCTION public.rab_transfers_moved(p_refund uuid,p_transfers jsonb) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT coalesce(sum(least(t.minor::bigint,o.minor)),0)::bigint FROM jsonb_each_text(p_transfers) t(reference,minor)
  CROSS JOIN LATERAL (SELECT c.minor FROM public.rab_transfer_claims(t.reference) c WHERE c.refund_id<>p_refund AND c.at>(SELECT m.at FROM public.rab_transfer_claims(t.reference) m WHERE m.refund_id=p_refund) ORDER BY c.minor DESC LIMIT 1) o
$$;
-- The provider had made a refund after all, and Finance found that the traveller has that money by bank transfer as well
-- (`twiceMinor`). It counts as given back already: a later refund sends only what is missing then (owner, 2026-12-23: "Only the
-- missing $22.00"). It is not the Buddy's: what comes off their earnings follows the refunds, and Portava bears this. When the
-- traveller returns it, Finance settles the refund once more with what they still have (rab_settle_made_refund).
-- `failed`: the refund failed again after that. So the traveller has it by that transfer now, and nobody sends that refund once
-- more. It ends when Finance closes the refund again, with that transfer. Did the money come back, Finance opens the refund after
-- that. It is less by what its transfers count for on another refund since the settlement (`movedMinor`: what they did then).
-- And never more than was entered as paid outside, also when a transfer counts here in full again beside the one that replaced it.
CREATE FUNCTION public.rab_had_twice(p_payment uuid) RETURNS TABLE(refund_id uuid,request text,amount_minor bigint,failed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT x.id,x.request,x.minor,x.failed FROM (
  SELECT r.id,r.state IN ('failed','canceled') AS failed,regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$','') AS request,
    least((s.evidence->>'paidOutsideMinor')::bigint,(s.evidence->>'twiceMinor')::bigint+(s.evidence->>'movedMinor')::bigint-public.rab_transfers_moved(r.id,s.evidence->'transfers')) AS minor
   FROM public.rent_buddy_payment_refunds r CROSS JOIN LATERAL (SELECT d.kind,d.evidence FROM public.rab_finance_decisions d WHERE d.refund_id=r.id AND d.kind IN ('refund_not_repeated','refund_open_again','refund_made_after_all') ORDER BY d.recorded_at DESC,d.id DESC LIMIT 1) s
   WHERE r.booking_payment_id=p_payment AND s.kind='refund_made_after_all') x WHERE x.minor>0
$$;
-- What of it is beside refunds that stand.
CREATE FUNCTION public.rab_twice_standing(p_payment uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT coalesce(sum(t.amount_minor),0)::bigint FROM public.rab_had_twice(p_payment) t WHERE NOT t.failed
$$;
-- A refund of everything was sent smaller because the traveller had a part twice, or was thought to have it. Then that money went:
-- the traveller returned it, the refund beside it failed again, or its transfer counts for another one. The refund stays as small as
-- it was made, so somebody has to refund the rest, by an amount of its own. The first function names such refunds, the last one first.
-- One that support decided is for the amount it states. So is one that Finance closed because nothing of it was owed.
-- The second one says how much is missing: the payment, less all that went back or was decided to, that Finance gave up, that was
-- lost in a dispute, and that the traveller has twice.
-- The provider's total can include a refund that is still on its way, or not yet. So nothing is added for that: while one is, the
-- figure can be too high where somebody refunded by hand as well, and never too low.
CREATE FUNCTION public.rab_full_refunds(p_payment uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT a.id FROM public.rab_refund_attempts(p_payment) a WHERE a.idempotency_key~':full(:again:[0-9]{1,6})?$' AND a.idempotency_key!~':support_decision:full(:again:[0-9]{1,6})?$'
   AND NOT (a.state IN ('failed','canceled') AND a.not_repeated_by IS NOT NULL AND a.paid_outside_minor=0)
   AND EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind='refund_made_after_all' AND d.payment_id=p_payment) ORDER BY a.created_at DESC,a.id
$$;
CREATE FUNCTION public.rab_refund_short(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM public.rab_full_refunds(p.id)) THEN (
  SELECT greatest(0,p.amount_captured_minor-public.rab_twice_standing(p.id)-coalesce(sum(a.given_up_minor) FILTER(WHERE a.closed),0)
     -coalesce((SELECT sum((x.value#>>'{accepted,amountMinor}')::bigint) FROM jsonb_each(p.disputes) x WHERE x.value#>>'{accepted,state}'='lost'),0)
     -greatest(p.amount_refunded_minor,coalesce(sum(CASE WHEN a.closed THEN a.given_up_by_hand_minor ELSE a.minor END),0)))
   FROM (SELECT r.*,coalesce(r.amount_minor,p.amount_captured_minor) AS minor,r.state IN ('failed','canceled') AND r.not_repeated_by IS NOT NULL AS closed FROM public.rab_refund_attempts(p.id) r) a) ELSE 0 END::bigint
$$;
-- How much of this payment the traveller has back by confirmed transfers. Never null: 0 for none, and for no such payment. The
-- capture side asks this as well (Chat 01), from functions that run as their owner. Ask it every time: it is less once a
-- transfer was taken back.
CREATE FUNCTION public.rab_confirmed_outside(p_payment uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(sum(t.amount_minor) FILTER(WHERE t.stands),0)::bigint FROM public.rab_transfers(p_payment) t
$$;
-- And with what they have twice: for the question whether all of the payment is back with the traveller.
CREATE FUNCTION public.rab_all_outside(p_payment uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT public.rab_confirmed_outside(p_payment)+public.rab_twice_standing(p_payment)
$$;
-- For how much of what went back on this charge Portava's part of the fee goes back with it, and how much that is:
--   * every refund of ours that was made, also one that Finance had closed before (returnRefundFee);
--   * once the payout of this payment arrived, what somebody refunded by hand since (rab_refund_fees_owed, 4394, has the same sum);
--   * of a charge that was lost, all of it: what the loss owes includes it (returnLossFee).
CREATE FUNCTION public.rab_fee_basis(p public.rent_buddy_booking_payments) RETURNS TABLE(refunded_minor bigint,fee_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH ours AS (
  SELECT o.minor,n.fee_target_minor AS fee FROM (SELECT least(p.amount_refunded_minor,coalesce(sum(coalesce(r.amount_minor,p.amount_captured_minor)),0))::bigint AS minor FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id AND r.state='succeeded') o
   CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',o.minor))) n
 ), whole AS (
  SELECT n.fee_target_minor-CASE WHEN p.state='reversed' THEN 0 ELSE (
    SELECT greatest(0,least(greatest(0,m.fee_target_minor-w.fee),b.fee_target_minor)-greatest(0,l.fee_back_minor-w.fee))
     FROM public.rent_buddy_monthly_payouts o CROSS JOIN LATERAL (SELECT to_jsonb(o)->'refunds_counted'->p.id::text AS c,to_jsonb(o)->>'proof_needed' AS proof) k
      CROSS JOIN LATERAL (SELECT (k.c->>'refundedMinor')::bigint AS refunded,(k.c->>'feeReturnedMinor')::bigint AS fee) w
      CROSS JOIN LATERAL public.rab_refunded_low(p,(k.c->>'at')::timestamptz,w.refunded,w.fee) l
      CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',l.refunded_minor))) b
      CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',w.refunded))) m
     WHERE o.id=p.payout_id AND o.state='paid' AND k.proof IS NULL AND k.c<>'null') END AS fee FROM public.rab_loss_share(p) n
 )
 SELECT CASE WHEN whole.fee>ours.fee THEN p.amount_refunded_minor ELSE ours.minor END,greatest(ours.fee,whole.fee)::bigint FROM ours CROSS JOIN whole
$$;
-- What of this payment is not the Buddy's because of them. The money is still on their balance at the provider, and Portava paid
-- the traveller. So it is as much as a refund there would have taken from the Buddy, with Portava's part of the fee returned
-- where that is not back already (it stays with the Buddy when a refund fails), and Portava's share of a lost dispute as it
-- would be then.
CREATE FUNCTION public.rab_outside_kept(p public.rent_buddy_booking_payments,p_minor bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT coalesce((SELECT greatest(0,t.minor-fee.minor-(z.adjustment_minor-x.adjustment_minor))
  FROM (SELECT p_minor AS minor) t
   CROSS JOIN LATERAL public.rab_loss_share(p) x
   CROSS JOIN LATERAL jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',p.amount_refunded_minor+t.minor)) q
   CROSS JOIN LATERAL (SELECT greatest(0,b.fee_minor+o.fee_target_minor-n.fee_target_minor-greatest(b.fee_minor,p.platform_fee_refunded_minor)) AS minor
     FROM public.rab_fee_basis(p) b
      CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',b.refunded_minor))) n
      CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',b.refunded_minor+t.minor))) o) fee
   CROSS JOIN LATERAL jsonb_populate_record(q,jsonb_build_object('platform_fee_refunded_minor',p.platform_fee_refunded_minor+fee.minor)) s
   CROSS JOIN LATERAL public.rab_loss_share(s) z WHERE t.minor>0),0)::bigint
$$;
-- A transfer that was taken back is still owed to the traveller, so its part stays kept back until another one is confirmed, or
-- the refund is opened again: then 4393 holds it.
CREATE FUNCTION public.rab_transfer_held(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT public.rab_outside_kept(p,coalesce(sum(least(c.minor,coalesce(r.paid_outside_minor,0))),0)::bigint) FROM (SELECT x.refund_id,sum(x.amount_minor) AS minor FROM public.rab_transfers(p.id) x WHERE x.refund_failed GROUP BY 1) c
  JOIN public.rent_buddy_payment_refunds r ON r.id=c.refund_id
$$;
-- The confirmed transfers of a booking, for the server: the same rows as above, so that nobody counts them a second way. And
-- what the traveller has twice (`twice`), and what a refund of everything lacks because of that (`short`). Neither is such a transfer.
CREATE FUNCTION public.rab_booking_transfers(p_booking uuid) RETURNS TABLE(payment_id uuid,refund_id uuid,amount_minor bigint,twice boolean,short boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT p.id,x.refund_id,x.minor,x.twice,x.short FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL (
   SELECT t.id,t.refund_id,t.amount_minor AS minor,false AS twice,false AS short FROM public.rab_transfers(p.id) t WHERE t.stands UNION ALL SELECT h.refund_id,h.refund_id,h.amount_minor,true,false FROM public.rab_had_twice(p.id) h
   UNION ALL SELECT f.id,f.id,s.minor,false,true FROM (SELECT public.rab_refund_short(p) AS minor) s CROSS JOIN LATERAL (SELECT g AS id FROM public.rab_full_refunds(p.id) g LIMIT 1) f WHERE s.minor>0) x
  WHERE p.booking_id=p_booking ORDER BY p.id,x.short,x.twice,x.id
$$;
-- How much was entered as paid outside the provider for this failed refund and is not confirmed: the traveller may have nothing.
CREATE FUNCTION public.rab_transfer_open(r public.rent_buddy_payment_refunds) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN r.state IN ('failed','canceled') AND r.paid_outside_minor>0 THEN r.paid_outside_minor-coalesce((SELECT sum(t.amount_minor) FROM public.rab_transfers(r.booking_payment_id) t WHERE t.stands AND t.refund_id=r.id),0) ELSE 0 END::bigint
$$;
-- Until that is confirmed the Buddy is not paid for this payment (owner, 2026-12-22, asked whether the payout should wait for it:
-- "Yes, make it wait"). 4393 released the money with the entry. Finance ends the waiting: it confirms the transfer, or takes the
-- entry back (rab_reopen_refund), and then the payment waits for the refund as for any that is owed.
CREATE FUNCTION public.rab_transfer_waits(p_payment uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p_payment AND public.rab_transfer_open(r)>0)
$$;
-- A payment that was paid out before cannot wait. What came back to it since does: it is not paid out beside other bookings. That
-- is what the entry would take, and never more than what this payment has now beyond all that the Buddy was paid and charged for
-- it (`settled`, 4394, of every payout that left): so nothing is taken from other bookings before the transfer is confirmed.
-- One figure for each payment, which the balance, what a payout notes and the list of what the Buddy owes (4393) all count.
-- A payout from before 4394 does not say what it settled for whom. For a Buddy with one, what came back counts as not paid out yet
-- as far as there is anything to pay at all: it may be another booking's, and it is theirs once the transfer is settled. Where
-- another booking's debt uses that up, up to as much as that debt can be paid out before the transfer is confirmed.
CREATE FUNCTION public.rab_transfers_waiting(p_party uuid,p_currency text,p_exclude uuid) RETURNS TABLE(payment_id uuid,minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 WITH open AS MATERIALIZED (SELECT p.id FROM public.rent_buddy_booking_payments p WHERE p.recipient_party_id=p_party AND p.currency=p_currency AND p.payout_id IS NOT NULL AND public.rab_transfer_waits(p.id)),
  sent AS MATERIALIZED (SELECT s.id,s.amount_minor,CASE WHEN jsonb_typeof(to_jsonb(o)->'settled')='object' THEN to_jsonb(o)->'settled' END AS settled
    FROM public.rab_sent_payouts(p_party,p_currency,p_exclude) s JOIN public.rent_buddy_monthly_payouts o ON o.id=s.id WHERE EXISTS(SELECT FROM open)),
  off AS MATERIALIZED (SELECT x.payment_id AS id,sum(x.standing) AS standing FROM public.rab_write_offs(p_party,p_currency,p_exclude) x WHERE EXISTS(SELECT FROM open) GROUP BY 1),
  charge AS MATERIALIZED (SELECT p.id,p.payout_id IN (SELECT sent.id FROM sent) AS paid_out,CASE WHEN p.payout_id IN (SELECT sent.id FROM sent) THEN c.net_minor-c.held_minor ELSE least(c.net_minor,0) END-c.beyond_minor+coalesce((SELECT off.standing FROM off WHERE off.id=p.id),0) AS worth
    FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE EXISTS(SELECT FROM open) AND p.recipient_party_id=p_party AND p.currency=p_currency),
  has AS (SELECT p.id,least(greatest(0,public.rab_outside_kept(p,(SELECT sum(r.paid_outside_minor)::bigint FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id AND r.state IN ('failed','canceled')))-public.rab_transfer_held(p)),
     CASE WHEN n.known THEN greatest(0,c.worth-coalesce((SELECT sum((s.settled->>p.id::text)::bigint) FROM sent s),0)) END) AS minor,CASE WHEN NOT n.known THEN n.minor END AS most
    FROM open JOIN public.rent_buddy_booking_payments p ON p.id=open.id JOIN charge c ON c.id=p.id AND c.paid_out
     CROSS JOIN (SELECT (SELECT bool_and(s.settled IS NOT NULL) FROM sent s) AS known,greatest(0,(SELECT sum(x.worth) FROM charge x)-(SELECT sum(s.amount_minor) FROM sent s)) AS minor) n)
 SELECT h.id,(CASE WHEN h.most IS NULL THEN h.minor ELSE greatest(0,least(h.minor,h.most-(sum(h.minor) OVER (ORDER BY h.id)-h.minor))) END)::bigint FROM has h
$$;
-- All of them, also from before this file. Where the Buddy was already paid for the payment, nothing is asked back by itself:
-- what the transfer takes from them comes off their later payouts once Finance confirms it.
CREATE FUNCTION public.rab_unconfirmed_transfers() RETURNS TABLE(refund_id uuid,payment_id uuid,booking_id uuid,currency text,entered_minor bigint,confirmed_minor bigint,open_minor bigint,closed_by uuid,entered_at timestamptz,already_paid_out boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT r.id,p.id,p.booking_id,r.currency::text,r.paid_outside_minor,r.paid_outside_minor-o.minor,o.minor,r.not_repeated_by,(SELECT d.recorded_at FROM public.rab_finance_decisions d WHERE d.id=r.not_repeated_by),
   EXISTS(SELECT FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,NULL) s WHERE s.id=p.payout_id)
  FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
   CROSS JOIN LATERAL (SELECT public.rab_transfer_open(r) AS minor) o WHERE o.minor>0 ORDER BY 9,1
$$;
-- The payment as the rescue of its booking sees it: refunded, once transfers have brought back what the provider did not.
CREATE FUNCTION public.rab_with_transfers(p public.rent_buddy_booking_payments) RETURNS public.rent_buddy_booking_payments
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN p.state IN ('succeeded','partially_refunded') AND t.minor>0 AND p.amount_refunded_minor+t.minor>=p.amount_captured_minor
   THEN jsonb_populate_record(p,'{"state":"refunded"}') ELSE p END FROM (SELECT public.rab_all_outside(p.id) AS minor) t
$$;

-- ── Does it stand? ───────────────────────────────────────────────────────────
-- A refund of this charge is under way, owed, unclear or not booked yet: refundHold() in refundAttempts.ts is the same rule.
CREATE FUNCTION public.rab_refund_waits(p public.rent_buddy_booking_payments) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT o.owed_minor>0 OR o.unclear_minor>0 OR EXISTS(SELECT FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=p.id AND f.state IN ('requested','pending'))
  OR coalesce((SELECT greatest(sum(coalesce(f.amount_minor,p.amount_captured_minor)),max((f.last_snapshot->>'chargeRefundedMinor')::bigint)
     FILTER(WHERE NOT coalesce((p.last_snapshot->>'updatedAt')::timestamptz>coalesce(f.last_snapshot->>'chargeReadAt',f.last_snapshot->>'updatedAt')::timestamptz,false)))>p.amount_refunded_minor
    FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=p.id AND f.state='succeeded'),false)
 FROM public.rab_refund_position(p) o
$$;

-- All money of the payment that counts for nothing is gone, as the decision says: by refunds and confirmed transfers alone, or
-- together with the lost disputes it names, each of them still lost by the same report and for the same amount.
CREATE FUNCTION public.rab_duplicate_decision_stands(d public.rab_finance_decisions) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT d.kind IN ('duplicate_returned','duplicate_replacement') AND coalesce((
  SELECT NOT public.rab_refund_waits(g) AND CASE WHEN jsonb_array_length(d.evidence->'lost')=0 THEN g.amount_refunded_minor+public.rab_all_outside(g.id)>=g.amount_captured_minor
    ELSE NOT EXISTS(SELECT FROM jsonb_each(g.disputes) x WHERE x.value->'reconcile' IS DISTINCT FROM 'null'::jsonb)
     AND NOT EXISTS(SELECT FROM jsonb_array_elements(d.evidence->'lost') l CROSS JOIN LATERAL (SELECT g.disputes->(l->>'disputeRef')->'accepted' AS now) a
       WHERE NOT coalesce(a.now->>'state'='lost' AND (a.now->>'amountMinor')::bigint=(l->>'amountMinor')::bigint AND (a.now->>'updatedAt')::timestamptz=(l->>'updatedAt')::timestamptz,false))
     AND (SELECT count(*)=count(DISTINCT l->>'disputeRef') AND g.amount_refunded_minor+public.rab_all_outside(g.id)+sum((l->>'amountMinor')::bigint)>=g.amount_captured_minor FROM jsonb_array_elements(d.evidence->'lost') l) END
  FROM public.rent_buddy_booking_payments g WHERE g.id=coalesce(d.replaces_id,d.payment_id) AND g.amount_captured_minor>0
   AND (d.replaces_id IS NULL OR EXISTS(SELECT FROM public.rent_buddy_booking_payments o WHERE o.id=d.payment_id AND o.booking_id=g.booking_id AND o.amount_captured_minor>0))),false)
$$;

-- Finance decided that this payment was one too many, and that stands.
CREATE FUNCTION public.rab_duplicate_returned(p_payment uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind='duplicate_returned' AND d.payment_id=p_payment AND public.rab_duplicate_decision_stands(d))
$$;

-- Does this payment count for nothing?  undecided: Finance said nothing.  settled: yes.  reopened: Finance said so, and it is
-- not so, or not any more, so it has to look again. A replacement is over once the payment that took the place was returned
-- itself: then the payment it stood for counts again. And a decision that does not hold any more is over once Finance has
-- decided later that this very payment is the one that stays, and that holds.
CREATE FUNCTION public.rab_duplicate_standing(p_payment uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN bool_or(x.stands) THEN 'settled' WHEN bool_or(NOT EXISTS(SELECT FROM public.rab_finance_decisions n JOIN public.rent_buddy_booking_payments o ON o.id=n.payment_id
    WHERE o.booking_id=(SELECT g.booking_id FROM public.rent_buddy_booking_payments g WHERE g.id=p_payment) AND n.kind IN ('duplicate_returned','duplicate_replacement')
     AND (n.recorded_at,n.id)>(x.recorded_at,x.id) AND n.evidence->'stays'=jsonb_build_array(p_payment) AND public.rab_duplicate_decision_stands(n))) THEN 'reopened' ELSE 'undecided' END
  FROM (SELECT d.id,d.recorded_at,public.rab_duplicate_decision_stands(d) AS stands FROM public.rab_finance_decisions d
   WHERE d.kind='duplicate_returned' AND d.payment_id=p_payment OR d.kind='duplicate_replacement' AND d.replaces_id=p_payment AND NOT public.rab_duplicate_returned(d.payment_id)) x
$$;

-- What the capture side and the booking side may ask: what was decided about this payment, and still stands. Null otherwise.
-- A payment that was returned takes nobody's place any more, whatever was decided before that.
CREATE FUNCTION public.rab_finance_duplicate_decision(p_payment uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT jsonb_build_object('decision',d.id,'outcome',CASE d.kind WHEN 'duplicate_returned' THEN 'returned' ELSE 'replacement' END,'replaces',d.replaces_id)
  FROM public.rab_finance_decisions d WHERE d.payment_id=p_payment AND d.kind IN ('duplicate_returned','duplicate_replacement') AND public.rab_duplicate_decision_stands(d)
  ORDER BY d.kind='duplicate_returned' DESC,d.recorded_at DESC,d.id DESC LIMIT 1
$$;

-- ── Is a booking waiting for such a decision? ────────────────────────────────
-- What a payment pays for: the booking itself, or one further charge that the traveller agreed to. Null: nobody can say, so
-- it is not to stand beside another one. The class is Chat 01's (capture_class); while no payment has one, each pays for the booking.
CREATE FUNCTION public.rab_payment_slot(p public.rent_buddy_booking_payments) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN c.class IS NULL OR c.class IN ('original','supplementary') OR c.class='duplicate' AND public.rab_finance_duplicate_decision(p.id)->>'outcome'='replacement' THEN coalesce(c.charge,'booking') END
  FROM (SELECT to_jsonb(p)->>'capture_class' AS class,to_jsonb(p)->>'supplementary_charge_id' AS charge) c
$$;
-- Two payments took money, neither counts for nothing by Finance's decision, and they do not each pay for something else. Or
-- Finance decided about one, and has to decide again.
CREATE FUNCTION public.rab_second_payment_waits(p_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 WITH took AS MATERIALIZED (SELECT p.id,public.rab_payment_slot(p) AS slot,public.rab_duplicate_standing(p.id) AS standing FROM public.rent_buddy_booking_payments p
   WHERE p.booking_id=p_booking AND p.amount_captured_minor>0)
 SELECT EXISTS(SELECT FROM took WHERE standing='reopened') OR EXISTS(SELECT FROM took a JOIN took b ON a.id<b.id WHERE a.standing<>'settled' AND b.standing<>'settled' AND NOT coalesce(a.slot<>b.slot,false))
$$;

-- The capture side keeps its own record of a replacement, and lets no such payment into a payout without it. It answers with
-- the one on record when it is asked again. Null: it is on record, or that side is not installed. Otherwise why it refused.
CREATE FUNCTION public.rab_replacement_refused(p_payment uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE relation jsonb;
BEGIN
 IF to_regprocedure('public.rab_record_replacement(uuid)') IS NULL THEN RETURN NULL; END IF;
 EXECUTE 'SELECT public.rab_record_replacement($1)' INTO relation USING p_payment;
 RETURN CASE WHEN relation IS NULL OR relation ? 'refused' THEN coalesce(relation->>'refused','replacement_not_recorded') END;
END $$;

-- Is this person the traveller, the one who leads the group, or the Buddy of the booking? They do not decide about its money, also as an operator.
CREATE FUNCTION public.rab_own_booking(p_user uuid,p_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rent_buddy_bookings b LEFT JOIN public.rent_buddy_profiles y ON y.id=b.buddy_id WHERE b.id=p_booking AND p_user IN (b.traveler_id,b.group_lead_id,y.user_id))
$$;

-- ── Finance confirms a transfer ──────────────────────────────────────────────
-- The transfer that paid the traveller what the failed refund `p_refund` did not, or a part of it. Finance has closed that refund
-- before, with the amount that was paid outside the provider (rab_close_failed_refund). One transfer counts once: the same
-- reference again answers with the confirmation on record, and is refused for any other refund. Once that confirmation was ended,
-- it is confirmed again for the same refund only by naming the decision that ended it (`p_after`). Only the bank's own reference
-- belongs here, no account number and no name: this record is never deleted. Nothing is paid, refunded or booked.
CREATE FUNCTION public.rab_confirm_transfer(p_operator uuid,p_refund uuid,p_amount bigint,p_currency text,p_reference text,p_paid_on date,p_reason text,p_after uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE p public.rent_buddy_booking_payments; r public.rent_buddy_payment_refunds; ref text:=upper(regexp_replace(coalesce(p_reference,''),'\s+','','g')); known record; ended uuid; confirmed bigint; asked timestamptz; decision uuid; had bigint;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_refund IS NULL OR coalesce(p_amount,0) NOT BETWEEN 1 AND 999999999999999 OR p_paid_on IS NULL OR coalesce(p_currency,'')='' OR length(ref) NOT BETWEEN 4 AND 140 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT q.* INTO p FROM public.rent_buddy_booking_payments q JOIN public.rent_buddy_payment_refunds x ON x.booking_payment_id=q.id WHERE x.id=p_refund;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,p.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 -- The locks of rab_close_failed_refund and rab_resolve_duplicate, in their order. The reference comes last: another refund may name it just now.
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 PERFORM FROM public.rent_buddy_bookings WHERE id=p.booking_id FOR UPDATE;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p.id FOR UPDATE;
 PERFORM FROM public.rent_buddy_payment_refunds x WHERE x.booking_payment_id=p.id ORDER BY x.id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.rent_buddy_payment_refunds WHERE id=p_refund;
 IF (upper(p_currency),upper(p_currency)) IS DISTINCT FROM (upper(r.currency::text),upper(p.currency::text)) THEN RETURN jsonb_build_object('refused','currency_differs','currency',r.currency); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_transfer:'||ref,0));
 SELECT d.id,d.refund_id,(d.evidence->>'amountMinor')::bigint AS minor,d.evidence->>'paidOn' AS paid_on INTO known FROM public.rab_finance_decisions d
  WHERE d.kind='transfer_confirmed' AND d.evidence->>'reference'=ref AND public.rab_transfer_ended(d) IS NULL;
 SELECT coalesce(sum(t.amount_minor),0) INTO confirmed FROM public.rab_transfers(p.id) t WHERE t.stands AND t.refund_id=r.id;
 IF known.id IS NOT NULL THEN
  IF (known.refund_id,known.minor,known.paid_on) IS DISTINCT FROM (r.id,p_amount,to_char(p_paid_on,'YYYY-MM-DD')) THEN RETURN '{"refused":"transfer_already_used"}'; END IF;
  RETURN jsonb_build_object('decisionId',known.id,'refundId',r.id,'paymentId',p.id,'confirmedMinor',p_amount,'leftToConfirmMinor',r.paid_outside_minor-confirmed,'currency',r.currency,'replayed',true);
 END IF;
 IF r.state NOT IN ('failed','canceled') THEN RETURN jsonb_build_object('refused','refund_not_failed','state',r.state); END IF;
 IF coalesce(r.paid_outside_minor,0)=0 THEN RETURN '{"refused":"nothing_paid_outside"}'; END IF;
 -- The traveller has it twice, for another refund that was made after all. It can count for this one instead, but not what they returned.
 SELECT coalesce((SELECT t.amount_minor FROM public.rab_had_twice(x.booking_payment_id) t WHERE t.refund_id=x.id),0) INTO had FROM public.rab_transfer_claims(ref) c JOIN public.rent_buddy_payment_refunds x ON x.id=c.refund_id WHERE c.refund_id<>r.id ORDER BY c.at DESC LIMIT 1;
 IF FOUND AND p_amount>had THEN RETURN jsonb_build_object('refused','returned_since','leftMinor',had,'currency',r.currency); END IF;
 -- The same transfer was confirmed for this refund before, and somebody ended that. The same command run again must not undo it.
 SELECT public.rab_transfer_ended(d) INTO ended FROM public.rab_finance_decisions d WHERE d.kind='transfer_confirmed' AND d.refund_id=r.id AND d.evidence->>'reference'=ref ORDER BY d.recorded_at DESC,d.id DESC LIMIT 1;
 IF p_after IS DISTINCT FROM ended THEN RETURN CASE WHEN ended IS NULL THEN '{"refused":"not_confirmed_before"}' ELSE jsonb_build_object('refused','taken_back_since','decisionId',ended) END; END IF;
 IF p_amount>r.paid_outside_minor-confirmed THEN RETURN jsonb_build_object('refused','more_than_recorded','leftToConfirmMinor',r.paid_outside_minor-confirmed,'currency',r.currency); END IF;
 -- Refunds, lost disputes and transfers together never bring back more than the payment took.
 IF p_amount>public.rab_money_left(p) THEN RETURN jsonb_build_object('refused','more_than_the_payment','leftMinor',public.rab_money_left(p),'currency',r.currency); END IF;
 -- A day either way for the time zones. It cannot have left before the refund was first asked for, nor arrive tomorrow. A refund
 -- that failed and was asked for again is still the same one. And a transfer that was confirmed for another refund before may have
 -- been made for that one.
 SELECT min(e.created_at) INTO STRICT asked FROM public.rent_buddy_payment_refunds x JOIN public.rent_buddy_payment_refunds e ON e.booking_payment_id=x.booking_payment_id AND regexp_replace(e.idempotency_key,':again:[0-9]{1,6}$','')=regexp_replace(x.idempotency_key,':again:[0-9]{1,6}$','')
  WHERE x.id=r.id OR x.id IN (SELECT d.refund_id FROM public.rab_finance_decisions d WHERE d.kind='transfer_confirmed' AND d.evidence->>'reference'=ref OR d.kind='refund_made_after_all' AND d.evidence->'transfers' ? ref);
 IF p_paid_on NOT BETWEEN (asked AT TIME ZONE 'UTC')::date-1 AND (clock_timestamp() AT TIME ZONE 'UTC')::date+1 THEN RETURN '{"refused":"day_does_not_fit"}'; END IF;
 INSERT INTO public.rab_finance_decisions(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('transfer_confirmed',p.id,r.id,r.currency,0,p_operator,trim(p_reason),jsonb_build_object('amountMinor',p_amount,'reference',ref,'paidOn',to_char(p_paid_on,'YYYY-MM-DD'),'closedBy',r.not_repeated_by)||CASE WHEN p_after IS NULL THEN '{}' ELSE jsonb_build_object('after',p_after) END,
   jsonb_build_object('paidOutsideMinor',r.paid_outside_minor,'confirmedMinor',confirmed,'capturedMinor',p.amount_captured_minor,'refundedMinor',p.amount_refunded_minor,'payoutId',p.payout_id)) RETURNING id INTO decision;
 -- A closed rescue waited for this, as in rab_close_failed_refund. So does the one of a booking whose traveller had this transfer twice.
 UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE (offer_id=p.booking_id OR offer_id IN (SELECT public.rab_transfer_bookings(ref))) AND outcome IN ('closed','replaced');
 RETURN jsonb_build_object('decisionId',decision,'refundId',r.id,'paymentId',p.id,'confirmedMinor',p_amount,'leftToConfirmMinor',r.paid_outside_minor-confirmed-p_amount,'currency',r.currency,'replayed',false);
END $$;

-- The transfer came back, or was entered wrongly. What relied on it is Finance's again, and the traveller is owed the money.
-- Another transfer is confirmed as a new one. Or Finance opens the refund again (rab_reopen_refund), and the provider sends it.
-- The transfer may have been had twice for an earlier refund before. It counts for that one again, which is right when it was only
-- confirmed for the wrong one here. `countsFor` names these refunds, how much of what the traveller has twice there is this transfer,
-- and the decision that settled it: did the bank send the money back, Finance settles that refund again without it. One that has
-- failed again (`failed`) cannot be settled: Finance gives it up with what the traveller has twice, and then opens it again.
CREATE FUNCTION public.rab_take_back_transfer(p_operator uuid,p_confirmation uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE d public.rab_finance_decisions; p public.rent_buddy_booking_payments; known uuid; decision uuid; replayed boolean:=false;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_confirmation IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO d FROM public.rab_finance_decisions WHERE id=p_confirmation AND kind='transfer_confirmed';
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=d.payment_id;
 IF public.rab_own_booking(p_operator,p.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 PERFORM FROM public.rent_buddy_bookings WHERE id=p.booking_id FOR UPDATE;
 PERFORM FROM public.rent_buddy_booking_payments WHERE id=p.id FOR UPDATE;
 SELECT t.id INTO known FROM public.rab_finance_decisions t WHERE t.kind='transfer_taken_back' AND t.evidence->>'confirmation'=d.id::text;
 IF known IS NOT NULL THEN decision:=known; replayed:=true;
 ELSE
  INSERT INTO public.rab_finance_decisions(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
  VALUES('transfer_taken_back',d.payment_id,d.refund_id,d.currency,0,p_operator,trim(p_reason),jsonb_build_object('confirmation',d.id,'reference',d.evidence->>'reference','amountMinor',d.evidence->'amountMinor'),
    jsonb_build_object('confirmedMinor',public.rab_confirmed_outside(d.payment_id),'payoutId',p.payout_id)) RETURNING id INTO decision;
  UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE (offer_id=p.booking_id OR offer_id IN (SELECT public.rab_transfer_bookings(d.evidence->>'reference'))) AND outcome IN ('closed','replaced');
 END IF;
 RETURN jsonb_build_object('decisionId',decision,'confirmation',d.id,'refundId',d.refund_id,'paymentId',d.payment_id,'takenBackMinor',(d.evidence->>'amountMinor')::bigint,'currency',d.currency,'replayed',replayed,'countsFor',(
  SELECT coalesce(jsonb_agg(jsonb_build_object('refundId',h.refund_id,'amountMinor',h.minor,'settledBy',public.rab_refund_opened_by(h.refund_id),'failed',h.failed) ORDER BY h.at DESC),'[]') FROM (
   SELECT c.refund_id,c.at,t.failed,least(t.amount_minor,c.minor-public.rab_transfers_moved(c.refund_id,jsonb_build_object(d.evidence->>'reference',c.minor))) AS minor FROM public.rab_transfer_claims(d.evidence->>'reference') c
    JOIN public.rent_buddy_payment_refunds x ON x.id=c.refund_id CROSS JOIN LATERAL public.rab_had_twice(x.booking_payment_id) t WHERE t.refund_id=c.refund_id) h WHERE h.minor>0));
END $$;

-- Nobody paid the traveller outside the provider after all. The refund is owed again as it was before it was closed: its money
-- is held, the report names it, and it can be asked for again. `p_closed_by` is the decision that closed it last, so that the
-- same command run again never undoes a later one. The decisions that closed it stay on record.
CREATE FUNCTION public.rab_reopen_refund(p_operator uuid,p_refund uuid,p_closed_by uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE p public.rent_buddy_booking_payments; r public.rent_buddy_payment_refunds; decision uuid; replayed boolean:=false; confirmed bigint;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_refund IS NULL OR p_closed_by IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT q.* INTO p FROM public.rent_buddy_booking_payments q JOIN public.rent_buddy_payment_refunds x ON x.booking_payment_id=q.id WHERE x.id=p_refund;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,p.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 PERFORM FROM public.rent_buddy_bookings WHERE id=p.booking_id FOR UPDATE;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p.id FOR UPDATE;
 PERFORM FROM public.rent_buddy_payment_refunds x WHERE x.booking_payment_id=p.id ORDER BY x.id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.rent_buddy_payment_refunds WHERE id=p_refund;
 SELECT d.id INTO decision FROM public.rab_finance_decisions d WHERE d.kind='refund_open_again' AND d.refund_id=r.id AND d.evidence->>'closedBy'=p_closed_by::text;
 IF decision IS NOT NULL THEN replayed:=true;
 ELSE
  IF r.not_repeated_by IS DISTINCT FROM p_closed_by THEN RETURN jsonb_build_object('refused','not_the_last_decision','closedBy',r.not_repeated_by); END IF;
  IF r.state NOT IN ('failed','canceled') THEN RETURN jsonb_build_object('refused','refund_not_failed','state',r.state); END IF;
  IF r.paid_outside_minor=0 THEN RETURN '{"refused":"nothing_paid_outside"}'; END IF;
  SELECT coalesce(sum(t.amount_minor),0) INTO confirmed FROM public.rab_transfers(p.id) t WHERE t.stands AND t.refund_id=r.id;
  IF confirmed>0 THEN RETURN jsonb_build_object('refused','transfer_confirmed','confirmedMinor',confirmed,'currency',r.currency); END IF;
  INSERT INTO public.rab_finance_decisions(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
  VALUES('refund_open_again',p.id,r.id,r.currency,0,p_operator,trim(p_reason),jsonb_build_object('closedBy',r.not_repeated_by,'paidOutsideMinor',r.paid_outside_minor),
    jsonb_build_object('givenUpMinor',r.given_up_minor,'paidOutsideMinor',r.paid_outside_minor,'coveredByHandMinor',r.given_up_by_hand_minor,'state',r.state,'refundedMinor',p.amount_refunded_minor,'payoutId',p.payout_id)) RETURNING id INTO decision;
  UPDATE public.rent_buddy_payment_refunds SET not_repeated_by=NULL,given_up_minor=NULL,paid_outside_minor=NULL,given_up_by_hand_minor=NULL,updated_at=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond') WHERE id=r.id;
  UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE offer_id=p.booking_id AND outcome IN ('closed','replaced');
 END IF;
 RETURN jsonb_build_object('decisionId',decision,'refundId',r.id,'paymentId',p.id,'closedBy',p_closed_by,'currency',r.currency,'replayed',replayed);
END $$;
-- The refund was closed as paid outside the provider, and the provider says since that it was made after all. It counts as any
-- refund that was made, and the entry for nothing. But while the entry is there nothing more is sent beside it (4393), and the
-- traveller may have that money twice. Finance looks, and says how much of it arrived by bank transfer as well: `p_twice`, 0 when
-- none did. That ends the entry. Nothing is asked back here: how Portava gets that money back is not decided by this record. Should
-- the refund fail once more, that much is not sent again, and a later refund sends only what is missing beside it (rab_had_twice).
-- When the traveller returns it, or a part, or the first figure was wrong, or a transfer arrives late, Finance settles the refund once
-- more: with that earlier decision in place of p_closed_by, and what the traveller has twice now, up to what had been entered.
-- What they have twice came by transfers, and each one counts once (`transfers`): those that were confirmed when the refund was made,
-- and for more than these the reference of the one that brought it (p_reference). When one of them counts for another refund by now
-- and there is no room for the new one beside it, the new one takes its place, and the old one counts for nothing here any more.
-- The transfer that p_reference names is noted with what the traveller has now, less what the others must have brought of it, and
-- never with less than before. So it is on record with all that it brought, also when it was noted with too little at first, or the
-- money of another one had been returned. When Finance only puts right a return that it entered wrongly, nothing new arrived, and no
-- reference belongs there. Named all the same, the only transfer on the list keeps its amount; beside others it can get too much.
CREATE FUNCTION public.rab_settle_made_refund(p_operator uuid,p_refund uuid,p_closed_by uuid,p_twice bigint,p_reason text,p_reference text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE p public.rent_buddy_booking_payments; r public.rent_buddy_payment_refunds; d public.rab_finance_decisions; decision uuid; entered bigint; again boolean; ref text:=nullif(upper(regexp_replace(coalesce(p_reference,''),'\s+','','g')),'');
 by_ jsonb; named bigint; moved bigint; had bigint; noted bigint;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_refund IS NULL OR p_closed_by IS NULL OR coalesce(p_twice,-1) NOT BETWEEN 0 AND 999999999999999 OR length(ref) NOT BETWEEN 4 AND 140 OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT q.* INTO p FROM public.rent_buddy_booking_payments q JOIN public.rent_buddy_payment_refunds x ON x.booking_payment_id=q.id WHERE x.id=p_refund;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,p.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 PERFORM FROM public.rent_buddy_bookings WHERE id=p.booking_id FOR UPDATE;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p.id FOR UPDATE;
 PERFORM FROM public.rent_buddy_payment_refunds x WHERE x.booking_payment_id=p.id ORDER BY x.id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.rent_buddy_payment_refunds WHERE id=p_refund;
 SELECT x.* INTO d FROM public.rab_finance_decisions x WHERE x.kind='refund_made_after_all' AND x.refund_id=r.id AND x.evidence->>'closedBy'=p_closed_by::text;
 IF FOUND THEN
  IF (d.evidence->>'twiceMinor')::bigint<>p_twice OR ref IS NOT NULL AND NOT d.evidence->'transfers' ? ref THEN RETURN jsonb_build_object('refused','already_settled','decisionId',d.id,'twiceMinor',(d.evidence->>'twiceMinor')::bigint,'currency',d.currency); END IF;
  RETURN jsonb_build_object('decisionId',d.id,'refundId',r.id,'paymentId',p.id,'closedBy',p_closed_by,'twiceMinor',p_twice,'currency',d.currency,'replayed',true);
 END IF;
 SELECT x.* INTO d FROM public.rab_finance_decisions x WHERE x.refund_id=r.id AND x.kind IN ('refund_not_repeated','refund_open_again','refund_made_after_all') ORDER BY x.recorded_at DESC,x.id DESC LIMIT 1;
 again:=coalesce(d.kind='refund_made_after_all' AND d.id=p_closed_by,false); entered:=CASE WHEN again THEN (d.evidence->>'paidOutsideMinor')::bigint ELSE r.paid_outside_minor END;
 IF NOT again AND r.not_repeated_by IS DISTINCT FROM p_closed_by THEN RETURN jsonb_build_object('refused','not_the_last_decision','closedBy',r.not_repeated_by); END IF;
 IF r.state<>'succeeded' THEN RETURN jsonb_build_object('refused','refund_not_made','state',r.state); END IF;
 IF entered=0 THEN RETURN '{"refused":"nothing_paid_outside"}'; END IF;
 IF again THEN by_:=d.evidence->'transfers';
 ELSE SELECT coalesce(jsonb_object_agg(c.evidence->>'reference',c.evidence->'amountMinor'),'{}') INTO by_ FROM public.rab_finance_decisions c WHERE c.kind='transfer_confirmed' AND c.refund_id=r.id AND public.rab_transfer_ended(c) IS NULL; END IF;
 -- As in rab_confirm_transfer the references come last: another refund may name one of them just now.
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_transfer:'||x.reference,0)) FROM (SELECT k AS reference FROM jsonb_object_keys(by_) k UNION SELECT ref WHERE ref IS NOT NULL ORDER BY 1) x;
 SELECT coalesce(sum(t.minor::bigint),0) INTO named FROM jsonb_each_text(by_) t(reference,minor);
 -- A transfer that Finance confirmed did arrive. When it did not, that confirmation is taken back first.
 IF NOT again AND p_twice<named THEN RETURN jsonb_build_object('refused','transfer_confirmed','confirmedMinor',named,'currency',r.currency); END IF;
 IF p_twice>entered THEN RETURN jsonb_build_object('refused','more_than_entered','paidOutsideMinor',entered,'currency',r.currency); END IF;
 -- What counts for another refund by now is not twice here. Whether another transfer brought that much as well is asked below.
 moved:=public.rab_transfers_moved(r.id,by_);
 IF p_twice>entered-moved THEN
  SELECT coalesce(jsonb_object_agg(t.reference,t.minor::bigint),'{}'),coalesce(sum(t.minor::bigint),0) INTO by_,named FROM jsonb_each_text(by_) t(reference,minor) WHERE public.rab_transfers_moved(r.id,jsonb_build_object(t.reference,t.minor))<t.minor::bigint;
  moved:=public.rab_transfers_moved(r.id,by_);
 END IF;
 IF ref IS NOT NULL AND EXISTS(SELECT FROM public.rab_transfer_claims(ref) c WHERE c.refund_id<>r.id) THEN RETURN '{"refused":"transfer_already_used"}'; END IF;
 -- What is new since the last figure came by the transfer that is named. The others stay on the list with what the traveller returned of them.
 had:=CASE WHEN again THEN coalesce((SELECT t.amount_minor FROM public.rab_had_twice(p.id) t WHERE t.refund_id=r.id),0) ELSE named-moved END; noted:=coalesce((by_->>ref)::bigint,0);
 IF ref IS NOT NULL AND p_twice>had THEN by_:=by_||jsonb_build_object(ref,greatest(noted,p_twice-greatest(0,had-noted)));
 ELSIF ref IS NOT NULL AND NOT by_ ? ref THEN RETURN '{"refused":"reference_not_needed"}';
 ELSIF p_twice>named-moved THEN RETURN jsonb_build_object('refused','reference_needed','missingMinor',p_twice-named+moved,'currency',r.currency); END IF;
 INSERT INTO public.rab_finance_decisions(kind,payment_id,refund_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES('refund_made_after_all',p.id,r.id,r.currency,0,p_operator,trim(p_reason),jsonb_build_object('closedBy',p_closed_by,'paidOutsideMinor',entered,'twiceMinor',p_twice,'transfers',by_,'movedMinor',moved,'refundRef',r.refund_ref),
   jsonb_build_object('givenUpMinor',r.given_up_minor,'paidOutsideMinor',r.paid_outside_minor,'coveredByHandMinor',r.given_up_by_hand_minor,'confirmedMinor',CASE WHEN again THEN 0 ELSE named END,'state',r.state,'refundedMinor',p.amount_refunded_minor,'payoutId',p.payout_id)) RETURNING id INTO decision;
 UPDATE public.rent_buddy_payment_refunds SET not_repeated_by=NULL,given_up_minor=NULL,paid_outside_minor=NULL,given_up_by_hand_minor=NULL,updated_at=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond') WHERE id=r.id AND NOT again;
 UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE offer_id=p.booking_id AND outcome IN ('closed','replaced');
 RETURN jsonb_build_object('decisionId',decision,'refundId',r.id,'paymentId',p.id,'closedBy',p_closed_by,'twiceMinor',p_twice,'currency',r.currency,'replayed',false);
END $$;
-- The report names what was entered and is not confirmed, by the refund that the commands above take: for this the payout of
-- the payment waits. And a refund that was made after it had been closed so, with the amount that the traveller may have twice.
-- Neither keeps payouts from being switched on: rab_payout_findings (4394) reads other findings.
DO $findings$
DECLARE was text:=pg_get_functiondef('public.rab_loss_findings()'::regprocedure); end_ text:=' WHERE s.payout_id=o.id AND s.short_minor>0'||chr(10);
BEGIN
 IF (length(was)-length(replace(was,end_,'')))/length(end_)<>1 THEN RAISE EXCEPTION 'rab_loss_findings is not the one of 4393'; END IF;
 EXECUTE replace(was,end_,end_||' UNION ALL SELECT u.refund_id,''transfer_not_confirmed'',u.currency,u.open_minor FROM public.rab_unconfirmed_transfers() u'||chr(10)
  ||' UNION ALL SELECT r.id,''closed_refund_made'',r.currency::text,r.paid_outside_minor FROM public.rent_buddy_payment_refunds r WHERE r.state=''succeeded'' AND r.paid_outside_minor>0'||chr(10)
  ||' UNION ALL SELECT t.refund_id,''failed_refund_had_twice'',p.currency::text,t.amount_minor FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_had_twice(p.id) t WHERE t.failed AND p.id IN (SELECT d.payment_id FROM public.rab_finance_decisions d WHERE d.kind=''refund_made_after_all'')'||chr(10)
  ||' UNION ALL SELECT (SELECT g FROM public.rab_full_refunds(p.id) g LIMIT 1),''full_refund_incomplete'',p.currency::text,s.minor FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_refund_short(p) s(minor) WHERE s.minor>0 AND p.id IN (SELECT d.payment_id FROM public.rab_finance_decisions d WHERE d.kind=''refund_made_after_all'')'||chr(10));
END $findings$;
-- 4393 lets nobody change what a decision wrote about a refund, except by the next decision. These are two more such decisions.
-- And nobody sends what the traveller has by a transfer already, also not a server that does not know of it.
CREATE FUNCTION public.rab_refund_open_again(was public.rent_buddy_payment_refunds,now_ public.rent_buddy_payment_refunds) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT num_nonnulls(now_.not_repeated_by,now_.given_up_minor,now_.paid_outside_minor,now_.given_up_by_hand_minor)=0 AND now_.id=was.id
  AND EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind IN ('refund_open_again','refund_made_after_all') AND d.refund_id=was.id AND d.evidence->>'closedBy'=was.not_repeated_by::text)
$$;
DO $guard$
DECLARE was text:=pg_get_functiondef('public.rab_refund_not_repeated_guard()'::regprocedure); end_ text:='(d.evidence->>''coveredByHandMinor'')::bigint) THEN';
 last_ text:=' IF TG_OP=''UPDATE'' AND NEW.state=''pending'' AND was.state=''requested'' THEN'; sum_ text:='SELECT coalesce(sum(r.paid_outside_minor),0),';
BEGIN
 IF (length(was)-length(replace(was,end_,'')))/length(end_)<>1 OR (length(was)-length(replace(was,last_,'')))/length(last_)<>1 OR (length(was)-length(replace(was,sum_,'')))/length(sum_)<>1 THEN RAISE EXCEPTION 'rab_refund_not_repeated_guard is not the one of 4393'; END IF;
 EXECUTE replace(replace(replace(was,end_,'(d.evidence->>''coveredByHandMinor'')::bigint) AND NOT public.rab_refund_open_again(was,NEW) THEN'),
  last_,' IF NEW.state IN (''requested'',''pending'') AND EXISTS(SELECT FROM public.rab_had_twice(NEW.booking_payment_id) t WHERE t.failed AND t.refund_id<>NEW.id AND t.request=regexp_replace(NEW.idempotency_key,'':again:[0-9]{1,6}$'','''')) THEN'||chr(10)||
  '  RAISE EXCEPTION ''The traveller has the money of this refund by bank transfer already.'' USING ERRCODE=''RB409'';'||chr(10)||' END IF;'||chr(10)||last_),
  sum_,'SELECT coalesce(sum(r.paid_outside_minor),0)+coalesce((SELECT sum(t.amount_minor) FROM public.rab_had_twice(p.id) t),0),');
END $guard$;
-- 4393's closing command: a refund that was opened again is closed once more only by naming the decision that opened it. And what the
-- traveller has twice covers a refund as money given back by hand does: not owed for it now, and owed again when that money goes.
-- And when they have the money of this very refund by a transfer, it is not closed with less than that as paid outside: nothing would
-- say any more that they have it, and a later refund would send it again. Did the money come back, Finance opens the refund after that.
DO $close$
DECLARE was text:=pg_get_functiondef('public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid)'::regprocedure); first_ text:=' IF r.not_repeated_by IS NULL AND p_after IS NOT NULL THEN RETURN ''{"refused":"not_given_up_before"}''; END IF;';
 hand_ text:='greatest(0,p.amount_refunded_minor-coalesce(sum(CASE WHEN x.state=''succeeded'''; differs_ text:='''refused'',''amount_differs'',''owedMinor'',owed,''currency'',r.currency); END IF;';
BEGIN
 IF (length(was)-length(replace(was,first_,'')))/length(first_)<>1 OR (length(was)-length(replace(was,hand_,'')))/length(hand_)<>1 OR (length(was)-length(replace(was,differs_,'')))/length(differs_)<>1 THEN RAISE EXCEPTION 'rab_close_failed_refund is not the one of 4393'; END IF;
 EXECUTE replace(replace(replace(was,differs_,differs_||chr(10)||' IF p_outside<least(owed,coalesce((SELECT t.amount_minor FROM public.rab_had_twice(p.id) t WHERE t.refund_id=r.id AND t.failed),0)) THEN RETURN jsonb_build_object(''refused'',''had_twice'',''hadMinor'',coalesce((SELECT t.amount_minor FROM public.rab_had_twice(p.id) t WHERE t.refund_id=r.id AND t.failed),0),''currency'',r.currency); END IF;'),hand_,'greatest(0,p.amount_refunded_minor+public.rab_twice_standing(p.id)-coalesce(sum(CASE WHEN x.state=''succeeded'''),first_,' IF r.not_repeated_by IS NULL AND public.rab_refund_opened_by(r.id) IS NOT NULL THEN IF p_after IS DISTINCT FROM public.rab_refund_opened_by(r.id) THEN RETURN jsonb_build_object(''refused'',''opened_again'',''decisionId'',public.rab_refund_opened_by(r.id)); END IF;'||chr(10)||
  ' ELSIF r.not_repeated_by IS NULL AND p_after IS NOT NULL THEN RETURN ''{"refused":"not_given_up_before"}''; END IF;');
END $close$;
-- 4393's figures of what a charge still owes the traveller: a closed refund counts as closed only while it stays failed. One that
-- was made after all counts like any other that was made (givenUp in refundAttempts.ts). What the traveller has twice is not owed to
-- them, and what a refund of everything lacks is (rab_refund_short).
CREATE FUNCTION public.rab_attempts_as_made(p_payment uuid) RETURNS SETOF public.rent_buddy_payment_refunds
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN a.state NOT IN ('failed','canceled') AND a.not_repeated_by IS NOT NULL THEN jsonb_populate_record(a,'{"not_repeated_by":null,"given_up_minor":null,"paid_outside_minor":null,"given_up_by_hand_minor":null}') ELSE a END FROM public.rab_refund_attempts(p_payment) a
$$;
DO $figures$
DECLARE was text:=pg_get_functiondef('public.rab_refund_position(public.rent_buddy_booking_payments)'::regprocedure); from_ text:='FROM public.rab_refund_attempts(p.id) r';
 most_ text:='-coalesce(sum(outside),0) AS most,'; owed_ text:='-p.amount_refunded_minor) AS owed,'; open_ text:='-p.amount_refunded_minor) AS open FROM t';
BEGIN
 IF (length(was)-length(replace(was,from_,'')))/length(from_)<>1 OR (length(was)-length(replace(was,most_,'')))/length(most_)<>1 OR (length(was)-length(replace(was,owed_,'')))/length(owed_)<>1 OR (length(was)-length(replace(was,open_,'')))/length(open_)<>1 THEN RAISE EXCEPTION 'rab_refund_position is not the one of 4393'; END IF;
 EXECUTE replace(replace(replace(replace(was,from_,'FROM public.rab_attempts_as_made(p.id) r'),most_,'-coalesce(sum(outside),0)-public.rab_twice_standing(p.id) AS most,'),owed_,'-p.amount_refunded_minor)+s.short AS owed,'),open_,'-p.amount_refunded_minor)+s.short AS open FROM t CROSS JOIN (SELECT public.rab_refund_short(p) AS short) s');
END $figures$;

-- ── Finance decides ──────────────────────────────────────────────────────────
-- p_replaces NULL: p_payment was one too many. Otherwise p_payment takes the place of p_replaces. The operator says which and
-- why. What became of the money is worked out here, from the provider's charge as it was read just now and from our records.
--   p_seen      updated_at of the payment that would count for nothing, as the operator was shown it
--   p_evidence  the provider's charge for that payment: provider, account, intentRef, currency, livemode, capturedMinor,
--               refundedMinor, requestIds, checkedAt
-- Answers {"decisionId",…}, or {"refused": why} with nothing written. Pressed twice, it answers with the decision on record.
CREATE FUNCTION public.rab_resolve_duplicate(p_operator uuid,p_payment uuid,p_replaces uuid,p_reason text,p_seen timestamptz,p_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE
 p public.rent_buddy_booking_payments; g public.rent_buddy_booking_payments; known public.rab_finance_decisions; others uuid[]; lost jsonb:='[]'; lost_minor bigint:=0; outside bigint; entered bigint; decision uuid; why text; place text; back bigint:=0; w record;
 kind_ text:=CASE WHEN p_replaces IS NULL THEN 'duplicate_returned' ELSE 'duplicate_replacement' END;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_payment IS NULL OR p_seen IS NULL OR p_replaces=p_payment OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,p.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 -- The lock a payout takes before it leaves (4386), then the booking, then all its payments and their refunds: no payout,
 -- refund, capture or second decision runs in between.
 PERFORM pg_advisory_xact_lock(hashtextextended(p.recipient_party_id::text||p.currency,0));
 PERFORM FROM public.rent_buddy_bookings WHERE id=p.booking_id FOR UPDATE;
 PERFORM FROM public.rent_buddy_booking_payments WHERE booking_id=p.booking_id ORDER BY id FOR UPDATE;
 PERFORM FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id IN (SELECT id FROM public.rent_buddy_booking_payments WHERE booking_id=p.booking_id) ORDER BY f.id FOR UPDATE;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 SELECT * INTO g FROM public.rent_buddy_booking_payments WHERE id=coalesce(p_replaces,p_payment) AND booking_id=p.booking_id;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;

 SELECT d.* INTO known FROM public.rab_finance_decisions d WHERE d.kind=kind_ AND d.payment_id=p_payment AND d.replaces_id IS NOT DISTINCT FROM p_replaces AND public.rab_duplicate_decision_stands(d)
   AND (p_replaces IS NULL OR public.rab_duplicate_standing(p.id)='undecided') ORDER BY d.recorded_at DESC,d.id DESC LIMIT 1;
 IF FOUND THEN
  -- It may have been decided before the capture side was there to record it.
  IF p_replaces IS NOT NULL THEN why:=public.rab_replacement_refused(p.id); IF why IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='RB001',MESSAGE=why; END IF; END IF;
  RETURN jsonb_build_object('decisionId',known.id,'outcome',kind_,'paymentId',p.id,'replacesId',g.id,'replayed',true); END IF;
 place:=public.rab_payment_slot(g);
 -- One payment counts for nothing once, and one payment takes the place of one other. Where it was decided that g was one too
 -- many although nothing else pays for the same thing, a replacement can still put that right.
 IF p_replaces IS NULL AND public.rab_duplicate_standing(g.id)='settled' OR p_replaces IS NOT NULL AND (public.rab_duplicate_standing(p.id)='settled'
   OR public.rab_duplicate_returned(g.id) AND public.rab_payment_slot(p)=place OR EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind='duplicate_replacement' AND (d.payment_id=p.id)<>(d.replaces_id=g.id) AND public.rab_duplicate_decision_stands(d) AND NOT public.rab_duplicate_returned(d.payment_id))) THEN RETURN '{"refused":"already_decided"}'; END IF;
 IF g.updated_at IS DISTINCT FROM p_seen THEN RETURN '{"refused":"changed_since"}'; END IF;
 -- The others that were paid for the same thing. A further charge that the traveller agreed to is none of them. The one that g
 -- stands for is: it counts again once g is returned.
 SELECT array_agg(o.id ORDER BY o.attempt_no) INTO others FROM public.rent_buddy_booking_payments o WHERE o.booking_id=g.booking_id AND o.id<>g.id AND o.amount_captured_minor>0
   AND (public.rab_duplicate_standing(o.id)<>'settled' OR p_replaces IS NULL AND EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind='duplicate_replacement' AND d.payment_id=g.id AND d.replaces_id=o.id AND public.rab_duplicate_decision_stands(d)))
   AND NOT coalesce(public.rab_payment_slot(o)<>place,false);
 IF g.amount_captured_minor<=0 OR others IS NULL OR p_replaces IS NOT NULL AND NOT p.id=ANY(others) THEN RETURN '{"refused":"not_a_duplicate"}'; END IF;
 IF p_replaces IS NULL AND place IS NOT NULL AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments o WHERE o.id=ANY(others) AND public.rab_payment_slot(o)=place) THEN RETURN jsonb_build_object('refused','replacement_required','payments',to_jsonb(others)); END IF;
 -- What stays has to be able to stand for what went: the same price, to the same Buddy.
 IF p_replaces IS NOT NULL AND (p.recipient_party_id,p.currency,p.amount_minor,p.service_minor) IS DISTINCT FROM (g.recipient_party_id,g.currency,g.amount_minor,g.service_minor) THEN RETURN '{"refused":"not_the_same_terms"}'; END IF;
 -- Whole: nothing of it went back, is going back, is owed after a refund that failed, or was paid outside the provider.
 IF p_replaces IS NOT NULL AND (p.amount_captured_minor<>p.amount_minor OR p.amount_refunded_minor<>0 OR p.state<>'succeeded'
   OR EXISTS(SELECT FROM public.rab_refund_attempts(p.id) f WHERE f.not_repeated_by IS NULL OR f.paid_outside_minor+f.given_up_by_hand_minor>0)) THEN RETURN '{"refused":"replacement_not_whole"}'; END IF;

 -- What was read must be this payment, as in rab_reconcile_refund, and it proves something only while it is fresh.
 IF NOT coalesce(jsonb_typeof(p_evidence)='object' AND p_evidence->>'provider'=g.provider AND p_evidence->>'account'=g.recipient_ref AND p_evidence->>'intentRef'=g.intent_ref AND p_evidence->>'currency'=g.currency
   AND p_evidence->'livemode'=coalesce(g.last_snapshot->'livemode','false'::jsonb) AND p_evidence->>'capturedMinor' ~ '^[0-9]{1,15}$' AND p_evidence->>'refundedMinor' ~ '^[0-9]{1,15}$'
   AND p_evidence->>'checkedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$' AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0,false)
 THEN RETURN '{"refused":"evidence_differs"}'; END IF;
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF ((p_evidence->>'capturedMinor')::bigint,(p_evidence->>'refundedMinor')::bigint) IS DISTINCT FROM (g.amount_captured_minor,g.amount_refunded_minor) THEN RETURN '{"refused":"not_booked_yet"}'; END IF;

 IF public.rab_refund_waits(g) THEN RETURN '{"refused":"refund_open"}'; END IF;
 IF public.rab_dispute_unsettled(g.disputes) THEN RETURN '{"refused":"dispute_open"}'; END IF;
 -- A dispute is named only where the refunds do not cover all of it: otherwise its outcome makes no difference.
 outside:=public.rab_all_outside(g.id);
 IF g.amount_refunded_minor+outside<g.amount_captured_minor THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('disputeRef',x.key,'amountMinor',(x.value#>>'{accepted,amountMinor}')::bigint,'updatedAt',x.value#>>'{accepted,updatedAt}') ORDER BY x.key),'[]'),coalesce(sum((x.value#>>'{accepted,amountMinor}')::bigint),0)
   INTO lost,lost_minor FROM jsonb_each(g.disputes) x WHERE x.value#>>'{accepted,state}'='lost' AND x.value#>>'{accepted,currency}'=g.currency;
 END IF;
 IF g.amount_refunded_minor+outside+lost_minor<g.amount_captured_minor THEN
  -- What was entered as paid outside the provider would do, and nobody has confirmed it yet.
  SELECT coalesce(sum(r.paid_outside_minor),0)-outside INTO entered FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=g.id AND r.state IN ('failed','canceled');
  RETURN jsonb_build_object('refused',CASE WHEN g.amount_refunded_minor+outside+entered+lost_minor>=g.amount_captured_minor THEN 'transfer_not_confirmed' ELSE 'money_not_back' END,
   'leftMinor',g.amount_captured_minor-g.amount_refunded_minor-outside-lost_minor,'currency',g.currency); END IF;
 -- It is, or was, in a payout that may have left. One that was closed without proof has let its charges go, so its own lists are asked too.
 IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts o WHERE o.recipient_party_id=g.recipient_party_id AND (o.id=g.payout_id OR g.id=ANY(o.booking_payment_ids) OR g.id=ANY(o.carried_payment_ids))
   AND (o.proof_needed IS NOT NULL OR o.state IN ('requested','pending','in_transit') OR o.state IN ('planned','held') AND o.failure_code='no_answer_recorded')) THEN RETURN '{"refused":"payout_not_settled"}'; END IF;

 INSERT INTO public.rab_finance_decisions(kind,payment_id,replaces_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES(kind_,p.id,p_replaces,g.currency,0,p_operator,trim(p_reason),
  jsonb_build_object('charge',p_evidence,'lost',lost,'transfers',(SELECT coalesce(jsonb_agg(jsonb_build_object('decisionId',t.id,'refundId',t.refund_id,'reference',t.reference,'amountMinor',t.amount_minor) ORDER BY t.id),'[]') FROM public.rab_transfers(g.id) t WHERE t.stands),'stays',to_jsonb(CASE WHEN p_replaces IS NULL THEN others ELSE ARRAY[p.id] END),'refunds',(SELECT coalesce(jsonb_agg(jsonb_build_object('refundId',f.id,'refundRef',f.refund_ref,'amountMinor',coalesce(f.amount_minor,g.amount_captured_minor)) ORDER BY f.created_at,f.id),'[]')
    FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=g.id AND f.state='succeeded')),
  jsonb_build_object('payments',(SELECT jsonb_agg(jsonb_build_object('paymentId',x.id,'state',x.state,'capturedMinor',x.amount_captured_minor,'refundedMinor',x.amount_refunded_minor,'payoutId',x.payout_id,'updatedAt',x.updated_at) ORDER BY x.attempt_no)
    FROM public.rent_buddy_booking_payments x WHERE x.booking_id=g.booking_id AND x.amount_captured_minor>0))) RETURNING id INTO decision;
 -- Finance's decision and the record of the capture side: both or neither.
 IF p_replaces IS NOT NULL THEN why:=public.rab_replacement_refused(p.id); IF why IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='RB001',MESSAGE=why; END IF; END IF;
 -- Portava bore what the Buddy had been paid for the booking, and now another payment pays for it (owner, 2026-12-22). What that
 -- one has for the Buddy comes off the write-off by itself (rab_paid_by_another). That much is taken back here, by a record of its
 -- own: the write-off stays as it was written. While the booking still waits for a decision the payment counts for nothing, so
 -- it is taken back with the decision that ends the waiting. All of these payments are locked already.
 FOR w IN SELECT DISTINCT x.payment_id AS id FROM public.rab_write_offs(g.recipient_party_id,g.currency,NULL) x WHERE x.written_off>x.standing AND (x.payment_id=g.id OR x.payment_id IN (SELECT o.id FROM public.rab_paid_for_the_same(g) o)) ORDER BY 1 LOOP
  back:=back+public.rab_take_back(p_operator,g.recipient_party_id,g.currency,w.id,p_reason,jsonb_build_object('decision',decision));
 END LOOP;
 -- A closed rescue waited for this: what is left beside it is the sweep's again.
 UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE offer_id=g.booking_id AND outcome IN ('closed','replaced');
 RETURN jsonb_build_object('decisionId',decision,'outcome',kind_,'paymentId',p.id,'replacesId',g.id,'writeOffTakenBackMinor',back,'replayed',false);
EXCEPTION WHEN SQLSTATE 'RB001' THEN RETURN jsonb_build_object('refused',SQLERRM);
END $$;

-- ── Who has to wait for it ───────────────────────────────────────────────────
-- A worker, also one of an older server, marks a payout right before it sends it (4386). It cannot mark one with a payment of
-- such a booking, nor one with a payment whose bank transfer nobody has confirmed. rab_close_failed_refund takes the same lock. The outcome of a payout that did leave is not touched by this: rab_reconcile_payout writes no mark.
CREATE FUNCTION public.rab_second_payment_payout_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.id=ANY(NEW.booking_payment_ids) AND public.rab_second_payment_waits(p.booking_id)) THEN RAISE EXCEPTION 'second_payment_undecided'; END IF;
 IF EXISTS(SELECT FROM unnest(NEW.booking_payment_ids) x(id) WHERE public.rab_transfer_waits(x.id)) THEN RAISE EXCEPTION 'transfer_not_confirmed'; END IF;
 -- Nor for more than its payments have, where a part of one is kept or waits: an older server does not know of that.
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.id=ANY(NEW.booking_payment_ids) AND (public.rab_transfer_held(p)>0 OR public.rab_credit_waits(p)))
  AND NEW.amount_minor>public.rab_payout_balance(NEW.recipient_party_id,NEW.currency,NEW.id)+(SELECT coalesce(sum(greatest(c.net_minor,0)-c.held_minor),0) FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.id=ANY(NEW.booking_payment_ids))
  THEN RAISE EXCEPTION 'transfer_not_counted'; END IF;
 RETURN NEW;
END $$;
-- Its name comes before 4394's zz_rab_payout_clock_fence, which has to be the last to see a payout.
CREATE TRIGGER rab_second_payment_payout_guard BEFORE UPDATE OF failure_code ON public.rent_buddy_monthly_payouts
 FOR EACH ROW WHEN (NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code) EXECUTE FUNCTION public.rab_second_payment_payout_guard();

-- Another Buddy is not booked in place of a booking that waits for it. The same refusal as 4392's rab_check_replacement_finance.
CREATE FUNCTION public.rab_second_payment_replacement_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 IF EXISTS(SELECT FROM public.rent_buddy_bookings b WHERE b.rab_request_id=NEW.rab_request_id AND b.id<>NEW.id AND public.rab_second_payment_waits(b.id)) THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_rab_second_payment_replacement_guard BEFORE INSERT ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (NEW.rab_supersedes IS NOT NULL) EXECUTE FUNCTION public.rab_second_payment_replacement_guard();

-- And the rescue of such a booking waits for a person (4393's function, with one case before the others). A payment that confirmed
-- transfers have brought back counts as refunded there, and one that a refund of everything has left something of waits for a person.
DO $rescue$
DECLARE was text:=pg_get_functiondef('public.rab_rescue_finance_state(public.rent_buddy_bookings)'::regprocedure); first_ text:='WHEN EXISTS(SELECT FROM pay WHERE state IN (''disputed'',''reversed'')) THEN ''payment_review''';
 pay_ text:='FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL ('; waits_ text:='(f.undecided OR f.all_given_up OR';
BEGIN
 IF (length(was)-length(replace(was,first_,'')))/length(first_)<>1 THEN RAISE EXCEPTION 'rab_rescue_finance_state is not the one of 4393'; END IF;
 IF (length(was)-length(replace(was,pay_,'')))/length(pay_)<>1 OR (length(was)-length(replace(was,waits_,'')))/length(waits_)<>1 THEN RAISE EXCEPTION 'rab_rescue_finance_state is not the one of 4393'; END IF;
 EXECUTE replace(replace(replace(was,waits_,'(public.rab_refund_short(p)>0 OR f.undecided OR f.all_given_up OR'),first_,'WHEN public.rab_second_payment_waits(b.id) THEN ''payment_review'' '||first_),pay_,'FROM public.rent_buddy_booking_payments q CROSS JOIN LATERAL public.rab_with_transfers(q) p CROSS JOIN LATERAL (');
END $rescue$;

-- ── What a loss may be written off for ───────────────────────────────────────
-- What the traveller has not got back of this payment, by a refund, by a confirmed transfer or by a lost dispute.
CREATE FUNCTION public.rab_money_left(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT greatest(0,p.amount_captured_minor-p.amount_refunded_minor-public.rab_all_outside(p.id)-coalesce((SELECT sum((x.value#>>'{accepted,amountMinor}')::bigint) FROM jsonb_each(p.disputes) x WHERE x.value#>>'{accepted,state}'='lost'),0))::bigint
$$;
-- What this payment's own row was made for: the booking, or the change that a further charge was agreed for. A charge that is
-- asked for anew is a new one for the same change. The column and the table are the capture side's, and come together.
CREATE FUNCTION public.rab_payment_made_for(p public.rent_buddy_booking_payments) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE charge uuid:=(to_jsonb(p)->>'supplementary_charge_id')::uuid; change uuid;
BEGIN
 IF charge IS NULL THEN RETURN 'booking'; END IF;
 EXECUTE 'SELECT s.change_id FROM public.rab_supplementary_charges s WHERE s.id=$1' INTO STRICT change USING charge;
 RETURN change::text;
END $$;
-- What a payment was taken for, also when it counts for nothing any more: for the rules below it stays what it was. One that ever
-- took the place of another one was taken for what that one pays for. One that never did is what its row was made for, once
-- Finance has decided about it. Null: nobody can say yet, so it may be for the same as any other.
CREATE FUNCTION public.rab_payment_was_for(p public.rent_buddy_booking_payments) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH RECURSIVE way(id) AS (SELECT p.id UNION SELECT d.replaces_id FROM way JOIN public.rab_finance_decisions d ON d.payment_id=way.id AND d.kind='duplicate_replacement'),
  -- OFFSET 0: only the payments on the way are read. As a plain join the whole table was read and converted for every payment.
  sure AS (SELECT DISTINCT public.rab_payment_made_for(o.x) AS slot FROM way CROSS JOIN LATERAL (SELECT x FROM public.rent_buddy_booking_payments x WHERE x.id=way.id OFFSET 0) o WHERE coalesce(to_jsonb(o.x)->>'capture_class','original') IN ('original','supplementary'))
 SELECT CASE (SELECT count(*) FROM sure) WHEN 1 THEN (SELECT slot FROM sure) WHEN 0 THEN CASE WHEN public.rab_duplicate_standing(p.id)<>'undecided' THEN public.rab_payment_made_for(p) END END
$$;
-- The other payments that took money for the same thing.
CREATE FUNCTION public.rab_paid_for_the_same(p public.rent_buddy_booking_payments) RETURNS SETOF public.rent_buddy_booking_payments
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT o.* FROM public.rent_buddy_booking_payments o WHERE o.booking_id=p.booking_id AND o.id<>p.id AND o.amount_captured_minor>0 AND NOT coalesce(public.rab_payment_was_for(o)<>public.rab_payment_was_for(p),false)
$$;

-- The first payment had been paid out and was lost after that, so the Buddy owes it, and what the other one earned pays that
-- debt. Written off, the Buddy would be paid for the booking twice. So nothing is written off
--   * while another payment for the same thing has money, whatever was decided: that one may count, and
--   * after Finance decided that another one took this one's place, until it has recorded that this other one went back too.
--     Whether the decision stands just now makes no difference: a dispute can be won, and a refund can fail.
-- When all of them went back and Finance has said so, the loss is one like any other, on whichever of them the debt is.
CREATE FUNCTION public.rab_debt_is_repaid(p_payment uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT public.rab_duplicate_standing(p_payment)<>'undecided' AND NOT public.rab_duplicate_returned(p_payment)
  OR EXISTS(SELECT FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_paid_for_the_same(p) o WHERE p.id=p_payment AND public.rab_money_left(o)>0)
$$;
-- 4393's function, with one refusal more. It holds the lock of rab_resolve_duplicate, so neither runs inside the other. And what has to
-- be taken back first is so on any payment for the same thing, not only on this one: the new write-off would hide that as well.
DO $write_off$
DECLARE was text:=pg_get_functiondef('public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)'::regprocedure); next_ text:=' -- One charge''s earlier write-off first:'; own_ text:='w WHERE w.payment_id=p_payment AND w.written_off>w.standing';
BEGIN
 IF (length(was)-length(replace(was,next_,'')))/length(next_)<>1 OR (length(was)-length(replace(was,own_,'')))/length(own_)<>1 THEN RAISE EXCEPTION 'rab_write_off_debt is not the one of 4393'; END IF;
 EXECUTE replace(replace(was,own_,'w WHERE (w.payment_id=p_payment OR w.payment_id IN (SELECT o.id FROM public.rab_paid_for_the_same(p) o)) AND w.written_off>w.standing'),next_,' IF public.rab_debt_is_repaid(p_payment) THEN RETURN jsonb_build_object(''refused'',''payment_replaced'')||before_; END IF;'||chr(10)||next_);
END $write_off$;

-- And after it: a dispute about another payment for the same thing is won, or its refund fails, so that one has money again.
-- The loss that Portava bore is none then, or a smaller one. What that payment has for the Buddy comes off the write-off first,
-- so it is not paid out beside it. rab_loss_findings names what covers nothing any more, and Finance takes it back as always.
-- It counts once it was paid out, or can be: while a payment is held, nothing is kept back for it from other earnings.
-- And it counts once in all (owner, 2026-12-22: "up to the amount received"). What came in is counted from the last write-off for the
-- same thing on: Finance knew all that was there before, and no other payment had any then (rab_debt_is_repaid). Each payment's money
-- pays for its own write-off first, and the rest for the others in the order they were made, as they were written off at that
-- time. So it does not matter which of them were taken back since, or whether money went and came back, or another payment
-- brought it anew. When the money is gone and Finance has written that off as well, on whichever payment, it begins anew.
-- One whose payout came back at the bank is none: the Buddy has returned that money.
-- What a write-off that was taken back says about its payment (`had`, 4393) has the money of the others in it. That part
-- (`byAnotherMinor`) is counted still when it begins anew, unless Finance has written this very payment off again.
CREATE FUNCTION public.rab_paid_by_another(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 WITH sent AS MATERIALIZED (SELECT s.id FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,NULL) s),
 same AS MATERIALIZED (SELECT p AS x UNION ALL SELECT o FROM public.rab_paid_for_the_same(p) o WHERE o.recipient_party_id=p.recipient_party_id AND o.currency=p.currency),
 off AS MATERIALIZED (
  SELECT d.payment_id,d.kind,d.recorded_at,d.id,sum(d.amount_minor) OVER (PARTITION BY d.payment_id ORDER BY d.recorded_at,d.id) AS total,coalesce((d.evidence->>'byAnotherMinor')::bigint,0) AS by_another
   FROM same s JOIN public.rab_finance_decisions d ON d.payment_id=(s.x).id AND d.kind IN ('debt_written_off','write_off_taken_back') AND d.paid_again_in IS NULL AND CASE WHEN d.payout_id IS NULL THEN (s.x).payout_id IS NULL ELSE d.payout_id IN (SELECT sent.id FROM sent) END
 ), last AS (SELECT o.recorded_at,o.id FROM off o WHERE o.kind='debt_written_off' ORDER BY 1 DESC,2 DESC LIMIT 1),
 then_ AS MATERIALIZED (SELECT o.* FROM off o JOIN last l ON (o.recorded_at,o.id)<=(l.recorded_at,l.id)),
 each AS MATERIALIZED (
  SELECT (s.x).id,(s.x).attempt_no,coalesce((SELECT o.total FROM then_ o WHERE o.payment_id=(s.x).id ORDER BY o.recorded_at DESC,o.id DESC LIMIT 1),0) AS off,
    greatest(0,CASE WHEN (s.x).payout_id IN (SELECT sent.id FROM sent) OR NOT public.rab_second_payment_waits(p.booking_id) THEN c.net_minor-c.held_minor ELSE 0 END
     -greatest(0,coalesce((SELECT t.level_minor FROM public.rab_charge_steps((s.x).id) t WHERE t.at<=l.recorded_at ORDER BY t.at DESC LIMIT 1),0))) AS came
   FROM last l CROSS JOIN same s CROSS JOIN LATERAL public.rab_charge_position(s.x) c
 )
 SELECT coalesce((SELECT greatest(0,least(e.off-e.came,(SELECT sum(greatest(0,o.came-o.off)) FROM each o)-coalesce((SELECT sum(greatest(0,o.off-o.came)) FROM each o WHERE o.attempt_no<e.attempt_no),0)))
   +coalesce((SELECT max(o.total+o.by_another) FROM then_ o WHERE o.payment_id=e.id AND NOT EXISTS(SELECT FROM then_ t WHERE t.payment_id=e.id AND t.kind='write_off_taken_back' AND (t.recorded_at,t.id)>(o.recorded_at,o.id))),0)-e.off
  FROM each e WHERE e.id=p.id),0)::bigint
$$;
-- 4393's function: what a write-off covers, and what one that is taken back had covered, both come from here.
DO $with$
DECLARE was text:=pg_get_functiondef('public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint)'::regprocedure); net_ text:=' SELECT c.net_minor-(';
BEGIN
 IF (length(was)-length(replace(was,net_,'')))/length(net_)<>1 THEN RAISE EXCEPTION 'rab_charge_with is not the one of 4393'; END IF;
 EXECUTE replace(was,net_,' SELECT public.rab_paid_by_another(p)+c.net_minor-(');
END $with$;

-- While nothing was written off: that dispute is won after all, so the charge has its money again. The other payment has been paid
-- out by then, less this debt, and the traveller has paid for both. What came back is held, as it was while the dispute was
-- lost, until Finance has decided again: the Buddy would otherwise get it with the next payout. While the other payment has
-- not left, that one waits, and this one is the Buddy's.
-- A charge whose decision stands went back whole. All it can still have is the Buddy's part of what the traveller has twice, and that
-- is held while the other payment has money: that one pays for the booking, and not both. Without any other it is the Buddy's.
-- Where Finance had decided about more than one of them, the first one is the Buddy's and the later ones wait.
CREATE FUNCTION public.rab_credit_waits(p public.rent_buddy_booking_payments) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 WITH said AS (SELECT DISTINCT coalesce(d.replaces_id,d.payment_id) AS id FROM public.rab_finance_decisions d JOIN public.rent_buddy_booking_payments x ON x.id=d.payment_id
   WHERE x.booking_id=p.booking_id AND d.kind IN ('duplicate_returned','duplicate_replacement'))
 SELECT CASE WHEN p.id IN (SELECT id FROM said) THEN EXISTS(SELECT FROM public.rab_paid_for_the_same(p) o WHERE public.rab_money_left(o)>0 AND public.rab_duplicate_standing(o.id)<>'settled'
   AND (public.rab_duplicate_standing(p.id)='settled'
     OR (o.id NOT IN (SELECT id FROM said) OR o.attempt_no<p.attempt_no) AND o.payout_id IN (SELECT s.id FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,NULL) s))) ELSE false END
$$;
-- What of a payment the planner on the server (payouts.ts) leaves out, by the payment's id: what confirmed transfers keep, and all of
-- one whose credit waits. It is the rule of the next function. Null: there is no such payment.
CREATE FUNCTION public.rab_kept_for_transfers(p_payment uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN public.rab_credit_waits(p) THEN p.amount_captured_minor ELSE public.rab_transfer_held(p) END FROM public.rent_buddy_booking_payments p WHERE p.id=p_payment
$$;
-- 4393's function: what a payout pays, and what it says it paid for each charge (4394), both come from here. What confirmed
-- transfers brought back is kept from the Buddy here as well, and comes off later earnings where it was paid out before.
DO $position$
DECLARE was text:=pg_get_functiondef('public.rab_charge_position(public.rent_buddy_booking_payments)'::regprocedure); then_ text:='CASE WHEN unknown THEN greatest(net,0) ELSE least(held+';
BEGIN
 IF (length(was)-length(replace(was,then_,'')))/length(then_)<>1 THEN RAISE EXCEPTION 'rab_charge_position is not the one of 4393'; END IF;
 EXECUTE replace(was,then_,'CASE WHEN unknown OR public.rab_credit_waits(p) THEN greatest(net,0) ELSE least(held+public.rab_transfer_held(p)+');
END $position$;
-- 4393's function: what came back to payments that were paid out is not the Buddy's while its transfer is not confirmed.
DO $balance$
DECLARE was text:=pg_get_functiondef('public.rab_payout_position(uuid,text,uuid)'::regprocedure); sent_ text:='-coalesce((SELECT sum(amount_minor) FROM sent),0)';
BEGIN
 IF (length(was)-length(replace(was,sent_,'')))/length(sent_)<>1 THEN RAISE EXCEPTION 'rab_payout_position is not the one of 4393'; END IF;
 EXECUTE replace(was,sent_,sent_||'-coalesce((SELECT sum(x.minor) FROM public.rab_transfers_waiting(p_party,p_currency,p_exclude) x),0)');
END $balance$;
-- 4394's guard, which has the same sum payment by payment (`settled`): a payout that leaves meanwhile did not pay what waits.
DO $settled$
DECLARE was text:=pg_get_functiondef('public.rab_payout_api_guard()'::regprocedure); off_ text:='FROM public.rab_write_offs(NEW.recipient_party_id,NEW.currency,NEW.id) w GROUP BY 1)';
BEGIN
 IF (length(was)-length(replace(was,off_,'')))/length(off_)<>1 THEN RAISE EXCEPTION 'rab_payout_api_guard is not the one of 4394'; END IF;
 EXECUTE replace(was,off_,'FROM (SELECT o.payment_id,o.standing FROM public.rab_write_offs(NEW.recipient_party_id,NEW.currency,NEW.id) o UNION ALL SELECT x.payment_id,-x.minor FROM public.rab_transfers_waiting(NEW.recipient_party_id,NEW.currency,NEW.id) x) w GROUP BY 1)');
END $settled$;
-- 4394's rollback takes that guard away, and 4394 applied once more brings one without this: the payouts would note wrong amounts
-- again, and nothing would say so. This function is there for its reference only. With it the database refuses to drop the
-- guard, so this file goes back before 4394 does.
CREATE FUNCTION public.rab_payout_guard_extended() RETURNS regprocedure LANGUAGE sql STABLE SET search_path=pg_catalog,public
 RETURN 'public.rab_payout_api_guard()'::regprocedure;
-- And 4393's list of what the Buddy owes for which payment: what waits does not pay for what another one took, and neither does
-- what a confirmed transfer keeps. A payment whose transfer was confirmed too late is not on it: that is no debt to write off.
DO $short$
DECLARE was text:=pg_get_functiondef('public.rab_charge_shortfalls(uuid,text)'::regprocedure); with_ text:=' WITH sent AS ('; worth_ text:='ELSE c.net_minor END AS worth';
 sum_ text:='(SELECT sum(worth) FROM charge)';
BEGIN
 IF (length(was)-length(replace(was,with_,'')))/length(with_)<>1 OR (length(was)-length(replace(was,worth_,'')))/length(worth_)<>1 OR (length(was)-length(replace(was,sum_,'')))/length(sum_)<>1 THEN RAISE EXCEPTION 'rab_charge_shortfalls is not the one of 4393'; END IF;
 EXECUTE replace(replace(replace(was,sum_,'(SELECT sum(charge.worth-CASE WHEN charge.payout IS NULL THEN 0 ELSE public.rab_transfer_held(charge.of) END) FROM charge)'),with_,' WITH waits AS MATERIALIZED (SELECT x.payment_id,x.minor FROM public.rab_transfers_waiting(p_party,p_currency,NULL) x), sent AS ('),worth_,'ELSE c.net_minor END-coalesce((SELECT x.minor FROM waits x WHERE x.payment_id=p.id),0) AS worth');
END $short$;

-- ── A refund that a write-off knew fails, and is made after all or paid by transfer ──
-- Finance wrote a debt off, and a refund was part of it. The refund fails at the bank, and the traveller is paid by bank transfer
-- instead, or the provider makes it on a second try. The write-off goes on covering that part (owner, 2026-12-23: "Yes, it stays
-- waived", and 2026-12-24 for the second try): the Buddy owes nothing again for it. Never more than was written off, and no refund
-- that was asked for later.
-- A write-off notes the refunds it knew (`knew`): each request with its amount, how much had gone back with them in all, and what
-- of the Buddy's part rested on transfers then. What takes the place of such a refund now: the transfers that keep something from
-- the Buddy, the same ones as in rab_transfer_held. With p_open what they can still come to: all that was entered, and the refunds
-- that nobody has repeated or closed, as long as the charge can still give them back. All of them, also when money given by hand
-- before covers what is owed: until Finance has decided, the provider can still make them.
-- With p_open also one that is made and that the charge's own total does not show yet, and what money given by hand had covered
-- and that is owed again.
CREATE FUNCTION public.rab_refunds_replaced(p public.rent_buddy_booking_payments,p_knew jsonb,p_refunded bigint,p_open boolean) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN (p_knew->>'refundedMinor')::bigint>p_refunded THEN least((p_knew->>'refundedMinor')::bigint-p_refunded,(
  SELECT CASE WHEN p_open THEN coalesce(sum(x.closed),0)+least(greatest(0,p.amount_captured_minor-p.amount_refunded_minor),coalesce(sum(x.undecided),0)+least(coalesce(sum(x.by_hand),0),(SELECT o.again_minor FROM public.rab_refund_position(p) o)))
      +least(coalesce(sum(x.made),0),greatest(0,(SELECT coalesce(sum(coalesce(r.amount_minor,p.amount_captured_minor)),0) FROM public.rab_refund_attempts(p.id) r WHERE r.state IN ('pending','succeeded'))-p.amount_refunded_minor)) ELSE coalesce(sum(least(x.closed,x.sent)),0) END
   FROM (SELECT CASE WHEN a.not_repeated_by IS NOT NULL AND a.state IN ('failed','canceled') THEN least(k.minor::bigint,a.paid_outside_minor) ELSE 0 END AS closed,
      CASE WHEN a.not_repeated_by IS NULL AND a.state<>'succeeded' THEN least(k.minor::bigint,coalesce(a.amount_minor,p.amount_captured_minor)) ELSE 0 END AS undecided,
      CASE WHEN a.not_repeated_by IS NOT NULL AND a.state IN ('failed','canceled') THEN least(greatest(0,k.minor::bigint-a.paid_outside_minor),a.given_up_by_hand_minor) ELSE 0 END AS by_hand,
      CASE WHEN a.state='succeeded' THEN least(k.minor::bigint,coalesce(a.amount_minor,p.amount_captured_minor)) ELSE 0 END AS made,
      (SELECT coalesce(sum(t.amount_minor),0) FROM public.rab_transfers(p.id) t WHERE t.refund_failed AND t.refund_id=a.id) AS sent
     FROM jsonb_each_text(p_knew->'refunds') k(request,minor) JOIN public.rab_refund_attempts(p.id) a ON regexp_replace(a.idempotency_key,':again:[0-9]{1,6}$','')=k.request) x)) ELSE 0 END::bigint
$$;
CREATE FUNCTION public.rab_write_off_kept(p public.rent_buddy_booking_payments,p_knew jsonb,p_refunded bigint,p_open boolean) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT public.rab_outside_kept(p,public.rab_refunds_replaced(p,p_knew,p_refunded,p_open))
$$;
-- How much of the refunds that a write-off knew stands: at least what has been refunded all the time since (rab_refunded_low, 4393).
-- Beyond that all that the charge has given back now, whether the provider made a refund on a second try or it was made by hand
-- in its place. Not what a refund of ours brought that the write-off did not know, and nothing in the place of one that Finance
-- closed since, except what money given by hand had covered then. What is still on its way or owed is in rab_refunds_replaced.
-- The lowest total cannot tell a refund that this server would send later from the ones that were known. It sends none for a payment
-- that the Buddy has been paid for (prior_payout_review) or that was lost.
CREATE FUNCTION public.rab_refunded_known(p public.rent_buddy_booking_payments,p_since timestamptz,p_refunded bigint,p_knew jsonb) RETURNS TABLE(refunded_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN (p_knew->>'refundedMinor')::bigint>l.refunded_minor THEN greatest(l.refunded_minor,(
  SELECT least(p.amount_refunded_minor-coalesce(sum(coalesce(a.amount_minor,p.amount_captured_minor)) FILTER(WHERE k.request IS NULL AND a.state IN ('pending','succeeded')),0),
     (p_knew->>'refundedMinor')::bigint-coalesce(sum(greatest(0,least(k.minor::bigint,(p_knew->>'refundedMinor')::bigint)-a.given_up_by_hand_minor)) FILTER(WHERE k.request IS NOT NULL AND a.not_repeated_by IS NOT NULL AND a.state IN ('failed','canceled')),0))
   FROM public.rab_refund_attempts(p.id) a LEFT JOIN jsonb_each_text(p_knew->'refunds') k(request,minor) ON k.request=regexp_replace(a.idempotency_key,':again:[0-9]{1,6}$','')))::bigint ELSE l.refunded_minor END
  FROM public.rab_refunded_low(p,p_since,p_refunded,0) l
$$;
-- What the next decision about this write-off has to know: all that the last one knew, without what Finance closed since for nothing, and
-- with p_now the refunds that stand. Without any refund there is nothing to remember, and the decision carries no such note.
CREATE FUNCTION public.rab_write_off_knows(p public.rent_buddy_booking_payments,p_payout uuid,p_again uuid,p_refunded bigint,p_now boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 WITH was AS (
  SELECT (SELECT jsonb_object_agg(k.request,m.minor) FILTER(WHERE m.minor>0) FROM jsonb_each_text(d.evidence->'knew'->'refunds') k(request,minor)
     LEFT JOIN public.rab_refund_attempts(p.id) a ON a.not_repeated_by IS NOT NULL AND a.state IN ('failed','canceled') AND k.request=regexp_replace(a.idempotency_key,':again:[0-9]{1,6}$','')
     CROSS JOIN LATERAL (SELECT least(k.minor::bigint,a.paid_outside_minor+a.given_up_by_hand_minor) AS minor) m) AS refunds,
    public.rab_refunds_replaced(p,d.evidence->'knew',l.refunded_minor,true) AS still FROM public.rab_finance_decisions d CROSS JOIN LATERAL public.rab_refunded_known(p,d.recorded_at,d.refunded_minor,d.evidence->'knew') l
   WHERE d.kind IN ('debt_written_off','write_off_taken_back') AND (d.payment_id,d.payout_id,d.paid_again_in) IS NOT DISTINCT FROM (p.id,p_payout,p_again) ORDER BY d.recorded_at DESC,d.id DESC LIMIT 1
 ), n AS (SELECT coalesce((SELECT was.still FROM was),0) AS still)
 SELECT jsonb_build_object('refundedMinor',p_refunded+n.still,'keptMinor',public.rab_outside_kept(p,n.still),'refunds',coalesce((SELECT was.refunds FROM was),'{}')||(
   SELECT coalesce(jsonb_object_agg(regexp_replace(a.idempotency_key,':again:[0-9]{1,6}$',''),coalesce(a.amount_minor,p.amount_captured_minor)),'{}') FROM public.rab_refund_attempts(p.id) a WHERE p_now AND a.state IN ('pending','succeeded'))) FROM n
$$;
-- 4393's functions. `standing` counts what is confirmed. What is not yet is no reason to take the write-off back: afterwards nothing
-- could bring it back. So whatever asks for that, or does it, goes by the most that can still stand (rab_write_offs_at_most).
DO $covers$
DECLARE part text[]; was text;
BEGIN
 FOREACH part SLICE 1 IN ARRAY ARRAY[
  ['public.rab_write_offs(uuid,text,uuid)','SELECT f.payment_id,f.payout_id,f.paid_again_in,f.losses,','SELECT f.evidence->''knew'' AS knew,f.payment_id,f.payout_id,f.paid_again_in,f.losses,'],
  ['public.rab_write_offs(uuid,text,uuid)','-public.rab_charge_with(p,d.losses,l.refunded_minor)) AS covers','-public.rab_charge_with(p,d.losses,l.refunded_minor)+CASE WHEN (d.knew->>''refundedMinor'')::bigint>l.refunded_minor THEN public.rab_write_off_kept(p,d.knew,l.refunded_minor,false) ELSE 0 END) AS covers'],
  ['public.rab_write_offs(uuid,text,uuid)','public.rab_refunded_low(p,d.recorded_at,d.refunded_minor,0) l','public.rab_refunded_known(p,d.recorded_at,d.refunded_minor,d.knew) l']] LOOP
  was:=pg_get_functiondef(part[1]::regprocedure);
  IF (length(was)-length(replace(was,part[2],'')))/length(part[2])<>1 THEN RAISE EXCEPTION '% is not the one of 4393',part[1]; END IF;
  EXECUTE replace(was,part[2],part[3]);
 END LOOP;
 EXECUTE replace(replace(pg_get_functiondef('public.rab_write_offs(uuid,text,uuid)'::regprocedure),'FUNCTION public.rab_write_offs(','FUNCTION public.rab_write_offs_at_most('),'l.refunded_minor,false)','l.refunded_minor,true)');
 FOREACH part SLICE 1 IN ARRAY ARRAY[
  ['public.rab_buddy_debt(uuid,text)','''unusedWriteOffMinor'',x.written_off-x.standing,','''unusedWriteOffMinor'',x.written_off-(SELECT coalesce(sum(m.standing),0)::bigint FROM public.rab_write_offs_at_most(p_party,p_currency,NULL) m),'],
  ['public.rab_loss_findings()','CROSS JOIN LATERAL public.rab_payout_position(w.party_id,w.currency,NULL) x WHERE x.written_off>x.standing',
   'CROSS JOIN LATERAL (SELECT sum(m.written_off)::bigint AS written_off,sum(m.standing)::bigint AS standing FROM public.rab_write_offs_at_most(w.party_id,w.currency,NULL) m) x WHERE x.written_off>x.standing'],
  ['public.rab_take_back(uuid,uuid,text,uuid,text,jsonb)','AS unused FROM public.rab_write_offs(p_party,p_currency,NULL) x','AS unused FROM public.rab_write_offs_at_most(p_party,p_currency,NULL) x'],
  ['public.rab_take_back(uuid,uuid,text,uuid,text,jsonb)','public.rab_refunded_low(p,d.recorded_at,d.refunded_minor,0) r','public.rab_refunded_known(p,d.recorded_at,d.refunded_minor,d.evidence->''knew'') r'],
  ['public.rab_take_back(uuid,uuid,text,uuid,text,jsonb)','public.rab_charge_with(p,known,refunded),public.rab_credit_payouts(','public.rab_charge_with(p,known,refunded)-(k.knew->>''keptMinor'')::bigint,public.rab_credit_payouts('],
  ['public.rab_take_back(uuid,uuid,text,uuid,text,jsonb)','p_evidence,before_ FROM public.rent_buddy_booking_payments p WHERE','p_evidence||CASE WHEN k.knew->''refunds''=''{}'' THEN ''{}'' ELSE jsonb_build_object(''knew'',k.knew) END||CASE WHEN k.other=0 THEN ''{}'' ELSE jsonb_build_object(''byAnotherMinor'',k.other) END,before_ FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL (SELECT public.rab_write_off_knows(p,w.payout_id,w.paid_again_in,refunded,false) AS knew,public.rab_paid_by_another(p) AS other) k WHERE'],
  ['public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)','EXISTS(SELECT FROM public.rab_write_offs(p_party','EXISTS(SELECT FROM public.rab_write_offs_at_most(p_party'],
  ['public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)','DECLARE before_ jsonb;','DECLARE knew jsonb; before_ jsonb;'],
  ['public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)',' INSERT INTO public.rab_finance_decisions(kind,',' knew:=public.rab_write_off_knows(p,short.payout_id,CASE WHEN p.payout_id<>short.payout_id THEN p.payout_id END,p.amount_refunded_minor,true);'||chr(10)||' INSERT INTO public.rab_finance_decisions(kind,'],
  ['public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)','p.amount_refunded_minor,short.net_minor,','p.amount_refunded_minor,short.net_minor-(knew->>''keptMinor'')::bigint,'],
  ['public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)','jsonb_build_object(''debtSeenMinor'',p_seen)','jsonb_build_object(''debtSeenMinor'',p_seen)||CASE WHEN knew->''refunds''=''{}'' THEN ''{}'' ELSE jsonb_build_object(''knew'',knew) END']] LOOP
  was:=pg_get_functiondef(part[1]::regprocedure);
  IF (length(was)-length(replace(was,part[2],'')))/length(part[2])<>1 THEN RAISE EXCEPTION '% is not the one of 4393',part[1]; END IF;
  EXECUTE replace(was,part[2],part[3]);
 END LOOP;
END $covers$;

REVOKE ALL ON FUNCTION public.rab_transfer_claims(text),public.rab_transfer_bookings(text),public.rab_transfers_moved(uuid,jsonb),public.rab_twice_standing(uuid),public.rab_full_refunds(uuid),public.rab_refund_short(public.rent_buddy_booking_payments),public.rab_all_outside(uuid),public.rab_refunds_replaced(public.rent_buddy_booking_payments,jsonb,bigint,boolean),public.rab_write_off_kept(public.rent_buddy_booking_payments,jsonb,bigint,boolean),public.rab_refunded_known(public.rent_buddy_booking_payments,timestamptz,bigint,jsonb),public.rab_write_off_knows(public.rent_buddy_booking_payments,uuid,uuid,bigint,boolean),public.rab_write_offs_at_most(uuid,text,uuid),public.rab_had_twice(uuid),public.rab_fee_basis(public.rent_buddy_booking_payments),public.rab_transfer_ended(public.rab_finance_decisions),public.rab_refund_opened_by(uuid),public.rab_outside_kept(public.rent_buddy_booking_payments,bigint),public.rab_transfer_open(public.rent_buddy_payment_refunds),public.rab_transfer_waits(uuid),public.rab_transfers_waiting(uuid,text,uuid),public.rab_payout_guard_extended(),public.rab_transfers(uuid),public.rab_booking_transfers(uuid),public.rab_unconfirmed_transfers(),public.rab_kept_for_transfers(uuid),public.rab_confirmed_outside(uuid),public.rab_transfer_held(public.rent_buddy_booking_payments),public.rab_with_transfers(public.rent_buddy_booking_payments),public.rab_confirm_transfer(uuid,uuid,bigint,text,text,date,text,uuid),public.rab_take_back_transfer(uuid,uuid,text),
 public.rab_attempts_as_made(uuid),public.rab_settle_made_refund(uuid,uuid,uuid,bigint,text,text),public.rab_reopen_refund(uuid,uuid,uuid,text),public.rab_refund_open_again(public.rent_buddy_payment_refunds,public.rent_buddy_payment_refunds),
 public.rab_own_booking(uuid,uuid),public.rab_money_left(public.rent_buddy_booking_payments),public.rab_payment_made_for(public.rent_buddy_booking_payments),public.rab_payment_was_for(public.rent_buddy_booking_payments),public.rab_paid_for_the_same(public.rent_buddy_booking_payments),public.rab_paid_by_another(public.rent_buddy_booking_payments),public.rab_debt_is_repaid(uuid),public.rab_credit_waits(public.rent_buddy_booking_payments),public.rab_refund_waits(public.rent_buddy_booking_payments),public.rab_duplicate_decision_stands(public.rab_finance_decisions),public.rab_duplicate_returned(uuid),public.rab_replacement_refused(uuid),public.rab_duplicate_standing(uuid),public.rab_finance_duplicate_decision(uuid),
 public.rab_payment_slot(public.rent_buddy_booking_payments),public.rab_second_payment_waits(uuid),public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb),
 public.rab_second_payment_payout_guard(),public.rab_second_payment_replacement_guard() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_twice_standing(uuid),public.rab_refund_short(public.rent_buddy_booking_payments),public.rab_write_off_kept(public.rent_buddy_booking_payments,jsonb,bigint,boolean),public.rab_refunded_known(public.rent_buddy_booking_payments,timestamptz,bigint,jsonb),public.rab_write_offs_at_most(uuid,text,uuid),public.rab_had_twice(uuid),public.rab_transfer_waits(uuid),public.rab_transfers_waiting(uuid,text,uuid),public.rab_booking_transfers(uuid),public.rab_unconfirmed_transfers(),public.rab_kept_for_transfers(uuid),public.rab_transfer_held(public.rent_buddy_booking_payments),public.rab_with_transfers(public.rent_buddy_booking_payments),public.rab_confirm_transfer(uuid,uuid,bigint,text,text,date,text,uuid),public.rab_take_back_transfer(uuid,uuid,text),
 public.rab_attempts_as_made(uuid),public.rab_settle_made_refund(uuid,uuid,uuid,bigint,text,text),public.rab_reopen_refund(uuid,uuid,uuid,text),public.rab_refund_open_again(public.rent_buddy_payment_refunds,public.rent_buddy_payment_refunds),
 public.rab_credit_waits(public.rent_buddy_booking_payments),public.rab_paid_by_another(public.rent_buddy_booking_payments),public.rab_finance_duplicate_decision(uuid),public.rab_second_payment_waits(uuid),public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb) TO service_role;
COMMIT;
