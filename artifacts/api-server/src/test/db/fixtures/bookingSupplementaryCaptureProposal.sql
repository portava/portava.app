-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a disposable database.
-- Contract: docs/qualification/booking-recovery/payment-contract-20261222.md.
--
-- Applied after bookingMaterialChangeProposal.sql (Chat 05: price revisions), bookingCaptureOutcomeProposal.sql (the
-- open-attempt rule, whose function body it replaces) and Finance's two answers (Chat 02), which this file only reads:
--   rab_finance_obligation(booking)          what the traveller still has to pay, for which revision, and which captures it counted
--   rab_finance_duplicate_decision(payment)  what was decided about a second capture
-- and after Finance's refusal to write off the loss of a payment that another one replaces (payment_replaced in rab_write_off_debt).
-- and its hold on what a dispute brings back that is won after the second payment has left (rab_credit_waits in rab_charge_position).
-- A first payment that had been paid out can be replaced, and without these two the Buddy could keep both.
-- Until Chat 02 has them, tests load a stand-in (bookingFinanceStandIn.sql). It does not use bookingCaptureRehearsal.sql and
-- cannot stand beside it: both decide what a second capture is.
--
--   * No amount is worked out here. A further charge needs four things that agree: the latest decided revision, Finance's
--     obligation for it, the traveller's authorization of exactly that amount, and an attempt that asks for nothing else.
--   * What the provider really took is always stored, on its own row. What it is (capture_class) is set here, once, and never
--     changes, whatever is refunded or decided later.
--   * A second capture can take the place of the payment it doubled only by Finance's decision, and that is a record of its
--     own beside the class. No refund alone does it.
--   * A further charge is checked when it is authorized, when its attempt is stored, and when it is cleared for capture, each
--     time under the booking's row lock.
BEGIN;
SET LOCAL lock_timeout='5s';

DO $pre$
BEGIN
 IF to_regclass('public.rab_material_changes') IS NULL OR to_regprocedure('public.rab_one_open_attempt()') IS NULL
   OR to_regprocedure('public.rab_finance_obligation(uuid)') IS NULL OR to_regprocedure('public.rab_finance_duplicate_decision(uuid)') IS NULL THEN
  RAISE EXCEPTION 'supplementary_capture_prerequisite_missing'; END IF;
 IF to_regprocedure('public.rab_debt_is_repaid(uuid)') IS NULL OR NOT EXISTS (SELECT FROM pg_proc
   WHERE oid=to_regprocedure('public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)') AND prosrc LIKE '%payment_replaced%')
 THEN RAISE EXCEPTION 'supplementary_capture_prerequisite_missing' USING HINT='rab_write_off_debt has to refuse a payment that was replaced.'; END IF;
 IF to_regprocedure('public.rab_credit_waits(public.rent_buddy_booking_payments)') IS NULL OR NOT EXISTS (SELECT FROM pg_proc
   WHERE oid=to_regprocedure('public.rab_charge_position(public.rent_buddy_booking_payments)') AND prosrc LIKE '%rab_credit_waits%')
 THEN RAISE EXCEPTION 'supplementary_capture_prerequisite_missing' USING HINT='rab_charge_position has to hold what a replaced payment gets back.'; END IF;
 -- Older versions of Finance's rules have all of the above as well. Only later ones have this.
 IF to_regprocedure('public.rab_paid_by_another(public.rent_buddy_booking_payments)') IS NULL OR NOT EXISTS (SELECT FROM pg_proc
   WHERE oid=to_regprocedure('public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint)') AND prosrc LIKE '%rab_paid_by_another%')
 THEN RAISE EXCEPTION 'supplementary_capture_prerequisite_missing' USING HINT='rab_charge_with has to take off a write-off what another payment for the same thing brings in later.'; END IF;
 -- And only the corrected one has both of these.
 IF to_regprocedure('public.rab_payment_was_for(public.rent_buddy_booking_payments)') IS NULL OR to_regprocedure('public.rab_payment_made_for(public.rent_buddy_booking_payments)') IS NULL
   OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.rab_paid_for_the_same(public.rent_buddy_booking_payments)') AND prosrc LIKE '%rab_payment_was_for%')
   OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.rab_payment_was_for(public.rent_buddy_booking_payments)') AND prosrc LIKE '%rab_payment_made_for%')
 THEN RAISE EXCEPTION 'supplementary_capture_prerequisite_missing' USING HINT='rab_paid_for_the_same has to know what a payment was taken for, also once it counts for nothing.'; END IF;
 IF to_regprocedure('public.rab_all_outside(uuid)') IS NULL THEN
  RAISE EXCEPTION 'supplementary_capture_prerequisite_missing' USING HINT='Finance has to say how much the traveller has outside the provider, by confirmed transfers and by what they have twice.'; END IF;
 IF to_regclass('public.rab_duplicate_capture_reports') IS NOT NULL THEN RAISE EXCEPTION 'capture_rehearsal_present'; END IF;
END $pre$;

LOCK TABLE public.rent_buddy_booking_payments IN SHARE ROW EXCLUSIVE MODE;

-- The traveller's authorization to be charged for one revision. It says which obligation it answers and the exact amounts.
CREATE TABLE public.rab_supplementary_charges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 -- The newest authorization of a revision is the one that counts. Other figures need a new one, and the old ones stay on record.
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 obligation_id uuid NOT NULL,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 original_payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 payer_id uuid NOT NULL,
 service_minor bigint NOT NULL CHECK (service_minor>0),
 total_minor bigint NOT NULL,
 currency text NOT NULL CHECK (currency='USD'),
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (id,booking_id),
 CHECK (total_minor>=service_minor)
);
CREATE INDEX rab_supplementary_charges_change ON public.rab_supplementary_charges(change_id,seq);
CREATE INDEX rab_supplementary_charges_booking ON public.rab_supplementary_charges(booking_id);
ALTER TABLE public.rab_supplementary_charges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_supplementary_charges FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_supplementary_charges TO service_role;

ALTER TABLE public.rent_buddy_booking_payments
 ADD COLUMN supplementary_charge_id uuid,
 ADD COLUMN capture_class text,
 ADD COLUMN capture_cleared_at timestamptz,
 ADD COLUMN capture_recorded_at timestamptz,
 ADD CONSTRAINT rbbp_supplement_of_booking FOREIGN KEY (supplementary_charge_id,booking_id)
  REFERENCES public.rab_supplementary_charges(id,booking_id) ON DELETE RESTRICT,
 ADD CONSTRAINT rbbp_capture_class CHECK (capture_class IN ('original','supplementary','duplicate','unauthorized')),
 ADD CONSTRAINT rbbp_supplement_class CHECK (capture_class IS NULL OR
   (capture_class IN ('supplementary','unauthorized') AND supplementary_charge_id IS NOT NULL)
   OR (capture_class='original' AND supplementary_charge_id IS NULL) OR capture_class='duplicate');

CREATE FUNCTION public.rab_payment_was_captured(p_captured bigint,p_state text) RETURNS boolean
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT p_captured>0 OR p_state IN ('succeeded','partially_refunded','refunded','disputed','reversed') $$;

-- Payments from before. One of each booking is its original: the one already paid out, else the oldest. Others stay as
-- they are and are named duplicates, so that Finance sees them. Nothing is deleted and nothing is refused.
WITH ranked AS (
 SELECT id,row_number() OVER (PARTITION BY booking_id ORDER BY (payout_id IS NOT NULL) DESC,created_at,attempt_no) AS n
 FROM public.rent_buddy_booking_payments WHERE amount_captured_minor>0)
UPDATE public.rent_buddy_booking_payments p SET capture_class=CASE r.n WHEN 1 THEN 'original' ELSE 'duplicate' END
FROM ranked r WHERE r.id=p.id;

