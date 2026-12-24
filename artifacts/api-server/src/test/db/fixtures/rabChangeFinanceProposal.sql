-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a disposable database.
-- What Finance records for the agreed changes of a booking, and what it answers to the other two (Chat 02).
-- Applied after bookingMaterialChangeProposal.sql (Chat 05: the agreed prices) and rabDuplicateDecisionsProposal.sql, and before
-- bookingSupplementaryCaptureProposal.sql (Chat 01) and bookingMaterialChangeFinanceLinkProposal.sql (Chat 05), which read
-- rab_finance_obligation.
--
--   * No amount is worked out here. changeAccounting.ts does that, in one place, and this file keeps the result and checks that
--     it can be true: the change exists and says so, and no charge gives back more than it took.
--   * What goes back is recorded before any money moves, all of a change or nothing, and is never edited.
--   * The answer to "what is still to be paid" is only given while everything it was worked out from is as it was.
--   * No payout leaves with a charge of a changed booking unless that answer names it. So a server that knows nothing of the
--     changes cannot pay for the old price.
BEGIN;
SET LOCAL lock_timeout='5s';

DO $pre$
BEGIN
 IF to_regclass('public.rab_material_changes') IS NULL OR to_regprocedure('public.rab_confirmed_outside(uuid)') IS NULL OR to_regprocedure('public.rab_all_outside(uuid)') IS NULL OR to_regprocedure('public.rab_duplicate_standing(uuid)') IS NULL OR to_regprocedure('public.rab_payment_slot(public.rent_buddy_booking_payments)') IS NULL
   OR to_regprocedure('public.rab_own_booking(uuid,uuid)') IS NULL OR to_regprocedure('public.rab_paid_by_another(public.rent_buddy_booking_payments)') IS NULL
   -- Earlier versions of that draft had the same names, and other answers.
   OR to_regprocedure('public.rab_payment_made_for(public.rent_buddy_booking_payments)') IS NULL
   OR coalesce(position('rab_payment_was_for' IN pg_get_functiondef(to_regprocedure('public.rab_paid_for_the_same(public.rent_buddy_booking_payments)'))),0)=0
   -- A stand-in for tests has this name too, and answers with what nobody confirmed.
   OR coalesce(position('public.rab_transfers(p_payment)' IN pg_get_functiondef(to_regprocedure('public.rab_confirmed_outside(uuid)'))),0)=0
   -- An earlier version of the agreed prices does not say who keeps the full refund after terms that were taken back.
   OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.rab_material_changes') AND attname='kept_from' AND NOT attisdropped)
 THEN RAISE EXCEPTION 'change_finance_prerequisite_missing'; END IF;
END $pre$;

-- ── Money that went back beside the lower prices ─────────────────────────────
-- Somebody refunded part of a charge around the time its price was lowered. Only Finance can say whether that was for this
-- change, so that nothing more goes back for it, or for something else. The last word counts until the change is carried out:
-- one whose own refund was never asked for, or was closed after it had failed, can still have been paid by other money.
CREATE TABLE public.rab_refund_covers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 covers boolean NOT NULL,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 2000),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (id,change_id,payment_id)
);
CREATE INDEX rab_refund_covers_booking ON public.rab_refund_covers(booking_id,seq);

