-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a disposable database.
-- Finance's decision about a booking that was paid twice (Chat 02; owner, 2026-12-22). It needs 4392 to 4394 and nothing
-- else, and is applied before bookingSupplementaryCaptureProposal.sql (Chat 01), which reads rab_finance_duplicate_decision.
--
--   * A second payment holds the booking until Finance has decided about that very payment. A refund alone never settles it.
--   * A decision says that one payment counts for nothing: it was one too many (`duplicate_returned`), or another one takes
--     its place (`duplicate_replacement`). All of its money has to be gone, by refunds and by the lost disputes it names.
--   * It stands only while that stays so. Nothing is written when it ends, and it is never made valid again by hand:
--     the same question is asked every time (rab_duplicate_decision_stands; duplicateDecisions.ts is the same rule).
--   * The payment that pays for the booking is never "one too many" beside a mere second payment. That one takes its place, or
--     nothing would be left that the booking was paid with.
--   * What the Buddy owes for a payment that counts for nothing is not written off while the other one may still pay for it.
--   * Nobody decides about a booking of their own.
--   * A lost dispute that is won after all gives the Buddy nothing by itself once the other payment has been paid out.
--   * Both payments, their class and every earlier decision stay as they are.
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
 ADD CONSTRAINT rab_finance_decisions_kind_check CHECK(kind IN ('dispute_settled','debt_written_off','write_off_taken_back','fare_loss_written_off','refund_not_repeated','duplicate_returned','duplicate_replacement')),
 ADD CONSTRAINT rfd_subject CHECK(CASE kind
  WHEN 'refund_not_repeated' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0
  WHEN 'dispute_settled' THEN payment_id IS NOT NULL AND dispute_ref IS NOT NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor>=0
  WHEN 'debt_written_off' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor>0
  WHEN 'write_off_taken_back' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor<0
  WHEN 'fare_loss_written_off' THEN payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NOT NULL AND amount_minor>0
  ELSE payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0 AND coalesce(jsonb_typeof(evidence->'lost')='array',false) END),
 ADD CONSTRAINT rfd_replaces CHECK((kind='duplicate_replacement')=(replaces_id IS NOT NULL) AND (replaces_id IS NULL OR replaces_id<>payment_id));
CREATE INDEX rfd_duplicate ON public.rab_finance_decisions(payment_id) WHERE kind IN ('duplicate_returned','duplicate_replacement');
CREATE INDEX rfd_replaced ON public.rab_finance_decisions(replaces_id) WHERE replaces_id IS NOT NULL;
COMMENT ON COLUMN public.rab_finance_decisions.replaces_id IS
 'For duplicate_replacement: the payment of the same booking whose place payment_id takes. All of its money had gone back.';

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