-- A second capture that Finance has put in the place of the payment it doubled. The class stays what it was. A row says that
-- Finance approved this once (decision_id: the first approval). Whether it still holds is asked anew: rab_replacement_stands.
CREATE TABLE public.rab_payment_replacements (
 payment_id uuid PRIMARY KEY REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 replaces_id uuid NOT NULL UNIQUE REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 decision_id uuid NOT NULL UNIQUE,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (payment_id<>replaces_id)
);
ALTER TABLE public.rab_payment_replacements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payment_replacements FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payment_replacements TO service_role;

CREATE UNIQUE INDEX rbbp_one_original ON public.rent_buddy_booking_payments(booking_id) WHERE capture_class='original';
CREATE UNIQUE INDEX rbbp_one_supplementary ON public.rent_buddy_booking_payments(supplementary_charge_id) WHERE capture_class='supplementary';

-- Did all of this payment go back? By refunds, on the provider's own total; by transfers outside the provider that Finance has
-- confirmed with their reference (owner, 2026-12-22), and not by what was only entered when a failed refund was given up (4393);
-- by what the traveller has twice, because such a refund was made after all (owner, 2026-12-23: only what is missing is sent); or by a dispute the payer won at their bank (`reversed`), alone or with
-- those. More than all of it is all of it. A refund made by hand at the provider is on no record here: it counts, unless a
-- refund recorded here did not succeed and Finance has not closed it, because the total could then still include that one.
-- A loss that later evidence contradicts, or another dispute that is still open, is not a return.
CREATE FUNCTION public.rab_payment_returned(p_payment uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $returned$
 SELECT coalesce((SELECT o.amount_captured_minor>0 AND (r.back=o.amount_refunded_minor OR r.back<o.amount_refunded_minor AND r.undone=0) AND CASE
    WHEN o.state IN ('succeeded','partially_refunded','refunded') THEN o.amount_refunded_minor+r.outside>=o.amount_captured_minor
    WHEN o.state='reversed' THEN public.rab_dispute_lost(o.disputes) AND NOT public.rab_dispute_unsettled(o.disputes) AND o.amount_refunded_minor+r.outside+l.lost>=o.amount_captured_minor
    ELSE false END
  FROM public.rent_buddy_booking_payments o
  CROSS JOIN LATERAL (SELECT coalesce(sum(coalesce(f.amount_minor,o.amount_captured_minor)) FILTER (WHERE f.state='succeeded'),0) AS back,
    count(*) FILTER (WHERE f.state<>'succeeded' AND f.not_repeated_by IS NULL) AS undone,public.rab_all_outside(o.id) AS outside
   FROM public.rab_refund_attempts(o.id) f) r
  CROSS JOIN LATERAL (SELECT coalesce(sum((x.value->'accepted'->>'amountMinor')::bigint),0) AS lost FROM jsonb_each(o.disputes) x
    WHERE x.value->'accepted'->>'state'='lost' AND x.value->'accepted'->>'currency'=o.currency) l
  WHERE o.id=p_payment),false) $returned$;

-- Does the replacement still hold? Finance's decision of today has to say the same, and the replaced payment has to be gone,
-- with every one that it had replaced before. When a dispute is reopened Finance's old decision ends, and it does not come
-- back by itself: Finance decides anew.
CREATE FUNCTION public.rab_replacement_stands(p_payment uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $stands$
 WITH RECURSIVE before(id) AS (
  SELECT replaces_id FROM public.rab_payment_replacements WHERE payment_id=p_payment
  UNION SELECT r.replaces_id FROM before JOIN public.rab_payment_replacements r ON r.payment_id=before.id)
 SELECT coalesce((SELECT NOT EXISTS (SELECT FROM before WHERE NOT public.rab_payment_returned(before.id)) AND d.answer->>'outcome'='replacement' AND d.answer->>'decision' IS NOT NULL
   AND (d.answer->>'replaces')::uuid=r.replaces_id
  FROM public.rab_payment_replacements r CROSS JOIN LATERAL (SELECT public.rab_finance_duplicate_decision(r.payment_id) AS answer) d WHERE r.payment_id=p_payment),false) $stands$;

-- Is nothing about this payment under way or open? No refund that is unfinished, or failed and not closed, or made and not in the
-- charge's own total yet: that total comes a moment later. And no open dispute, also when only the payment's state says so.
CREATE FUNCTION public.rab_payment_quiet(p_payment uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $quiet$
 SELECT coalesce((SELECT p.state<>'disputed' AND NOT public.rab_dispute_unsettled(p.disputes) AND r.undone=0 AND r.back<=p.amount_refunded_minor
  FROM public.rent_buddy_booking_payments p
  CROSS JOIN LATERAL (SELECT coalesce(sum(coalesce(f.amount_minor,p.amount_captured_minor)) FILTER (WHERE f.state='succeeded'),0) AS back,
    count(*) FILTER (WHERE f.state<>'succeeded' AND f.not_repeated_by IS NULL) AS undone FROM public.rab_refund_attempts(p.id) f) r
  WHERE p.id=p_payment),false) $quiet$;

-- Does a payment that was replaced count again? Its money is back with us, and Finance has decided `returned` for everything
-- that had taken its place, and all of that is gone. Not while a refund or a dispute of it is open: whose money that is, is not
-- known yet. The record of the replacement stays.
CREATE FUNCTION public.rab_replacement_undone(p_replaced uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $undone$
 WITH RECURSIVE later(id) AS (
  SELECT payment_id FROM public.rab_payment_replacements WHERE replaces_id=p_replaced
  UNION SELECT r.payment_id FROM later JOIN public.rab_payment_replacements r ON r.replaces_id=later.id)
 SELECT EXISTS (SELECT FROM later) AND NOT public.rab_payment_returned(p_replaced) AND public.rab_payment_quiet(p_replaced)
  AND NOT EXISTS (SELECT FROM later WHERE public.rab_finance_duplicate_decision(later.id)->>'outcome' IS DISTINCT FROM 'returned' OR NOT public.rab_payment_returned(later.id))
  AND NOT EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE id=p_replaced AND capture_class='duplicate' AND NOT public.rab_replacement_stands(id)) $undone$;

-- Did a payment that was replaced and is itself all back stop being replaced? It is then what a booking's only payment would be:
-- what it still brings the Buddy is Finance's figure, which is nothing after an ordinary return, and their part of what the
-- traveller has twice (agreed with Finance, 2026-12-23). Only when everything that had taken its place went back and Finance
-- decided so, and nothing is open on any of them. Not after a dispute that was lost. It still pays for nothing: rab_counted_payment.
CREATE FUNCTION public.rab_replacements_gone(p_replaced uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $gone$
 WITH RECURSIVE later(id) AS (
  SELECT payment_id FROM public.rab_payment_replacements WHERE replaces_id=p_replaced
  UNION SELECT r.payment_id FROM later JOIN public.rab_payment_replacements r ON r.replaces_id=later.id)
 SELECT EXISTS (SELECT FROM later) AND public.rab_payment_returned(p_replaced) AND public.rab_payment_quiet(p_replaced)
  AND NOT EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE id=p_replaced AND public.rab_dispute_lost(disputes))
  AND NOT EXISTS (SELECT FROM later WHERE public.rab_finance_duplicate_decision(later.id)->>'outcome' IS DISTINCT FROM 'returned'
   OR NOT public.rab_payment_returned(later.id) OR NOT public.rab_payment_quiet(later.id)) $gone$;

-- Why this captured payment cannot be put into a payout, or null. An integrity rule and not a decision to pay out: Finance's
-- planner reads it to leave the payment out, and the guards below hold it.
CREATE FUNCTION public.rab_payment_payout_refusal(p_payment uuid) RETURNS text
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $refusal$
 SELECT CASE WHEN p.capture_class IN ('duplicate','unauthorized') AND NOT public.rab_replacement_stands(p.id) THEN 'duplicate_capture_unresolved'
   WHEN EXISTS (SELECT FROM public.rab_payment_replacements WHERE replaces_id=p.id) AND NOT public.rab_replacement_undone(p.id) AND NOT public.rab_replacements_gone(p.id) THEN 'payment_replaced' END
 FROM public.rent_buddy_booking_payments p WHERE p.id=p_payment $refusal$;

-- The payment that pays for the booking itself: its original, or the last one that Finance put in its place.
-- The server may ask it, and what it reads it may not: Finance's rules and the ones above are nobody's to call.
CREATE FUNCTION public.rab_counted_payment(p_booking uuid) RETURNS uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $counted$
 WITH RECURSIVE t(id,n) AS (
  SELECT id,0 FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking AND capture_class='original'
  UNION ALL SELECT r.payment_id,t.n+1 FROM t JOIN public.rab_payment_replacements r ON r.replaces_id=t.id WHERE NOT public.rab_replacement_undone(t.id))
 SELECT id FROM t ORDER BY n DESC LIMIT 1 $counted$;

-- May a coordinated booking (4232) be charged at this agreed price? Null when it may, and for every other booking. Its payer
-- attested one amount. A lower price stays within it. A higher one was accepted by the same person, but not attested: whether
-- that is enough is the owner's to decide, and until then it is refused. On a Trail the stop counts as paid only at the price
-- of its plan (4305), so another price is not taken there at all.
CREATE FUNCTION public.rab_reserved_price_refusal(p_booking uuid,p_price bigint,p_currency text) RETURNS text
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $reserved$
DECLARE op public.rab_owner_operations;
BEGIN
 SELECT * INTO op FROM public.rab_owner_operations WHERE booking_id=p_booking AND state IN ('held','executing','confirmed') ORDER BY generation DESC,quote DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op.state<>'confirmed' OR NOT EXISTS (SELECT FROM public.rab_payer_reservations r JOIN public.rent_buddy_bookings b ON b.id=p_booking AND b.traveler_id=r.payer
   WHERE r.operation=op.id AND r.booking_id=b.id AND r.payer=op.payer AND r.amount_minor=op.amount_minor
     AND op.buddy=b.buddy_id AND (b.rab_quote_version IS NULL OR op.quote=b.rab_quote_version)
     AND r.approval=op.approval AND r.reservation=op.reservation AND r.valid_until=op.valid_until
     AND r.currency=p_currency AND r.amount_minor>=p_price) THEN RETURN 'fresh_payer_approval_required'; END IF;
 IF p_price<>op.amount_minor AND EXISTS (SELECT FROM public.trail_mixed_recoveries t WHERE t.rab=op.id) THEN RETURN 'trail_booking_price_changed'; END IF;
 RETURN NULL;
END $reserved$;

-- Why this revision cannot be charged now, or null. The caller holds the booking's row lock. `p_payment` is the attempt
-- that asks, if there is one. p_charge: the authorization that has to cover it, or null to ask before there is one.
CREATE FUNCTION public.rab_supplement_problem(p_booking uuid,p_change uuid,p_payment uuid,p_charge uuid) RETURNS text
 LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $problem$
DECLARE b public.rent_buddy_bookings; c public.rab_material_changes; o public.rent_buddy_booking_payments; f jsonb;
 s public.rab_supplementary_charges; why text;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change AND booking_id=p_booking;
 IF c.id IS NULL THEN RETURN 'price_revision_not_found'; END IF;
 IF c.outcome NOT IN ('accepted','applied') THEN RETURN 'price_revision_not_accepted'; END IF;
 IF c.outcome='accepted' AND c.decided_by IS DISTINCT FROM b.traveler_id THEN RETURN 'price_revision_not_authorized'; END IF;
 -- A lower price asks for nothing by itself. It can leave something to pay only below an increase this traveller accepted.
 IF NOT EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='accepted' AND m.decided_by=b.traveler_id
   AND m.seq<=c.seq AND m.revised_minor>m.original_minor AND m.revised_minor>=c.revised_minor) THEN RETURN 'price_revision_not_accepted'; END IF;
 IF EXISTS (SELECT FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome IN ('open','needs_review')) THEN RETURN 'price_revision_under_review'; END IF;
 IF b.rab_settlement_hold OR NOT (b.status::text IN ('confirmed','scheduled') OR b.status::text='in_progress' AND b.rab_handoff_started_at IS NOT NULL)
 THEN RETURN 'booking_not_payable'; END IF;
 -- The revision that decided the price last. Later terms at the same price leave the amount, and so the obligation, as they were.
 IF EXISTS (SELECT FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome IN ('accepted','applied') AND seq>c.seq AND revised_minor<>original_minor) THEN RETURN 'price_revision_superseded'; END IF;
 IF EXISTS (SELECT FROM public.rab_supplementary_charges x JOIN public.rent_buddy_booking_payments p ON p.supplementary_charge_id=x.id
   WHERE x.change_id=c.id AND p.capture_class='supplementary') THEN RETURN 'supplementary_charge_paid'; END IF;
 -- A second capture waits for Finance's decision, also when the provider says that all of it went back.
 -- A replacement has to be on record and to hold, or to have been undone. In a chain the last one says it for all.
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments x CROSS JOIN LATERAL (SELECT public.rab_finance_duplicate_decision(x.id)->>'outcome' AS outcome) d
   WHERE x.booking_id=p_booking AND x.id IS DISTINCT FROM p_payment AND x.capture_class IN ('duplicate','unauthorized')
   AND (d.outcome IS NULL OR d.outcome='replacement' AND NOT EXISTS (SELECT FROM public.rab_payment_replacements WHERE payment_id=x.id)))
  OR EXISTS (SELECT FROM public.rab_payment_replacements r JOIN public.rent_buddy_booking_payments x ON x.id=r.payment_id
   WHERE x.booking_id=p_booking AND NOT EXISTS (SELECT FROM public.rab_payment_replacements n WHERE n.replaces_id=r.payment_id)
   AND NOT public.rab_replacement_stands(r.payment_id)
   AND NOT EXISTS (WITH RECURSIVE before(id) AS (SELECT r.replaces_id UNION SELECT q.replaces_id FROM before JOIN public.rab_payment_replacements q ON q.payment_id=before.id)
     SELECT FROM before WHERE public.rab_replacement_undone(before.id))) THEN RETURN 'duplicate_capture_unresolved'; END IF;
 -- What Finance decided to return has to have arrived as well.
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments x WHERE x.booking_id=p_booking AND x.id IS DISTINCT FROM p_payment AND x.capture_class IN ('duplicate','unauthorized')
   AND public.rab_finance_duplicate_decision(x.id)->>'outcome'='returned' AND NOT public.rab_payment_returned(x.id)) THEN RETURN 'refund_not_settled'; END IF;
 SELECT * INTO o FROM public.rent_buddy_booking_payments WHERE id=public.rab_counted_payment(p_booking);
 -- It may have gone back in full, after a lower price: what is to be paid now is Finance's to say.
 IF o.id IS NULL OR o.state NOT IN ('succeeded','partially_refunded','refunded') OR o.amount_captured_minor<>o.amount_minor THEN RETURN 'original_payment_not_settled'; END IF;
 why:=public.rab_reserved_price_refusal(p_booking,c.revised_minor,o.currency);
 IF why IS NOT NULL THEN RETURN why; END IF;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking AND p.id IS DISTINCT FROM p_payment
   AND public.rab_attempt_may_still_be_taken(p)) THEN RETURN 'earlier_payment_outcome_required'; END IF;
 -- Finance's answer. It has to be about this revision, and to know every capture there is.
 f:=public.rab_finance_obligation(p_booking);
 IF f IS NULL OR f->>'held' IS NOT NULL THEN RETURN 'finance_obligation_required'; END IF;
 IF (f->>'change')::uuid IS DISTINCT FROM c.id OR (SELECT coalesce(array_agg(id ORDER BY id),'{}') FROM public.rent_buddy_booking_payments
   WHERE booking_id=p_booking AND capture_class IS NOT NULL) IS DISTINCT FROM (SELECT coalesce(array_agg(x::uuid ORDER BY x::uuid),'{}')
   FROM jsonb_array_elements_text(CASE jsonb_typeof(f->'counted') WHEN 'array' THEN f->'counted' ELSE '[]' END) x) THEN RETURN 'finance_obligation_stale'; END IF;
 IF coalesce((f->>'service_minor')::bigint,0)=0 THEN RETURN CASE WHEN coalesce((f->>'refund_minor')::bigint,0)>0 THEN 'refund_with_finance' ELSE 'nothing_outstanding' END; END IF;
 -- Owner: the additional payment comes after the refund settles. Finance names a refund until it has arrived.
 IF coalesce((f->>'refund_minor')::bigint,0)<>0 THEN RETURN 'refund_not_settled'; END IF;
 IF (f->>'service_minor')::bigint<0 OR (f->>'service_minor')::bigint>c.revised_minor OR (f->>'obligation')::uuid IS NULL
   OR f->>'currency' IS DISTINCT FROM c.currency OR f->>'currency' IS DISTINCT FROM o.currency THEN RETURN 'finance_obligation_invalid'; END IF;
 SELECT * INTO s FROM public.rab_supplementary_charges WHERE change_id=c.id ORDER BY seq DESC LIMIT 1;
 IF p_charge IS NOT NULL AND (s.id IS DISTINCT FROM p_charge OR s.obligation_id<>(f->>'obligation')::uuid OR s.service_minor<>(f->>'service_minor')::bigint OR s.currency<>f->>'currency'
   OR s.original_payment_id<>o.id OR s.payer_id<>b.traveler_id) THEN RETURN 'supplementary_charge_changed'; END IF;
 RETURN NULL;