-- ── What one change gives back on one charge ─────────────────────────────────
CREATE TABLE public.rab_change_adjustments (
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments(id) ON DELETE RESTRICT,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 -- The key of the refund that carries it out (changeRefunds.ts). It is asked for under this key and no other.
 request text NOT NULL UNIQUE,
 reason text NOT NULL CHECK (reason IN ('price_reduced','material_change_declined','reconfirmation_expired')),
 initiator text NOT NULL CHECK (initiator IN ('buddy','platform','traveller')),
 original_minor bigint NOT NULL CHECK (original_minor>=0),
 previous_minor bigint NOT NULL CHECK (previous_minor>=0),
 revised_minor bigint NOT NULL CHECK (revised_minor>=0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 -- By component. What the traveller gets is service, tax and tip together.
 service_minor bigint NOT NULL CHECK (service_minor>=0),
 tax_minor bigint NOT NULL CHECK (tax_minor>=0),
 tip_minor bigint NOT NULL CHECK (tip_minor>=0),
 refund_minor bigint NOT NULL CHECK (refund_minor>0),
 -- What Portava returns of its own fee with it.
 commission_minor bigint NOT NULL CHECK (commission_minor>=0),
 platform_tax_minor bigint NOT NULL CHECK (platform_tax_minor>=0),
 consent_party text CHECK (consent_party IN ('buddy','traveller')),
 consent_revision bigint,
 delivery text NOT NULL CHECK (delivery IN ('not_started','started','unknown')),
 decided_at timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 -- Finance's word that other money had given it back already. It has no refund of its own then.
 covered_by uuid UNIQUE,
 PRIMARY KEY (change_id,payment_id),
 CONSTRAINT rca_covered FOREIGN KEY (covered_by,change_id,payment_id) REFERENCES public.rab_refund_covers(id,change_id,payment_id) ON DELETE RESTRICT,
 CONSTRAINT rca_refund CHECK (refund_minor=service_minor+tax_minor+tip_minor),
 CONSTRAINT rca_fee CHECK (commission_minor<=service_minor AND platform_tax_minor<=tax_minor),
 CONSTRAINT rca_consent CHECK ((consent_party IS NULL)=(consent_revision IS NULL)),
 CONSTRAINT rca_price CHECK (CASE reason WHEN 'price_reduced' THEN revised_minor<previous_minor AND tip_minor=0 ELSE revised_minor=previous_minor END),
 CONSTRAINT rca_request CHECK (CASE reason WHEN 'price_reduced' THEN request='rab-refund:'||payment_id||':price_reduced:req:change/'||change_id
  ELSE request IN ('rab-refund:'||payment_id||':provider_cancelled:full','rab-refund:'||payment_id||':service_unavailable:full') END)
);
CREATE INDEX rab_change_adjustments_payment ON public.rab_change_adjustments(payment_id);
CREATE INDEX rab_change_adjustments_booking ON public.rab_change_adjustments(booking_id);

-- ── What was delivered before a change ended the booking ─────────────────────
-- Finance's decision. The newest one of a change counts, and none can follow once it was carried out.
CREATE TABLE public.rab_delivery_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 delivered_minor bigint NOT NULL CHECK (delivered_minor>=0),
 basis text NOT NULL CHECK (basis IN ('verified_time','accepted_milestones','agreed_handoff','finance_evidence')),
 reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
 conduct_review boolean NOT NULL,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 2000),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rab_delivery_decisions_change ON public.rab_delivery_decisions(change_id,seq);

-- What Portava owes the Buddy for it. Nothing pays it out yet: how that is done is not decided.
CREATE TABLE public.rab_delivered_pay (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 change_id uuid NOT NULL UNIQUE REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 decision_id uuid NOT NULL UNIQUE REFERENCES public.rab_delivery_decisions(id) ON DELETE RESTRICT,
 delivered_minor bigint NOT NULL CHECK (delivered_minor>0),
 undelivered_minor bigint NOT NULL CHECK (undelivered_minor>0),
 commission_minor bigint NOT NULL CHECK (commission_minor>=0),
 pay_minor bigint NOT NULL CHECK (pay_minor>0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (pay_minor=delivered_minor-commission_minor)
);

-- ── What is still to be paid ─────────────────────────────────────────────────
-- An obligation is a price decision and an amount. The same two always have the same id, so an authorization for it stays
-- valid while other things are worked out anew.
CREATE TABLE public.rab_finance_obligations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 service_minor bigint NOT NULL CHECK (service_minor>=0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (change_id,service_minor,currency)
);
-- The last answer for a booking, and what it was worked out from. This one row is written again each time: it is a result,
-- and what it rests on is on record elsewhere.
CREATE TABLE public.rab_finance_answers (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 change_id uuid REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 obligation_id uuid REFERENCES public.rab_finance_obligations(id) ON DELETE RESTRICT,
 refund_minor bigint CHECK (refund_minor>=0),
 held text CHECK (length(held) BETWEEN 1 AND 100),
 counted uuid[] NOT NULL,
 -- The charges that nothing about the changes keeps out of a payout. Also given where nothing can be said about a charge.
 payable uuid[] NOT NULL,
 basis jsonb NOT NULL,
 worked_out_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ((held IS NULL)=(refund_minor IS NOT NULL)),
 CHECK ((obligation_id IS NOT NULL)=(change_id IS NOT NULL AND held IS NULL))
);

DO $access$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['rab_refund_covers','rab_change_adjustments','rab_delivery_decisions','rab_delivered_pay','rab_finance_obligations','rab_finance_answers'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t);
  EXECUTE format('GRANT SELECT ON public.%I TO service_role',t);
  CONTINUE WHEN t='rab_finance_answers';
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only()',t||'_fixed',t);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only()',t||'_kept',t);
 END LOOP;