-- All money of the payment that counts for nothing is gone, as the decision says: by refunds alone, or together with the
-- lost disputes it names, each of them still lost by the same report and for the same amount.
CREATE FUNCTION public.rab_duplicate_decision_stands(d public.rab_finance_decisions) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT d.kind IN ('duplicate_returned','duplicate_replacement') AND coalesce((
  SELECT NOT public.rab_refund_waits(g) AND CASE WHEN jsonb_array_length(d.evidence->'lost')=0 THEN g.amount_refunded_minor>=g.amount_captured_minor
    ELSE NOT EXISTS(SELECT FROM jsonb_each(g.disputes) x WHERE x.value->'reconcile' IS DISTINCT FROM 'null'::jsonb)
     AND NOT EXISTS(SELECT FROM jsonb_array_elements(d.evidence->'lost') l CROSS JOIN LATERAL (SELECT g.disputes->(l->>'disputeRef')->'accepted' AS now) a
       WHERE NOT coalesce(a.now->>'state'='lost' AND (a.now->>'amountMinor')::bigint=(l->>'amountMinor')::bigint AND (a.now->>'updatedAt')::timestamptz=(l->>'updatedAt')::timestamptz,false))
     AND (SELECT count(*)=count(DISTINCT l->>'disputeRef') AND g.amount_refunded_minor+sum((l->>'amountMinor')::bigint)>=g.amount_captured_minor FROM jsonb_array_elements(d.evidence->'lost') l) END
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

-- Is this person the traveller or the Buddy of the booking? They do not decide about its money, also as an operator.
CREATE FUNCTION public.rab_own_booking(p_user uuid,p_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rent_buddy_bookings b LEFT JOIN public.rent_buddy_profiles y ON y.id=b.buddy_id WHERE b.id=p_booking AND p_user IN (b.traveler_id,y.user_id))
$$;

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
 p public.rent_buddy_booking_payments; g public.rent_buddy_booking_payments; known public.rab_finance_decisions; others uuid[]; lost jsonb:='[]'; lost_minor bigint:=0; decision uuid; why text; place text;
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
 IF g.amount_refunded_minor<g.amount_captured_minor THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('disputeRef',x.key,'amountMinor',(x.value#>>'{accepted,amountMinor}')::bigint,'updatedAt',x.value#>>'{accepted,updatedAt}') ORDER BY x.key),'[]'),coalesce(sum((x.value#>>'{accepted,amountMinor}')::bigint),0)
   INTO lost,lost_minor FROM jsonb_each(g.disputes) x WHERE x.value#>>'{accepted,state}'='lost' AND x.value#>>'{accepted,currency}'=g.currency;
 END IF;
 IF g.amount_refunded_minor+lost_minor<g.amount_captured_minor THEN RETURN jsonb_build_object('refused','money_not_back','leftMinor',g.amount_captured_minor-g.amount_refunded_minor-lost_minor,'currency',g.currency); END IF;
 -- It is, or was, in a payout that may have left. One that was closed without proof has let its charges go, so its own lists are asked too.
 IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts o WHERE o.recipient_party_id=g.recipient_party_id AND (o.id=g.payout_id OR g.id=ANY(o.booking_payment_ids) OR g.id=ANY(o.carried_payment_ids))
   AND (o.proof_needed IS NOT NULL OR o.state IN ('requested','pending','in_transit') OR o.state IN ('planned','held') AND o.failure_code='no_answer_recorded')) THEN RETURN '{"refused":"payout_not_settled"}'; END IF;
 -- Portava bore what the Buddy had been paid for the booking. Paid for the one that stays as well, the Buddy would have both.
 -- Not so where Finance had put one of the two in the other's place before the write-off, and the one that stays has its money
 -- again since: what it has for the Buddy comes off the write-off by itself (rab_paid_by_another), and without this decision
 -- nobody could ever be paid for the booking.
 IF EXISTS(SELECT FROM public.rab_write_offs(g.recipient_party_id,g.currency,NULL) w WHERE w.written_off>0 AND (w.payment_id=g.id OR p_replaces IS NOT NULL AND w.payment_id IN (SELECT o.id FROM public.rab_paid_for_the_same(g) o)))
  AND (p_replaces IS NOT NULL OR EXISTS(SELECT FROM public.rab_paid_for_the_same(g) o WHERE public.rab_money_left(o)>0))
  AND NOT EXISTS(SELECT FROM public.rab_finance_decisions d WHERE d.kind='duplicate_replacement' AND d.payment_id=p.id AND (p_replaces IS NULL OR d.replaces_id=g.id)) THEN RETURN '{"refused":"loss_written_off"}'; END IF;

 INSERT INTO public.rab_finance_decisions(kind,payment_id,replaces_id,currency,amount_minor,operator_id,reason,evidence,previous)
 VALUES(kind_,p.id,p_replaces,g.currency,0,p_operator,trim(p_reason),
  jsonb_build_object('charge',p_evidence,'lost',lost,'stays',to_jsonb(CASE WHEN p_replaces IS NULL THEN others ELSE ARRAY[p.id] END),'refunds',(SELECT coalesce(jsonb_agg(jsonb_build_object('refundId',f.id,'refundRef',f.refund_ref,'amountMinor',coalesce(f.amount_minor,g.amount_captured_minor)) ORDER BY f.created_at,f.id),'[]')
    FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=g.id AND f.state='succeeded')),
  jsonb_build_object('payments',(SELECT jsonb_agg(jsonb_build_object('paymentId',x.id,'state',x.state,'capturedMinor',x.amount_captured_minor,'refundedMinor',x.amount_refunded_minor,'payoutId',x.payout_id,'updatedAt',x.updated_at) ORDER BY x.attempt_no)
    FROM public.rent_buddy_booking_payments x WHERE x.booking_id=g.booking_id AND x.amount_captured_minor>0))) RETURNING id INTO decision;
 -- Finance's decision and the record of the capture side: both or neither.
 IF p_replaces IS NOT NULL THEN why:=public.rab_replacement_refused(p.id); IF why IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='RB001',MESSAGE=why; END IF; END IF;
 -- A closed rescue waited for this: what is left beside it is the sweep's again.
 UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now() WHERE offer_id=g.booking_id AND outcome IN ('closed','replaced');
 RETURN jsonb_build_object('decisionId',decision,'outcome',kind_,'paymentId',p.id,'replacesId',g.id,'replayed',false);
EXCEPTION WHEN SQLSTATE 'RB001' THEN RETURN jsonb_build_object('refused',SQLERRM);
END $$;

-- ── Who has to wait for it ───────────────────────────────────────────────────
-- A worker, also one of an older server, marks a payout right before it sends it (4386). It cannot mark one with a payment of
-- such a booking. The outcome of a payout that did leave is not touched by this: rab_reconcile_payout writes no mark.
CREATE FUNCTION public.rab_second_payment_payout_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.id=ANY(NEW.booking_payment_ids) AND public.rab_second_payment_waits(p.booking_id)) THEN RAISE EXCEPTION 'second_payment_undecided'; END IF;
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

-- And the rescue of such a booking waits for a person (4393's function, with one case before the others).
DO $rescue$
DECLARE was text:=pg_get_functiondef('public.rab_rescue_finance_state(public.rent_buddy_bookings)'::regprocedure); first_ text:='WHEN EXISTS(SELECT FROM pay WHERE state IN (''disputed'',''reversed'')) THEN ''payment_review''';
BEGIN
 IF (length(was)-length(replace(was,first_,'')))/length(first_)<>1 THEN RAISE EXCEPTION 'rab_rescue_finance_state is not the one of 4393'; END IF;
 EXECUTE replace(was,first_,'WHEN public.rab_second_payment_waits(b.id) THEN ''payment_review'' '||first_);
END $rescue$;

-- ── What a loss may be written off for ───────────────────────────────────────
-- What the traveller has not got back of this payment, by a refund or by a lost dispute.
CREATE FUNCTION public.rab_money_left(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT greatest(0,p.amount_captured_minor-p.amount_refunded_minor-coalesce((SELECT sum((x.value#>>'{accepted,amountMinor}')::bigint) FROM jsonb_each(p.disputes) x WHERE x.value#>>'{accepted,state}'='lost'),0))::bigint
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
  sure AS (SELECT DISTINCT public.rab_payment_made_for(x) AS slot FROM way JOIN public.rent_buddy_booking_payments x ON x.id=way.id WHERE coalesce(to_jsonb(x)->>'capture_class','original') IN ('original','supplementary'))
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
-- 4393's function, with one refusal more. It holds the lock of rab_resolve_duplicate, so neither runs inside the other.
DO $write_off$
DECLARE was text:=pg_get_functiondef('public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)'::regprocedure); next_ text:=' -- One charge''s earlier write-off first:';
BEGIN
 IF (length(was)-length(replace(was,next_,'')))/length(next_)<>1 THEN RAISE EXCEPTION 'rab_write_off_debt is not the one of 4393'; END IF;
 EXECUTE replace(was,next_,' IF public.rab_debt_is_repaid(p_payment) THEN RETURN jsonb_build_object(''refused'',''payment_replaced'')||before_; END IF;'||chr(10)||next_);
END $write_off$;

-- And after it: a dispute about another payment for the same thing is won, or its refund fails, so that one has money again.
-- The loss that Portava bore is none then, or a smaller one. What that payment has for the Buddy comes off the write-off first,
-- so it is not paid out beside it. rab_loss_findings names what covers nothing any more, and Finance takes it back as always.
-- It counts once it was paid out, or can be: while a payment is held, nothing is kept back for it from other earnings.
CREATE FUNCTION public.rab_paid_by_another(p public.rent_buddy_booking_payments) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT coalesce(sum(greatest(0,c.net_minor-c.held_minor)),0)::bigint FROM public.rab_paid_for_the_same(p) o CROSS JOIN LATERAL public.rab_charge_position(o) c
  WHERE o.recipient_party_id=p.recipient_party_id AND o.currency=p.currency
   AND (o.payout_id IN (SELECT s.id FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,NULL) s) OR NOT public.rab_second_payment_waits(p.booking_id))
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
-- not left, that one waits, and this one is the Buddy's. A charge whose decision stands has nothing that could be held.
-- Where Finance had decided about more than one of them, the first one is the Buddy's and the later ones wait.
CREATE FUNCTION public.rab_credit_waits(p public.rent_buddy_booking_payments) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 WITH said AS (SELECT DISTINCT coalesce(d.replaces_id,d.payment_id) AS id FROM public.rab_finance_decisions d JOIN public.rent_buddy_booking_payments x ON x.id=d.payment_id
   WHERE x.booking_id=p.booking_id AND d.kind IN ('duplicate_returned','duplicate_replacement'))
 SELECT p.id IN (SELECT id FROM said) AND EXISTS(SELECT FROM public.rab_paid_for_the_same(p) o WHERE public.rab_money_left(o)>0 AND public.rab_duplicate_standing(o.id)<>'settled'
   AND (o.id NOT IN (SELECT id FROM said) OR o.attempt_no<p.attempt_no) AND o.payout_id IN (SELECT s.id FROM public.rab_sent_payouts(p.recipient_party_id,p.currency,NULL) s))
$$;
-- 4393's function: what a payout pays, and what it says it paid for each charge (4394), both come from here.
DO $position$
DECLARE was text:=pg_get_functiondef('public.rab_charge_position(public.rent_buddy_booking_payments)'::regprocedure); then_ text:='CASE WHEN unknown THEN greatest(net,0) ELSE least(';
BEGIN
 IF (length(was)-length(replace(was,then_,'')))/length(then_)<>1 THEN RAISE EXCEPTION 'rab_charge_position is not the one of 4393'; END IF;
 EXECUTE replace(was,then_,'CASE WHEN unknown OR public.rab_credit_waits(p) THEN greatest(net,0) ELSE least(');
END $position$;

REVOKE ALL ON FUNCTION public.rab_own_booking(uuid,uuid),public.rab_money_left(public.rent_buddy_booking_payments),public.rab_payment_made_for(public.rent_buddy_booking_payments),public.rab_payment_was_for(public.rent_buddy_booking_payments),public.rab_paid_for_the_same(public.rent_buddy_booking_payments),public.rab_paid_by_another(public.rent_buddy_booking_payments),public.rab_debt_is_repaid(uuid),public.rab_credit_waits(public.rent_buddy_booking_payments),public.rab_refund_waits(public.rent_buddy_booking_payments),public.rab_duplicate_decision_stands(public.rab_finance_decisions),public.rab_duplicate_returned(uuid),public.rab_replacement_refused(uuid),public.rab_duplicate_standing(uuid),public.rab_finance_duplicate_decision(uuid),
 public.rab_payment_slot(public.rent_buddy_booking_payments),public.rab_second_payment_waits(uuid),public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb),
 public.rab_second_payment_payout_guard(),public.rab_second_payment_replacement_guard() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_credit_waits(public.rent_buddy_booking_payments),public.rab_paid_by_another(public.rent_buddy_booking_payments),public.rab_finance_duplicate_decision(uuid),public.rab_second_payment_waits(uuid),public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb) TO service_role;
COMMIT;