END $problem$;

-- The payment service ends it at the provider before it opens another (checkout.ts).
CREATE FUNCTION public.rab_end_supplement_attempt(p_payment uuid) RETURNS void LANGUAGE sql SET search_path=pg_catalog,public AS $$
 UPDATE public.rent_buddy_booking_payments SET provider_cancel_owed=true,updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond') WHERE id=p_payment $$;

-- What the traveller would be asked to authorize for this revision, or why nothing can be. An open
-- attempt under figures that no longer hold is marked to be ended at the provider; nothing else is changed.
CREATE FUNCTION public.rab_supplement_due(p_booking uuid,p_actor uuid,p_change uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $due$
DECLARE b public.rent_buddy_bookings; f jsonb; s public.rab_supplementary_charges; why text; mine uuid;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND OR p_actor IS DISTINCT FROM b.traveler_id THEN RETURN jsonb_build_object('refused','price_revision_not_found'); END IF;
 SELECT * INTO s FROM public.rab_supplementary_charges WHERE change_id=p_change ORDER BY seq DESC LIMIT 1;
 -- An attempt for this revision may be open: it is resumed, and it is not a reason to refuse.
 SELECT p.id INTO mine FROM public.rent_buddy_booking_payments p JOIN public.rab_supplementary_charges x ON x.id=p.supplementary_charge_id
  WHERE x.change_id=p_change AND NOT p.provider_cancel_owed AND public.rab_attempt_may_still_be_taken(p) LIMIT 1;
 why:=public.rab_supplement_problem(p_booking,p_change,mine,NULL);
 IF why IS NOT NULL THEN
  -- Its open attempt must not be paid any more. Only while an answer is awaited does it stay, and wait too.
  IF mine IS NOT NULL AND why NOT IN ('price_revision_under_review','finance_obligation_stale','earlier_payment_outcome_required') THEN PERFORM public.rab_end_supplement_attempt(mine); END IF;
  RETURN jsonb_build_object('refused',why);
 END IF;
 -- Does the newest authorization still say what holds now? Otherwise the traveller is asked again, once its attempt is over.
 IF s.id IS NOT NULL AND public.rab_supplement_problem(p_booking,p_change,mine,s.id) IS NOT NULL THEN
  IF mine IS NOT NULL THEN PERFORM public.rab_end_supplement_attempt(mine); RETURN jsonb_build_object('refused','earlier_payment_outcome_required'); END IF;
  s:=NULL;
 END IF;
 f:=public.rab_finance_obligation(p_booking);
 RETURN jsonb_build_object('obligation',f->>'obligation','service_minor',(f->>'service_minor')::bigint,'currency',f->>'currency','charge',s.id,'total_minor',s.total_minor,'open_payment',mine);
END $due$;

-- Asks for every open attempt of a booking whether it may still be paid, and marks it to be ended when not. For Finance as
-- well, in the transaction in which a refund becomes owed or an obligation changes: no price decision tells us of those.
CREATE FUNCTION public.rab_supplement_recheck(p_booking uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $recheck$
DECLARE x record;
BEGIN
 FOR x IN SELECT s.change_id,b.traveler_id FROM public.rent_buddy_booking_payments p JOIN public.rab_supplementary_charges s ON s.id=p.supplementary_charge_id
   JOIN public.rent_buddy_bookings b ON b.id=p.booking_id
   WHERE p.booking_id=p_booking AND NOT p.provider_cancel_owed AND public.rab_attempt_may_still_be_taken(p)
 LOOP PERFORM public.rab_supplement_due(p_booking,x.traveler_id,x.change_id); END LOOP;
END $recheck$;

-- For the sweep: the next few attempts that are extra charges or are to be ended, by their id, and whether each is to be
-- ended now. A booking that somebody else holds is looked at the next time.
CREATE FUNCTION public.rab_attempts_to_end(p_after uuid DEFAULT NULL,p_limit integer DEFAULT 20) RETURNS TABLE(payment_id uuid,booking_id uuid,owed boolean)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $sweep$
DECLARE x record; failed boolean;
BEGIN
 FOR x IN SELECT p.id,p.booking_id AS booking,p.provider_cancel_owed AS marked FROM public.rent_buddy_booking_payments p
   WHERE (p_after IS NULL OR p.id>p_after) AND (p.supplementary_charge_id IS NOT NULL OR p.provider_cancel_owed) AND public.rab_attempt_may_still_be_taken(p)
   ORDER BY p.id LIMIT least(greatest(p_limit,1),100)
 LOOP
  failed:=false;
  IF NOT x.marked THEN
   PERFORM FROM public.rent_buddy_bookings b WHERE b.id=x.booking FOR UPDATE SKIP LOCKED;
   -- One booking that cannot be worked out does not stop the others. Its `owed` is null, and the caller reports it.
   IF FOUND THEN BEGIN PERFORM public.rab_supplement_recheck(x.booking); EXCEPTION WHEN OTHERS THEN failed:=true; END; END IF;
  END IF;
  payment_id:=x.id; booking_id:=x.booking;
  SELECT CASE WHEN NOT failed THEN p.provider_cancel_owed END INTO owed FROM public.rent_buddy_booking_payments p WHERE p.id=x.id;
  RETURN NEXT;
 END LOOP;
END $sweep$;

-- The traveller authorizes exactly this: the obligation, its amount, and the total with tax that was shown. Sent again, it
-- answers with the same authorization. Figures that are not Finance's are refused. Another total (the tax changed) is a new
-- authorization, once an attempt for the old total is over.
CREATE FUNCTION public.rab_authorize_supplement(p_booking uuid,p_actor uuid,p_change uuid,p_obligation uuid,p_service_minor bigint,p_total_minor bigint,p_currency text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $authorize$
DECLARE due jsonb;
BEGIN
 due:=public.rab_supplement_due(p_booking,p_actor,p_change);
 IF due->>'refused' IS NOT NULL THEN RETURN due; END IF;
 IF (due->>'obligation')::uuid IS DISTINCT FROM p_obligation OR (due->>'service_minor')::bigint IS DISTINCT FROM p_service_minor
   OR due->>'currency' IS DISTINCT FROM p_currency OR p_total_minor IS NULL OR p_total_minor<p_service_minor THEN RETURN jsonb_build_object('refused','supplementary_charge_changed'); END IF;
 IF due->>'charge' IS NULL OR (due->>'total_minor')::bigint<>p_total_minor THEN
  IF due->>'open_payment' IS NOT NULL THEN
   PERFORM public.rab_end_supplement_attempt((due->>'open_payment')::uuid);
   RETURN jsonb_build_object('refused','earlier_payment_outcome_required');
  END IF;
  INSERT INTO public.rab_supplementary_charges(change_id,obligation_id,booking_id,original_payment_id,payer_id,service_minor,total_minor,currency)
  VALUES (p_change,p_obligation,p_booking,public.rab_counted_payment(p_booking),p_actor,p_service_minor,p_total_minor,p_currency);
 END IF;
 RETURN public.rab_supplement_due(p_booking,p_actor,p_change);
END $authorize$;

-- The last check, directly before the provider is asked to confirm: the provider captures by itself after that.
CREATE FUNCTION public.rab_clear_supplement_capture(p_payment uuid,p_actor uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $clear$
DECLARE p public.rent_buddy_booking_payments; s public.rab_supplementary_charges; why text; at_booking uuid; marked_at timestamptz; saved_at timestamptz;
BEGIN
 SELECT booking_id INTO at_booking FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 PERFORM FROM public.rent_buddy_bookings WHERE id=at_booking FOR UPDATE;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 SELECT * INTO s FROM public.rab_supplementary_charges WHERE id=p.supplementary_charge_id;
 IF s.id IS NULL OR s.payer_id IS DISTINCT FROM p_actor THEN RETURN jsonb_build_object('refused','no_open_payment'); END IF;
 IF p.capture_class IS NOT NULL THEN RETURN jsonb_build_object('refused','supplementary_charge_paid'); END IF;
 IF p.state<>'awaiting_payment' OR p.intent_ref IS NULL OR p.provider_cancel_owed THEN RETURN jsonb_build_object('refused','no_open_payment'); END IF;
 why:=public.rab_supplement_problem(p.booking_id,s.change_id,p.id,s.id);
 IF why IS NULL AND (p.service_minor<>s.service_minor OR p.amount_minor<>s.total_minor OR p.currency<>s.currency OR p.tip_minor<>0) THEN why:='supplementary_charge_changed'; END IF;
 IF why IS NOT NULL THEN RETURN jsonb_build_object('refused',why); END IF;
 marked_at:=clock_timestamp();
 UPDATE public.rent_buddy_booking_payments SET capture_cleared_at=marked_at WHERE id=p.id
   RETURNING capture_cleared_at INTO saved_at;
 IF NOT FOUND OR saved_at IS DISTINCT FROM marked_at THEN RAISE EXCEPTION 'capture_clearance_not_saved'; END IF;
 RETURN jsonb_build_object('cleared',p.id);
END $clear$;

-- The same last check for the booking's first payment, directly before the provider is asked to take it. The booking is held
-- first, as a price decision does, so that one of the two comes after the other.
CREATE FUNCTION public.rab_clear_first_capture(p_payment uuid,p_actor uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $first$
DECLARE p public.rent_buddy_booking_payments; b public.rent_buddy_bookings; at_booking uuid; marked_at timestamptz; saved_at timestamptz; price bigint;
BEGIN
 SELECT booking_id INTO at_booking FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=at_booking FOR UPDATE;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 IF p.id IS NULL OR p.supplementary_charge_id IS NOT NULL OR b.traveler_id IS DISTINCT FROM p_actor THEN RETURN jsonb_build_object('refused','no_open_payment'); END IF;
 IF p.capture_class IS NOT NULL OR EXISTS (SELECT FROM public.rent_buddy_booking_payments x WHERE x.booking_id=b.id AND x.id<>p.id
   AND public.rab_payment_was_captured(x.amount_captured_minor,x.state)) THEN RETURN jsonb_build_object('refused','booking_already_captured'); END IF;
 -- After that: this answer says that no charge was made.
 UPDATE public.rent_buddy_booking_payments x SET provider_cancel_owed=true,updated_at=greatest(clock_timestamp(),x.updated_at+interval '1 millisecond')
 WHERE x.id=p.id AND public.rab_first_attempt_outdated(x);
 IF b.payment_mode::text IS DISTINCT FROM 'full_in_app' THEN RETURN jsonb_build_object('refused','payment_not_in_app'); END IF;
 price:=public.rab_first_price(b.id);
 IF p.service_minor IS DISTINCT FROM price THEN RETURN jsonb_build_object('refused','price_revision_superseded'); END IF;
 IF b.rab_settlement_hold OR NOT (b.status::text IN ('confirmed','scheduled') OR b.status::text='in_progress' AND b.rab_handoff_started_at IS NOT NULL)
 THEN RETURN jsonb_build_object('refused','booking_not_payable'); END IF;
 IF p.state<>'awaiting_payment' OR p.intent_ref IS NULL OR p.provider_cancel_owed THEN RETURN jsonb_build_object('refused','no_open_payment'); END IF;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments x WHERE x.booking_id=b.id AND x.id<>p.id AND public.rab_attempt_may_still_be_taken(x))
 THEN RETURN jsonb_build_object('refused','earlier_payment_outcome_required'); END IF;
 marked_at:=clock_timestamp();
 UPDATE public.rent_buddy_booking_payments SET capture_cleared_at=marked_at WHERE id=p.id
   RETURNING capture_cleared_at INTO saved_at;
 IF NOT FOUND OR saved_at IS DISTINCT FROM marked_at THEN RAISE EXCEPTION 'capture_clearance_not_saved'; END IF;
 RETURN jsonb_build_object('cleared',p.id);
END $first$;

-- Every new attempt. Replaces the body in bookingCaptureOutcomeProposal.sql. A row that repeats a key or an attempt number is
-- left to the unique constraint, so that a double press is answered as one.
CREATE OR REPLACE FUNCTION public.rab_one_open_attempt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $open$
DECLARE s public.rab_supplementary_charges; o public.rent_buddy_booking_payments; why text; price bigint;
BEGIN
 PERFORM FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE idempotency_key=NEW.idempotency_key
   OR (booking_id=NEW.booking_id AND attempt_no=NEW.attempt_no)) THEN RETURN NEW; END IF;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=NEW.booking_id AND p.id<>NEW.id AND public.rab_attempt_may_still_be_taken(p))
 THEN RAISE EXCEPTION 'earlier_payment_outcome_required'
   USING HINT='An earlier attempt for this booking can still be captured. End it at the provider, or read its outcome, first.'; END IF;
 IF NEW.supplementary_charge_id IS NULL THEN
  IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=NEW.booking_id AND p.id<>NEW.id
    AND public.rab_payment_was_captured(p.amount_captured_minor,p.state))
  THEN RAISE EXCEPTION 'booking_already_captured' USING HINT='An earlier attempt for this booking was paid. A booking is paid for once.'; END IF;
  -- A booking may already have a reviewed price before the first revision.
  -- On an unreviewed rebooking the current booking total is authoritative.
  price:=public.rab_first_price(NEW.booking_id);
  IF price IS DISTINCT FROM NEW.service_minor THEN
   RAISE EXCEPTION 'price_revision_superseded' USING HINT='This charge does not match the agreed booking price.'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO s FROM public.rab_supplementary_charges WHERE id=NEW.supplementary_charge_id AND booking_id=NEW.booking_id;
 IF s.id IS NULL THEN RAISE EXCEPTION 'price_revision_not_found'; END IF;
 why:=public.rab_supplement_problem(NEW.booking_id,s.change_id,NEW.id,s.id);
 IF why IS NOT NULL THEN RAISE EXCEPTION '%',why; END IF;
 SELECT * INTO STRICT o FROM public.rent_buddy_booking_payments WHERE id=s.original_payment_id;
 IF NEW.service_minor<>s.service_minor OR NEW.amount_minor<>s.total_minor OR NEW.currency<>s.currency OR NEW.currency<>o.currency OR NEW.tip_minor<>0
   OR NEW.recipient_party_id<>o.recipient_party_id THEN RAISE EXCEPTION 'supplementary_charge_changed'; END IF;
 RETURN NEW;
END $open$;

-- What a capture is. Runs last of the BEFORE triggers. It refuses no money that the provider took. A clearance counts while
-- the attempt stands: once it was declined or ended, a later capture is judged by what holds then.
CREATE FUNCTION public.rab_classify_capture() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $classify$
DECLARE s public.rab_supplementary_charges;
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.capture_class IN ('supplementary','duplicate','unauthorized') THEN RAISE EXCEPTION 'capture_history_required'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='INSERT' THEN NEW.capture_class:=NULL; NEW.capture_cleared_at:=NULL; NEW.capture_recorded_at:=NULL;
 ELSE
  IF NEW.supplementary_charge_id IS DISTINCT FROM OLD.supplementary_charge_id THEN RAISE EXCEPTION 'supplementary_charge_fixed'; END IF;
  IF NEW.capture_class IS DISTINCT FROM OLD.capture_class OR NEW.capture_recorded_at IS DISTINCT FROM OLD.capture_recorded_at THEN RAISE EXCEPTION 'capture_class_fixed'; END IF;
  IF OLD.capture_class IN ('supplementary','duplicate','unauthorized') AND (NEW.booking_id<>OLD.booking_id OR NEW.intent_ref IS DISTINCT FROM OLD.intent_ref
    OR NEW.amount_captured_minor<OLD.amount_captured_minor) THEN RAISE EXCEPTION 'capture_history_required'; END IF;
 END IF;
 -- A clearance ends when the attempt is to be ended while the payer still has to act at their bank: nothing was under way.
 -- One that the provider is already working on keeps it, and its outcome decides.
 IF NEW.capture_class IS NULL AND NEW.provider_cancel_owed AND NEW.intent_state='requires_action' THEN NEW.capture_cleared_at:=NULL; END IF;
 IF NEW.capture_class IS NULL AND NEW.amount_captured_minor>0 THEN
  NEW.capture_recorded_at:=clock_timestamp();
  -- No lock on the booking: the writer holds this payment already, and everybody else takes the booking first. When two
  -- captures land together, a unique index refuses the later one, and its redelivery finds the first.
  IF NEW.supplementary_charge_id IS NULL THEN
   NEW.capture_class:=CASE WHEN EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=NEW.booking_id AND id<>NEW.id
     AND capture_class='original') THEN 'duplicate' ELSE 'original' END;
  ELSE
   SELECT * INTO s FROM public.rab_supplementary_charges WHERE id=NEW.supplementary_charge_id;
   -- One revision is paid for once, whichever authorization it was. Two captures at the same moment take turns here.
   PERFORM pg_advisory_xact_lock(hashtextextended('rab_supplement:'||s.change_id,0));
   NEW.capture_class:=CASE
    WHEN EXISTS (SELECT FROM public.rent_buddy_booking_payments x JOIN public.rab_supplementary_charges y ON y.id=x.supplementary_charge_id
      WHERE y.change_id=s.change_id AND x.id<>NEW.id AND x.capture_class='supplementary') THEN 'duplicate'
    WHEN NEW.amount_captured_minor<>NEW.amount_minor THEN 'unauthorized'
    WHEN NEW.capture_cleared_at IS NOT NULL AND TG_OP='UPDATE' AND OLD.state NOT IN ('failed','canceled') OR public.rab_supplement_problem(NEW.booking_id,s.change_id,NEW.id,s.id) IS NULL THEN 'supplementary'
    ELSE 'unauthorized' END;
  END IF;
 END IF;
 -- Whether it is paid out is Finance's to decide. Here: never a second capture without a recorded replacement, and never
 -- the payment that was replaced. The first payment has to be gone still: a refund can fail and a lost dispute be reopened.
 -- A payout that has left is a fact: recording which payments it paid (4394, rab_reconcile_payout) is never refused.
 IF NEW.payout_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.payout_id IS DISTINCT FROM OLD.payout_id)
   AND (public.rab_payment_payout_refusal(NEW.id) IS NOT NULL OR TG_OP='INSERT' AND NEW.capture_class IN ('duplicate','unauthorized'))
   AND NOT EXISTS (SELECT FROM public.rent_buddy_monthly_payouts WHERE id=NEW.payout_id AND state IN ('requested','pending','in_transit','paid'))
 THEN RAISE EXCEPTION 'duplicate_capture_reconciliation_required'; END IF;
 RETURN NEW;