END $access$;

-- ── An adjustment has to be able to be true ──────────────────────────────────
CREATE FUNCTION public.rab_change_adjustment_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rent_buddy_booking_payments; c public.rab_material_changes; so_far record;
BEGIN
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=NEW.payment_id FOR UPDATE;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=NEW.change_id;
 IF p.booking_id IS DISTINCT FROM NEW.booking_id OR c.booking_id IS DISTINCT FROM NEW.booking_id OR p.currency IS DISTINCT FROM NEW.currency THEN RAISE EXCEPTION 'adjustment_of_another_booking'; END IF;
 IF NEW.previous_minor<>c.original_minor OR NEW.initiator<>c.initiator OR NEW.decided_at IS DISTINCT FROM c.decided_at OR NOT (CASE NEW.reason
   WHEN 'price_reduced' THEN c.outcome IN ('accepted','applied') AND NEW.revised_minor=c.revised_minor
   ELSE c.outcome IN ('declined','expired','needs_review') AND NEW.reason=c.cause
    -- The booking side names the party that had imposed what was declined. That need not be the initiator.
    AND NEW.request='rab-refund:'||NEW.payment_id||':'||coalesce(c.refund_reason,CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END)||':full' END) THEN RAISE EXCEPTION 'adjustment_differs_from_change'; END IF;
 -- Covered or not is what Finance said last. Without a word of Finance it is not covered.
 IF NEW.covered_by IS DISTINCT FROM (SELECT CASE WHEN v.covers THEN v.id END FROM public.rab_refund_covers v WHERE v.change_id=NEW.change_id AND v.payment_id=NEW.payment_id ORDER BY v.seq DESC LIMIT 1) THEN RAISE EXCEPTION 'adjustment_differs_from_decision'; END IF;
 SELECT coalesce(sum(a.refund_minor),0) AS refund,coalesce(sum(a.service_minor),0) AS service,coalesce(sum(a.tax_minor),0) AS tax,coalesce(sum(a.tip_minor),0) AS tip,
   coalesce(sum(a.commission_minor),0) AS commission,coalesce(sum(a.platform_tax_minor),0) AS platform_tax INTO so_far FROM public.rab_change_adjustments a WHERE a.payment_id=NEW.payment_id;
 IF so_far.refund+NEW.refund_minor>p.amount_captured_minor OR so_far.service+NEW.service_minor>p.service_minor OR so_far.tax+NEW.tax_minor>p.tax_minor OR so_far.tip+NEW.tip_minor>p.tip_minor
   OR so_far.commission+NEW.commission_minor>p.commission_minor OR so_far.platform_tax+NEW.platform_tax_minor>p.platform_tax_minor THEN RAISE EXCEPTION 'adjustment_exceeds_charge'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_change_adjustment_check BEFORE INSERT ON public.rab_change_adjustments FOR EACH ROW EXECUTE FUNCTION public.rab_change_adjustment_check();

CREATE FUNCTION public.rab_delivered_pay_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.rab_delivery_decisions d JOIN public.rab_material_changes c ON c.id=d.change_id WHERE d.id=NEW.decision_id AND d.change_id=NEW.change_id AND c.booking_id=NEW.booking_id AND NOT d.conduct_review
   AND d.delivered_minor=NEW.delivered_minor AND NOT EXISTS(SELECT FROM public.rab_delivery_decisions n WHERE n.change_id=d.change_id AND n.seq>d.seq)) THEN RAISE EXCEPTION 'delivered_pay_without_decision'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_delivered_pay_check BEFORE INSERT ON public.rab_delivered_pay FOR EACH ROW EXECUTE FUNCTION public.rab_delivered_pay_check();