END $classify$;
CREATE TRIGGER zz_rab_classify_capture BEFORE INSERT OR UPDATE OR DELETE ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_classify_capture();

-- A payout can have been planned before one of its payments was held. Asked again directly before it is sent.
CREATE FUNCTION public.rab_payout_capture_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $dispatch$
BEGIN
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE (p.payout_id=NEW.id OR p.id=ANY(NEW.booking_payment_ids)) AND public.rab_payment_payout_refusal(p.id) IS NOT NULL)
 THEN RAISE EXCEPTION 'duplicate_capture_reconciliation_required'; END IF;
 RETURN NEW;
END $dispatch$;
CREATE TRIGGER rab_payout_capture_guard BEFORE UPDATE ON public.rent_buddy_monthly_payouts
 FOR EACH ROW WHEN (NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code) EXECUTE FUNCTION public.rab_payout_capture_guard();

-- Only rab_clear_supplement_capture and rab_clear_first_capture clear an attempt. This one runs as the caller, so that it sees who writes.
CREATE FUNCTION public.rab_clearance_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_user IN ('service_role','authenticated','anon') THEN RAISE EXCEPTION 'capture_clearance_fixed'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_clearance_guard BEFORE UPDATE ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.capture_cleared_at IS DISTINCT FROM OLD.capture_cleared_at) EXECUTE FUNCTION public.rab_clearance_guard();

-- A decided revision replaces the price of every attempt that is still open: the payment service ends it at the provider
-- before it opens another (checkout.ts, provider_cancel_owed). One that was cleared may already be under way, and its
-- outcome decides; the order is on record all the same.
CREATE FUNCTION public.rab_revision_ends_attempts() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $ends$
BEGIN
 UPDATE public.rent_buddy_booking_payments p SET provider_cancel_owed=true,updated_at=greatest(clock_timestamp(),p.updated_at+interval '1 millisecond')
 WHERE p.booking_id=NEW.booking_id AND NOT p.provider_cancel_owed AND public.rab_attempt_may_still_be_taken(p)
   AND (p.supplementary_charge_id IS NOT NULL OR p.service_minor<>NEW.revised_minor);
 RETURN NULL;
END $ends$;
CREATE TRIGGER rab_revision_ends_attempts AFTER INSERT OR UPDATE OF outcome ON public.rab_material_changes
 FOR EACH ROW WHEN (NEW.outcome IN ('accepted','applied') AND NEW.revised_minor<>NEW.original_minor) EXECUTE FUNCTION public.rab_revision_ends_attempts();

CREATE FUNCTION public.rab_supplement_fixed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'supplementary_charge_fixed'; END $$;
CREATE TRIGGER rab_supplement_fixed BEFORE UPDATE OR DELETE ON public.rab_supplementary_charges
 FOR EACH ROW EXECUTE FUNCTION public.rab_supplement_fixed();