-- All of one call or nothing. A row that is there already fails it whole (23505), and the caller reads again and compares.
CREATE FUNCTION public.rab_record_change_adjustments(p_booking uuid,p_adjustments jsonb,p_pay jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE n integer;
BEGIN
 PERFORM FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 INSERT INTO public.rab_change_adjustments(change_id,payment_id,booking_id,request,reason,initiator,original_minor,previous_minor,revised_minor,currency,service_minor,tax_minor,tip_minor,refund_minor,commission_minor,platform_tax_minor,
   consent_party,consent_revision,delivery,decided_at,covered_by)
 SELECT a."changeId",a."paymentId",p_booking,a.request,a.reason,a.initiator,a."originalServiceMinor",a."previousServiceMinor",a."revisedServiceMinor",a.currency,a."serviceMinor",a."taxMinor",a."tipMinor",a."refundMinor",a."commissionMinor",a."platformTaxMinor",
   a.consent->>'party',(a.consent->>'revision')::bigint,a.delivery,c.decided_at,a."coveredBy"
 FROM jsonb_to_recordset(p_adjustments) AS a("changeId" uuid,"paymentId" uuid,request text,reason text,initiator text,"originalServiceMinor" bigint,"previousServiceMinor" bigint,"revisedServiceMinor" bigint,currency text,"serviceMinor" bigint,
   "taxMinor" bigint,"tipMinor" bigint,"refundMinor" bigint,"commissionMinor" bigint,"platformTaxMinor" bigint,consent jsonb,delivery text,"coveredBy" uuid)
  LEFT JOIN public.rab_material_changes c ON c.id=a."changeId" ORDER BY a."paymentId",c.seq;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>jsonb_array_length(p_adjustments) THEN RAISE EXCEPTION 'adjustments_incomplete'; END IF;
 IF coalesce(jsonb_typeof(p_pay),'null')<>'null' THEN
  INSERT INTO public.rab_delivered_pay(booking_id,change_id,decision_id,delivered_minor,undelivered_minor,commission_minor,pay_minor,currency)
  SELECT p_booking,(p_pay->>'changeId')::uuid,(SELECT d.id FROM public.rab_delivery_decisions d WHERE d.change_id=(p_pay->>'changeId')::uuid ORDER BY d.seq DESC LIMIT 1),(p_pay->>'deliveredServiceMinor')::bigint,
   (p_pay->>'undeliveredServiceMinor')::bigint,(p_pay->>'commissionMinor')::bigint,(p_pay->>'payMinor')::bigint,p_pay->>'currency';
 END IF;
 RETURN n;
END $$;

-- Finance decides how much of the service was delivered. Decided the same way twice, it answers with the first decision.
CREATE FUNCTION public.rab_decide_delivery(p_operator uuid,p_change uuid,p_delivered bigint,p_basis text,p_reference text,p_conduct_review boolean,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_material_changes; d public.rab_delivery_decisions; decision uuid;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF coalesce(p_delivered,-1)<0 OR p_conduct_review IS NULL OR coalesce(p_basis,'') NOT IN ('verified_time','accepted_milestones','agreed_handoff','finance_evidence')
   OR coalesce(length(btrim(p_reference)),0) NOT BETWEEN 1 AND 500 OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,c.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 PERFORM FROM public.rent_buddy_bookings WHERE id=c.booking_id FOR UPDATE;
 -- Nothing was given where the service had not begun. Nobody knows, for example, when the time to answer ended with the start.
 -- Where the Buddy cancelled, everything goes back by the installed rule.
 IF c.outcome NOT IN ('declined','expired','needs_review') OR c.outcome<>'needs_review' AND c.delivery='not_started' OR c.outcome='needs_review' AND c.booking_status_after='cancelled_by_buddy' THEN RETURN '{"refused":"nothing_to_decide"}'; END IF;
 IF p_delivered>c.original_minor THEN RETURN jsonb_build_object('refused','more_than_the_price','priceMinor',c.original_minor); END IF;
 SELECT * INTO d FROM public.rab_delivery_decisions WHERE change_id=c.id ORDER BY seq DESC LIMIT 1;
 IF FOUND AND (d.delivered_minor,d.basis,d.reference,d.conduct_review)=(p_delivered,p_basis,btrim(p_reference),p_conduct_review) THEN RETURN jsonb_build_object('decisionId',d.id,'replayed',true); END IF;
 IF EXISTS(SELECT FROM public.rab_change_adjustments WHERE change_id=c.id) OR EXISTS(SELECT FROM public.rab_delivered_pay WHERE change_id=c.id) THEN RETURN '{"refused":"carried_out_already"}'; END IF;
 INSERT INTO public.rab_delivery_decisions(change_id,delivered_minor,basis,reference,conduct_review,operator_id,reason) VALUES(c.id,p_delivered,p_basis,btrim(p_reference),p_conduct_review,p_operator,btrim(p_reason)) RETURNING id INTO decision;
 RETURN jsonb_build_object('decisionId',decision,'replayed',false);
END $$;

-- Finance says what other money on a charge was for. Said the same way twice, it answers with the first one.
CREATE FUNCTION public.rab_decide_other_refund(p_operator uuid,p_change uuid,p_payment uuid,p_covers boolean,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE c public.rab_material_changes; v public.rab_refund_covers; a public.rab_change_adjustments; decision uuid;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_covers IS NULL OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.id=p_payment AND p.booking_id=c.booking_id AND p.amount_captured_minor>0) THEN RETURN '{"refused":"not_found"}'; END IF;
 IF public.rab_own_booking(p_operator,c.booking_id) THEN RETURN '{"refused":"own_booking"}'; END IF;
 PERFORM FROM public.rent_buddy_bookings WHERE id=c.booking_id FOR UPDATE;
 -- A refund that is being asked for just now is there for all of what follows, or waits and finds this word (rab_price_refund_guard).
 PERFORM FROM public.rent_buddy_booking_payments WHERE id=p_payment FOR UPDATE;
 -- And one that was refused is not opened again meanwhile. Whoever does that holds its row, and waits here or is waited for.
 PERFORM FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id=p_payment ORDER BY f.id FOR UPDATE;
 IF c.outcome NOT IN ('accepted','applied') OR c.revised_minor>=c.original_minor THEN RETURN '{"refused":"nothing_to_decide"}'; END IF;
 SELECT * INTO v FROM public.rab_refund_covers WHERE change_id=c.id AND payment_id=p_payment ORDER BY seq DESC LIMIT 1;
 IF FOUND AND v.covers=p_covers THEN RETURN jsonb_build_object('decisionId',v.id,'replayed',true); END IF;
 -- Paid by other money, or by its own refund: one that was made, is under way, or failed and is still to be settled.
 SELECT * INTO a FROM public.rab_change_adjustments WHERE change_id=c.id AND payment_id=p_payment;
 IF FOUND AND (a.covered_by IS NOT NULL OR EXISTS(SELECT FROM public.rab_refund_attempts(p_payment) r WHERE (r.not_repeated_by IS NULL OR r.state NOT IN ('failed','canceled')) AND regexp_replace(r.idempotency_key,':again:[0-9]{1,6}$','')=a.request)) THEN RETURN '{"refused":"carried_out_already"}'; END IF;
 INSERT INTO public.rab_refund_covers(change_id,payment_id,booking_id,covers,operator_id,reason) VALUES(c.id,p_payment,c.booking_id,p_covers,p_operator,btrim(p_reason)) RETURNING id INTO decision;
 RETURN jsonb_build_object('decisionId',decision,'replayed',false);
END $$;

-- ── The answer ───────────────────────────────────────────────────────────────
-- Was something decided about the price or the end of this booking? Where the Buddy cancelled, the installed rule gives
-- everything back without this.
CREATE FUNCTION public.rab_booking_changed(p_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rab_material_changes c WHERE c.booking_id=p_booking AND (c.outcome IN ('declined','expired') OR c.outcome='needs_review' AND c.booking_status_after IS DISTINCT FROM 'cancelled_by_buddy'
  OR c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor))
$$;
-- The decision that set the price last. Other terms at the same price are none.
CREATE FUNCTION public.rab_last_price_change(p_booking uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT c.id FROM public.rab_material_changes c WHERE c.booking_id=p_booking AND c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor ORDER BY c.seq DESC LIMIT 1
$$;
-- Everything that the amounts of a booking are worked out from. An attempt that took nothing is not in it: the capture side
-- looks at those itself, and opening the very attempt that an answer allows must not end that answer.
CREATE FUNCTION public.rab_finance_basis(p_booking uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT jsonb_build_object(
  'changes',(SELECT coalesce(jsonb_agg(jsonb_build_array(c.id,c.outcome) ORDER BY c.seq),'[]') FROM public.rab_material_changes c WHERE c.booking_id=p_booking
    AND (c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor OR c.outcome IN ('declined','expired','needs_review'))),
  'covers',(SELECT max(v.seq) FROM public.rab_refund_covers v WHERE v.booking_id=p_booking),
  -- A booking that is cancelled the ordinary way has nothing more to pay, and one that is paid in cash is not paid here.
  'booking',(SELECT jsonb_build_array(b.status::text LIKE 'cancelled%',b.payment_mode) FROM public.rent_buddy_bookings b WHERE b.id=p_booking),
  'delivery',(SELECT max(d.seq) FROM public.rab_delivery_decisions d JOIN public.rab_material_changes c ON c.id=d.change_id WHERE c.booking_id=p_booking),
  'payments',(SELECT coalesce(jsonb_agg(jsonb_build_array(p.id,p.state,p.amount_captured_minor,p.amount_refunded_minor,public.rab_duplicate_standing(p.id),public.rab_payment_slot(p),
      -- With what the traveller has twice: that changes without any of the refunds.
      public.rab_all_outside(p.id),
      -- A dispute that was lost took money as well, and how much of it.
      (SELECT jsonb_agg(jsonb_build_array(x.key,x.value#>>'{accepted,state}',x.value#>>'{accepted,amountMinor}',x.value->'reconcile'='null'::jsonb) ORDER BY x.key) FROM jsonb_each(p.disputes) x)) ORDER BY p.id),'[]')
    FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking AND p.amount_captured_minor>0),
  'refunds',(SELECT coalesce(jsonb_agg(jsonb_build_array(f.id,f.state,f.amount_minor,f.not_repeated_by) ORDER BY f.id),'[]')
    FROM public.rent_buddy_payment_refunds f JOIN public.rent_buddy_booking_payments p ON p.id=f.booking_payment_id WHERE p.booking_id=p_booking AND p.amount_captured_minor>0))
$$;

-- Keeps what was worked out. `p_basis` is rab_finance_basis from before anything was read for it: when that is different by
-- now, the result may rest on old figures. Nothing is written then, and it is worked out again.
CREATE FUNCTION public.rab_record_finance_answer(p_booking uuid,p_basis jsonb,p_service_minor bigint,p_refund_minor bigint,p_currency text,p_held text,p_payable uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE change uuid; obligation uuid;
BEGIN
 PERFORM FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND OR p_payable IS NULL OR (p_held IS NULL)<>(num_nulls(p_service_minor,p_refund_minor,p_currency)=0) THEN RETURN '{"refused":"invalid_request"}'; END IF;
 IF public.rab_finance_basis(p_booking) IS DISTINCT FROM p_basis THEN RETURN '{"refused":"changed_since"}'; END IF;
 change:=public.rab_last_price_change(p_booking);
 IF p_held IS NULL AND change IS NOT NULL THEN
  INSERT INTO public.rab_finance_obligations(change_id,booking_id,service_minor,currency) VALUES(change,p_booking,p_service_minor,p_currency) ON CONFLICT DO NOTHING;
  SELECT o.id INTO STRICT obligation FROM public.rab_finance_obligations o WHERE o.change_id=change AND o.service_minor=p_service_minor AND o.currency=p_currency;
 END IF;
 INSERT INTO public.rab_finance_answers AS a(booking_id,change_id,obligation_id,refund_minor,held,counted,payable,basis)
 VALUES(p_booking,change,obligation,p_refund_minor,p_held,ARRAY(SELECT p.id FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking AND p.amount_captured_minor>0 ORDER BY p.id),p_payable,p_basis)
 ON CONFLICT (booking_id) DO UPDATE SET change_id=EXCLUDED.change_id,obligation_id=EXCLUDED.obligation_id,refund_minor=EXCLUDED.refund_minor,held=EXCLUDED.held,counted=EXCLUDED.counted,payable=EXCLUDED.payable,basis=EXCLUDED.basis,worked_out_at=clock_timestamp();
 -- An attempt that was opened for an earlier answer may not be paid any more. The capture side (Chat 01) looks at once.
 IF to_regprocedure('public.rab_supplement_recheck(uuid)') IS NOT NULL THEN EXECUTE 'SELECT public.rab_supplement_recheck($1)' USING p_booking; END IF;
 RETURN jsonb_build_object('obligation',obligation);
END $$;

-- Read by the capture side (rab_supplement_problem) and the booking side (rab_material_change_payment_state). Null: the booking
-- has no price decision. Service only, without tax. Nothing may be charged while refund_minor is above 0 (owner), or while
-- `held` gives a reason: `out_of_date` when something it rests on has changed, or it was never worked out.
CREATE FUNCTION public.rab_finance_obligation(p_booking uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT CASE WHEN a.booking_id IS NULL OR a.change_id IS DISTINCT FROM l.change OR a.basis IS DISTINCT FROM public.rab_finance_basis(p_booking) THEN jsonb_build_object('change',l.change,'held','out_of_date')
   WHEN a.held IS NOT NULL THEN jsonb_build_object('change',l.change,'held',a.held,'counted',to_jsonb(a.counted))
   ELSE jsonb_build_object('obligation',o.id,'change',l.change,'service_minor',o.service_minor,'refund_minor',a.refund_minor,'currency',o.currency,'counted',to_jsonb(a.counted)) END
  FROM (SELECT public.rab_last_price_change(p_booking) AS change) l LEFT JOIN public.rab_finance_answers a ON a.booking_id=p_booking LEFT JOIN public.rab_finance_obligations o ON o.id=a.obligation_id
 WHERE l.change IS NOT NULL
$$;

-- The bookings whose changes may not be settled, for the sweep: nothing was worked out, or it is out of date, held, or money is
-- still to go back. In order of their id, after `p_after`.
CREATE FUNCTION public.rab_changed_bookings(p_after uuid,p_limit integer) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT b.booking_id FROM (SELECT DISTINCT c.booking_id FROM public.rab_material_changes c WHERE c.outcome<>'open') b
  LEFT JOIN public.rab_finance_answers a ON a.booking_id=b.booking_id
 WHERE public.rab_booking_changed(b.booking_id) AND (p_after IS NULL OR b.booking_id>p_after) AND (a.booking_id IS NULL OR a.held IS NOT NULL OR a.refund_minor>0 OR a.basis IS DISTINCT FROM public.rab_finance_basis(b.booking_id))
 ORDER BY b.booking_id LIMIT least(greatest(p_limit,1),500)
$$;

-- ── Who has to wait for it ───────────────────────────────────────────────────
-- A worker, also one of an older server, marks a payout right before it sends it (4386). It cannot mark one with a charge of
-- a changed booking that Finance's answer does not name, or whose answer is missing or out of date. What a payout that did
-- leave came to is not touched by this: rab_reconcile_payout writes no mark.
CREATE FUNCTION public.rab_change_payout_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p LEFT JOIN public.rab_finance_answers a ON a.booking_id=p.booking_id WHERE p.id=ANY(NEW.booking_payment_ids) AND public.rab_booking_changed(p.booking_id)
   AND NOT coalesce(p.id=ANY(a.payable) AND a.basis=public.rab_finance_basis(p.booking_id),false)) THEN RAISE EXCEPTION 'finance_answer_required'; END IF;
 RETURN NEW;
END $$;
-- Its name comes before 4394's zz_rab_payout_clock_fence, which has to be the last to see a payout.
CREATE TRIGGER rab_change_payout_guard BEFORE UPDATE OF failure_code ON public.rent_buddy_monthly_payouts
 FOR EACH ROW WHEN (NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code) EXECUTE FUNCTION public.rab_change_payout_guard();

-- ── The refund of a lower price ──────────────────────────────────────────────
-- 3931's list and one more reason. Such a refund exists only for an adjustment on record, under its key and for its amount,
-- and not once Finance has said that other money paid it. That is asked when one is made, when its terms change, and when one that
-- was refused is opened again. What the provider answers about a refund is never turned down here, whatever was said meanwhile:
-- its money has moved, or it has not. An update takes no lock on the payment. It holds the refund already, and
-- rab_close_failed_refund (4393) takes the payment first.
ALTER TABLE public.rent_buddy_payment_refunds DROP CONSTRAINT rent_buddy_payment_refunds_reason_check,
 ADD CONSTRAINT rent_buddy_payment_refunds_reason_check CHECK (reason IN ('provider_cancelled','service_unavailable','safety_issue_upheld','cancelled_before_service','support_decision','duplicate','price_reduced'));
CREATE FUNCTION public.rab_price_refund_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' THEN PERFORM FROM public.rent_buddy_booking_payments p WHERE p.id=NEW.booking_payment_id FOR KEY SHARE;
 ELSIF (NEW.reason,NEW.idempotency_key,NEW.booking_payment_id)=(OLD.reason,OLD.idempotency_key,OLD.booking_payment_id)
   AND (NEW.refund_ref IS NOT NULL OR NEW.amount_minor IS NOT DISTINCT FROM OLD.amount_minor AND NOT (OLD.state='refused' AND NEW.state='requested')) THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM public.rab_change_adjustments a WHERE a.payment_id=NEW.booking_payment_id AND a.reason='price_reduced' AND a.covered_by IS NULL AND a.refund_minor=NEW.amount_minor AND a.currency=NEW.currency
   AND a.request=regexp_replace(NEW.idempotency_key,':again:[0-9]{1,6}$','')
   AND NOT coalesce((SELECT v.covers FROM public.rab_refund_covers v WHERE v.change_id=a.change_id AND v.payment_id=a.payment_id ORDER BY v.seq DESC LIMIT 1),false)) THEN RAISE EXCEPTION 'change_not_recorded'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_price_refund_guard BEFORE INSERT OR UPDATE OF reason,amount_minor,idempotency_key,booking_payment_id,state ON public.rent_buddy_payment_refunds
 FOR EACH ROW WHEN (NEW.reason='price_reduced') EXECUTE FUNCTION public.rab_price_refund_guard();

REVOKE ALL ON FUNCTION public.rab_change_payout_guard(),public.rab_booking_changed(uuid),public.rab_decide_other_refund(uuid,uuid,uuid,boolean,text),public.rab_change_adjustment_check(),public.rab_delivered_pay_check(),public.rab_record_change_adjustments(uuid,jsonb,jsonb),public.rab_decide_delivery(uuid,uuid,bigint,text,text,boolean,text),
 public.rab_last_price_change(uuid),public.rab_finance_basis(uuid),public.rab_record_finance_answer(uuid,jsonb,bigint,bigint,text,text,uuid[]),public.rab_finance_obligation(uuid),public.rab_changed_bookings(uuid,integer),
 public.rab_price_refund_guard() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_decide_other_refund(uuid,uuid,uuid,boolean,text),public.rab_record_change_adjustments(uuid,jsonb,jsonb),public.rab_decide_delivery(uuid,uuid,bigint,text,text,boolean,text),public.rab_finance_basis(uuid),
 public.rab_record_finance_answer(uuid,jsonb,bigint,bigint,text,text,uuid[]),public.rab_finance_obligation(uuid),public.rab_changed_bookings(uuid,integer) TO service_role;
COMMIT;