CREATE TRIGGER rab_replacement_fixed BEFORE UPDATE OR DELETE ON public.rab_payment_replacements
 FOR EACH ROW EXECUTE FUNCTION public.rab_supplement_fixed();

-- Put a second capture in the place of the payment it doubled. Finance decided it; this checks that the two payments can
-- stand for one another, and keeps the relation. The class is not touched. Sent again, it answers with the same record.
CREATE FUNCTION public.rab_record_replacement(p_payment uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $replace$
DECLARE p public.rent_buddy_booking_payments; o public.rent_buddy_booking_payments; d jsonb; at_booking uuid; known public.rab_payment_replacements;
BEGIN
 SELECT booking_id INTO at_booking FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 PERFORM FROM public.rent_buddy_bookings WHERE id=at_booking FOR UPDATE;
 d:=public.rab_finance_duplicate_decision(p_payment);
 IF d->>'outcome' IS DISTINCT FROM 'replacement' OR (d->>'decision')::uuid IS NULL THEN RETURN jsonb_build_object('refused','finance_decision_required'); END IF;
 SELECT * INTO known FROM public.rab_payment_replacements WHERE payment_id=p_payment;
 IF FOUND THEN RETURN CASE WHEN known.replaces_id<>(d->>'replaces')::uuid THEN jsonb_build_object('refused','replacement_already_recorded')
   WHEN NOT public.rab_replacement_stands(p_payment) THEN jsonb_build_object('refused','replaced_payment_not_returned')
   ELSE jsonb_build_object('payment',known.payment_id,'replaces',known.replaces_id) END; END IF;
 PERFORM FROM public.rent_buddy_booking_payments WHERE id IN (p_payment,(d->>'replaces')::uuid) ORDER BY id FOR UPDATE;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment;
 SELECT * INTO o FROM public.rent_buddy_booking_payments WHERE id=(d->>'replaces')::uuid;
 IF p.capture_class IS DISTINCT FROM 'duplicate' OR o.id IS NULL OR o.id=p.id OR o.booking_id<>p.booking_id OR o.currency<>p.currency OR o.amount_minor<>p.amount_minor
   OR o.service_minor<>p.service_minor OR o.recipient_party_id<>p.recipient_party_id OR o.supplementary_charge_id IS DISTINCT FROM p.supplementary_charge_id
   OR NOT (o.capture_class IN ('original','supplementary') OR EXISTS (SELECT FROM public.rab_payment_replacements WHERE payment_id=o.id))
 THEN RETURN jsonb_build_object('refused','replacement_does_not_match'); END IF;
 IF EXISTS (SELECT FROM public.rab_payment_replacements WHERE replaces_id=o.id) THEN RETURN jsonb_build_object('refused','replacement_already_recorded'); END IF;
 IF p.state<>'succeeded' OR p.amount_captured_minor<>p.amount_minor OR p.amount_refunded_minor<>0
   -- Nor one whose money is going back, is still owed back, or was given back outside the provider: the charge does not show that.
   -- A refund that Finance gave up with nothing paid changes nothing.
   OR EXISTS (SELECT FROM public.rab_refund_attempts(p.id) f WHERE f.state NOT IN ('failed','canceled') OR f.not_repeated_by IS NULL OR f.paid_outside_minor+f.given_up_by_hand_minor>0)
 THEN RETURN jsonb_build_object('refused','replacement_not_whole'); END IF;
 -- It may have been paid out before it was lost. What the Buddy owes for it comes off the next payout. Finance's
 -- rab_write_off_debt refuses to write that off until Finance has recorded that the second payment went back too.
 IF NOT public.rab_payment_returned(o.id) THEN RETURN jsonb_build_object('refused','replaced_payment_not_returned'); END IF;
 INSERT INTO public.rab_payment_replacements(payment_id,replaces_id,decision_id) VALUES (p.id,o.id,(d->>'decision')::uuid);
 RETURN jsonb_build_object('payment',p.id,'replaces',o.id);
END $replace$;

-- The price that a decided change left, or null when no change was decided.
CREATE FUNCTION public.rab_decided_price(p_booking uuid) RETURNS bigint
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $decided$
 SELECT revised_minor FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome IN ('accepted','applied') ORDER BY seq DESC LIMIT 1 $decided$;

-- What the first payment has to be for. A booking without a reviewed total (a rebooking) keeps no record of a change: the
-- change-request and add-on routes write total_usd, and checkout charges that.
CREATE FUNCTION public.rab_first_price(p_booking uuid) RETURNS bigint
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $firstprice$
 SELECT coalesce(public.rab_decided_price(b.id),round(b.total_usd*100)::bigint) FROM public.rent_buddy_bookings b WHERE b.id=p_booking $firstprice$;

-- An open first attempt for another price, or of a booking that is no longer paid in the app: the payer would owe it in cash too.
CREATE FUNCTION public.rab_first_attempt_outdated(p public.rent_buddy_booking_payments) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $outdated$
 SELECT p.supplementary_charge_id IS NULL AND NOT p.provider_cancel_owed AND public.rab_attempt_may_still_be_taken(p)
  AND (p.service_minor IS DISTINCT FROM public.rab_first_price(p.booking_id) OR (SELECT b.payment_mode::text IS DISTINCT FROM 'full_in_app' FROM public.rent_buddy_bookings b WHERE b.id=p.booking_id)) $outdated$;

-- Such a write ends it, as a decided change does: the payer may be at their bank with it.
CREATE FUNCTION public.rab_price_write_ends_attempts() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $written$
BEGIN
 UPDATE public.rent_buddy_booking_payments p SET provider_cancel_owed=true,updated_at=greatest(clock_timestamp(),p.updated_at+interval '1 millisecond')
 WHERE p.booking_id=NEW.id AND public.rab_first_attempt_outdated(p);
 RETURN NULL;
END $written$;
CREATE TRIGGER rab_price_write_ends_attempts AFTER UPDATE OF total_usd,payment_mode ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (NEW.total_usd IS DISTINCT FROM OLD.total_usd OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode) EXECUTE FUNCTION public.rab_price_write_ends_attempts();

-- The first payment of a booking whose price was changed after it was made. What was fixed at acceptance (reviewed total,
-- accepted terms, payer reservation) keeps the old price, so the three rules below would only take that one. This asks what
-- they ask, with the agreed price in its place. The rest of the accepted terms, the tip included, still has to match.
CREATE FUNCTION public.rab_check_repriced_charge() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $repriced$
DECLARE b public.rent_buddy_bookings; price bigint; why text;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 price:=public.rab_decided_price(b.id);
 IF price IS NULL THEN RETURN NEW; END IF;
 IF NEW.service_minor<>price THEN
  RAISE EXCEPTION 'price_revision_superseded' USING HINT='A decided price revision has replaced this price.'; END IF;
 -- As rab_check_appointment_charge (4317).
 IF b.rab_quote_version IS NOT NULL AND
   (b.status NOT IN ('scheduled','confirmed','in_progress','completed_pending_traveler_confirmation','completed')
    OR NEW.currency<>'USD' OR b.rab_accepted_version IS DISTINCT FROM b.rab_quote_version
    OR CASE WHEN b.rab_settlement_terms IS NULL AND NOT EXISTS (
          SELECT FROM public.rab_owner_operations WHERE booking_id=b.id AND state='confirmed')
       THEN NEW.amount_minor-NEW.tip_minor<>price
       ELSE NEW.payer_fee_minor<>0 OR NEW.amount_minor<>NEW.service_minor+NEW.tip_minor+NEW.tax_minor END)
 THEN RAISE EXCEPTION 'appointment_payment_review_required'; END IF;
 -- As rab_check_designated_payment (4317).
 IF b.rab_settlement_terms IS NOT NULL AND NOT EXISTS (
   SELECT FROM public.rab_accepted_segment_terms a JOIN public.rent_buddy_profiles bp ON bp.id=a.buddy_id
   JOIN public.payment_parties pp ON pp.profile_id=bp.user_id AND pp.id=NEW.recipient_party_id
   WHERE a.booking_id=b.id AND a.settlement_terms=b.rab_settlement_terms AND NEW.currency=a.currency
   AND NEW.tip_minor=(a.settlement_terms->>'tipMinor')::bigint)
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 -- As rab_check_coordinated_charge (4491), using the agreed revision within the reservation.
 why:=public.rab_reserved_price_refusal(b.id,price,NEW.currency);
 IF why IS NOT NULL THEN RAISE EXCEPTION '%',why; END IF;
 IF (b.status NOT IN ('scheduled','confirmed') OR NEW.tip_minor<>0 OR NEW.payer_fee_minor<>0
     OR NEW.tax_minor<0 OR NEW.amount_minor<>NEW.service_minor::numeric+NEW.tax_minor)
   AND EXISTS (SELECT FROM public.rab_owner_operations WHERE booking_id=b.id AND state IN ('held','executing','confirmed'))
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 RETURN NEW;
END $repriced$;
CREATE TRIGGER rab_repriced_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.supplementary_charge_id IS NULL) EXECUTE FUNCTION public.rab_check_repriced_charge();

-- These three ask for the whole price as it was at acceptance. A supplementary payment is held to its own charge above, and
-- a changed price to the rule before this. The functions stay as they are. A change that is decided while an attempt is
-- being stored is seen by the rule before this: it comes after these three, holds the booking and reads the price again.
DROP TRIGGER rab_coordinated_charge ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_coordinated_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.supplementary_charge_id IS NULL AND public.rab_decided_price(NEW.booking_id) IS NULL) EXECUTE FUNCTION public.rab_check_coordinated_charge();
DROP TRIGGER rab_check_appointment_charge ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_check_appointment_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.supplementary_charge_id IS NULL AND public.rab_decided_price(NEW.booking_id) IS NULL) EXECUTE FUNCTION public.rab_check_appointment_charge();
DROP TRIGGER rab_designated_payment ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_designated_payment BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.supplementary_charge_id IS NULL AND public.rab_decided_price(NEW.booking_id) IS NULL) EXECUTE FUNCTION public.rab_check_designated_payment();

-- For Finance (Chat 02): what was taken, what it is, what it belongs to, and what the provider said. It draws no conclusion:
-- neither that something may be paid out, nor that a hold is over.
CREATE VIEW public.rab_payment_classes WITH (security_invoker=true) AS
 SELECT p.id AS payment_id,p.booking_id,p.attempt_no,p.capture_class,p.capture_recorded_at,
  s.id AS supplementary_charge_id,s.change_id,s.obligation_id,s.original_payment_id,s.authorized_at,p.capture_cleared_at,
  -- By the time we recorded the capture, which can be a little after the provider took it: we have no time of its own to
  -- compare. A first payment names no change: it is late when another price had been decided by then.
  CASE WHEN s.id IS NULL THEN coalesce((SELECT m.revised_minor<>p.service_minor FROM public.rab_material_changes m WHERE m.booking_id=p.booking_id
    AND m.outcome IN ('accepted','applied') AND m.decided_at<=p.capture_recorded_at ORDER BY m.seq DESC LIMIT 1),false)
  ELSE EXISTS (SELECT FROM public.rab_material_changes m JOIN public.rab_material_changes own ON own.id=s.change_id WHERE m.booking_id=p.booking_id
    AND m.seq>own.seq AND m.outcome IN ('accepted','applied') AND m.revised_minor<>m.original_minor AND m.decided_at<=p.capture_recorded_at) END AS revision_superseded_at_capture,
  r.replaces_id,r.decision_id AS replacement_decision_id,(SELECT x.payment_id FROM public.rab_payment_replacements x WHERE x.replaces_id=p.id) AS replaced_by_id,
  p.provider,p.intent_ref,p.intent_state,p.state,p.currency,p.service_minor,p.amount_minor,p.amount_captured_minor,p.amount_refunded_minor,p.payout_id,public.rab_payment_payout_refusal(p.id) AS payout_refusal,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('refund',f.id,'ref',f.refund_ref,'state',f.state,'minor',f.amount_minor) ORDER BY f.created_at,f.id),'[]')
   FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=p.id) AS refunds
 FROM public.rent_buddy_booking_payments p LEFT JOIN public.rab_supplementary_charges s ON s.id=p.supplementary_charge_id
  LEFT JOIN public.rab_payment_replacements r ON r.payment_id=p.id
 WHERE p.capture_class IS NOT NULL;
REVOKE ALL ON public.rab_payment_classes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payment_classes TO service_role;

REVOKE ALL ON FUNCTION public.rab_payment_was_captured(bigint,text),public.rab_counted_payment(uuid),public.rab_payment_returned(uuid),public.rab_replacement_stands(uuid),public.rab_replacement_undone(uuid),public.rab_payment_quiet(uuid),public.rab_replacements_gone(uuid),public.rab_payment_payout_refusal(uuid),public.rab_payout_capture_guard(),public.rab_supplement_problem(uuid,uuid,uuid,uuid),public.rab_end_supplement_attempt(uuid),
 public.rab_supplement_due(uuid,uuid,uuid),public.rab_authorize_supplement(uuid,uuid,uuid,uuid,bigint,bigint,text),public.rab_clear_supplement_capture(uuid,uuid),
 public.rab_record_replacement(uuid),public.rab_classify_capture(),public.rab_revision_ends_attempts(),public.rab_clearance_guard(),public.rab_supplement_fixed(),
 public.rab_one_open_attempt(),public.rab_reserved_price_refusal(uuid,bigint,text),public.rab_supplement_recheck(uuid),public.rab_attempts_to_end(uuid,integer),public.rab_decided_price(uuid),public.rab_first_price(uuid),public.rab_first_attempt_outdated(public.rent_buddy_booking_payments),public.rab_price_write_ends_attempts(),public.rab_check_repriced_charge(),public.rab_clear_first_capture(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_counted_payment(uuid),public.rab_payment_payout_refusal(uuid),public.rab_supplement_due(uuid,uuid,uuid),
 public.rab_authorize_supplement(uuid,uuid,uuid,uuid,bigint,bigint,text),public.rab_clear_supplement_capture(uuid,uuid),public.rab_record_replacement(uuid),
 public.rab_decided_price(uuid),public.rab_clear_first_capture(uuid,uuid),public.rab_supplement_recheck(uuid),public.rab_attempts_to_end(uuid,integer) TO service_role;

-- What was changed before this was installed. The sweep only sees attempts that are marked.
UPDATE public.rent_buddy_booking_payments p SET provider_cancel_owed=true,updated_at=greatest(clock_timestamp(),p.updated_at+interval '1 millisecond')
WHERE public.rab_first_attempt_outdated(p);
COMMIT;
