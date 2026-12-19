BEGIN;

-- The booking is the quote owner. A revised allocation requires a fresh offer.
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_settlement_terms jsonb;
ALTER TABLE public.rab_accepted_segment_terms ADD COLUMN settlement_terms jsonb;

CREATE FUNCTION public.rab_check_settlement_quote() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE t jsonb:=NEW.rab_settlement_terms; m jsonb; ids text[]:='{}'; total bigint:=0;
BEGIN
 IF TG_OP='UPDATE' AND t IS DISTINCT FROM OLD.rab_settlement_terms THEN RAISE EXCEPTION 'fresh_quote_required'; END IF;
 IF t IS NULL THEN RETURN NEW; END IF;
 IF NEW.payment_mode IS DISTINCT FROM 'full_in_app' OR NEW.rab_quote_version IS NULL OR NEW.reviewed_total_minor IS NULL OR jsonb_typeof(t)<>'object'
 OR t->>'currency' IS DISTINCT FROM 'USD' OR t->>'buddyId' IS DISTINCT FROM NEW.buddy_id::text
 OR jsonb_typeof(t->'tipMinor') IS DISTINCT FROM 'number' OR (t->>'tipMinor') !~ '^[0-9]{1,9}$'
 OR jsonb_typeof(t->'serviceMinor') IS DISTINCT FROM 'number' OR t->'serviceMinor' IS DISTINCT FROM to_jsonb(NEW.reviewed_total_minor)
 OR jsonb_typeof(t->'milestones') IS DISTINCT FROM 'array' OR jsonb_array_length(t->'milestones')>32
 THEN RAISE EXCEPTION 'invalid_settlement_terms'; END IF;
 FOR m IN SELECT value FROM jsonb_array_elements(t->'milestones') LOOP
   IF NEW.package_id IS NULL AND NEW.offer_id IS NULL OR coalesce(m->>'id','') !~ '^[a-zA-Z0-9_-]{1,64}$'
   OR (m->>'id')=ANY(ids) OR jsonb_typeof(m->'label') IS DISTINCT FROM 'string'
   OR length(trim(m->>'label')) NOT BETWEEN 1 AND 120 OR jsonb_typeof(m->'amountMinor') IS DISTINCT FROM 'number'
   OR (m->>'amountMinor') !~ '^[0-9]{1,9}$' THEN RAISE EXCEPTION 'invalid_milestone'; END IF;
   ids:=array_append(ids,m->>'id'); total:=total+(m->>'amountMinor')::bigint;
 END LOOP;
 IF cardinality(ids)>0 AND total<>NEW.reviewed_total_minor THEN RAISE EXCEPTION 'milestones_do_not_reconcile'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_review_settlement_terms BEFORE INSERT OR UPDATE ON public.rent_buddy_bookings
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_settlement_quote();

CREATE OR REPLACE FUNCTION public.rab_pin_segment_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.status='requested' AND NEW.status IN ('confirmed','scheduled') AND NEW.rab_quote_version IS NOT NULL THEN
   INSERT INTO public.rab_accepted_segment_terms(booking_id,buddy_id,quote_version,basis,seconds,quoted_minor,currency,accepted_at,settlement_terms)
   VALUES(NEW.id,NEW.buddy_id,NEW.rab_quote_version,
     CASE WHEN NEW.package_id IS NULL AND NEW.offer_id IS NULL THEN 'timed' ELSE 'fixed' END,
     (NEW.duration_h*3600)::integer,NEW.reviewed_total_minor,'USD',NEW.confirmed_at,NEW.rab_settlement_terms);
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.rab_check_designated_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF b.rab_settlement_terms IS NOT NULL AND NOT EXISTS (
   SELECT FROM public.rab_accepted_segment_terms a JOIN public.rent_buddy_profiles bp ON bp.id=a.buddy_id
   JOIN public.payment_parties pp ON pp.profile_id=bp.user_id AND pp.id=NEW.recipient_party_id
   WHERE a.booking_id=b.id AND a.settlement_terms=b.rab_settlement_terms AND NEW.currency=a.currency
   AND NEW.tip_minor=(a.settlement_terms->>'tipMinor')::bigint AND NEW.service_minor=a.quoted_minor)
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_designated_payment BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_designated_payment();

-- Finance identifies delivered milestones and the tax credit from the tax owner's
-- receipt. The original charge, recipient, and payout remain immutable.
CREATE TABLE public.rab_segment_correction_terms (
 booking_id uuid PRIMARY KEY REFERENCES public.rab_accepted_segment_terms,
 payment_id uuid NOT NULL UNIQUE REFERENCES public.rent_buddy_booking_payments,
 actor uuid NOT NULL, reference text NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 500),
 delivered_ids text[] NOT NULL, tax_credit_minor bigint NOT NULL CHECK(tax_credit_minor>=0),
 commission_credit_minor bigint NOT NULL CHECK(commission_credit_minor>=0),
 tax_reference text, recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rab_segment_correction_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_segment_correction_terms FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_segment_correction_terms TO service_role;

ALTER FUNCTION public.rab_segment_allocation(uuid) RENAME TO rab_segment_allocation_legacy;
CREATE FUNCTION public.rab_segment_allocation(p_booking uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE a public.rab_accepted_segment_terms; c public.rab_segment_correction_terms; p public.rent_buddy_booking_payments;
 s public.rab_served_segments; meet public.rab_rescue_meetups; service bigint; commission bigint; basis text;
BEGIN
 SELECT * INTO a FROM public.rab_accepted_segment_terms WHERE booking_id=p_booking;
 IF a.settlement_terms IS NULL THEN RETURN public.rab_segment_allocation_legacy(p_booking); END IF;
 SELECT * INTO c FROM public.rab_segment_correction_terms WHERE booking_id=p_booking;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','finance_review','reason','delivery_and_tax_evidence_required'); END IF;
 SELECT * INTO STRICT p FROM public.rent_buddy_booking_payments WHERE id=c.payment_id;
 SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking AND buddy_id=a.buddy_id;
 SELECT * INTO meet FROM public.rab_rescue_meetups WHERE offer_id=p_booking AND verified_at=s.began_at;
 IF NOT FOUND OR meet.seconds NOT BETWEEN 1 AND a.seconds OR meet.total_minor<>a.quoted_minor OR s.ended_at<s.began_at
 THEN RAISE EXCEPTION 'verified_delivery_required'; END IF;
 IF jsonb_array_length(a.settlement_terms->'milestones')>0 THEN
   IF EXISTS(SELECT FROM unnest(c.delivered_ids) d WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(a.settlement_terms->'milestones') m WHERE m->>'id'=d))
   THEN RAISE EXCEPTION 'unknown_milestone'; END IF;
   SELECT coalesce(sum((m->>'amountMinor')::bigint),0) INTO service
   FROM jsonb_array_elements(a.settlement_terms->'milestones') m WHERE m->>'id'=ANY(c.delivered_ids);
   basis:='accepted_milestones';
 ELSIF cardinality(c.delivered_ids)>0 THEN RAISE EXCEPTION 'unknown_milestone';
 ELSIF a.basis='fixed' AND s.reason='session_ended' AND s.agreed_minor=a.quoted_minor THEN service:=a.quoted_minor; basis:='completed_fixed_segment';
 ELSIF a.basis='fixed' THEN RAISE EXCEPTION 'accepted_milestones_required';
 ELSIF s.reason='handoff' THEN service:=s.agreed_minor; basis:='agreed_handoff';
 ELSE service:=round(p.service_minor*least(extract(epoch FROM s.ended_at-s.began_at),meet.seconds)/meet.seconds); basis:='verified_time';
 END IF;
 IF service IS NULL OR service NOT BETWEEN 0 AND p.service_minor OR (s.agreed_minor IS NOT NULL AND s.agreed_minor<>service)
 THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
 -- Match the booking commission owner: floor ten percent in whole minor units.
 commission:=service/10;
 RETURN jsonb_build_object('state','calculated','basis',basis,'quoteVersion',a.quote_version,'currency',a.currency,
  'paymentId',p.id,'buddyId',a.buddy_id,'acceptedServiceMinor',p.service_minor,'deliveredServiceMinor',service,
  'undeliveredServiceMinor',p.service_minor-service,'commissionMinor',commission,'commissionCreditMinor',p.commission_minor-commission,
  'serviceEarningsMinor',service-commission,'tipDesignatedMinor',p.tip_minor,'tipRecipient',p.recipient_party_id,
  'taxCreditMinor',c.tax_credit_minor,'taxRetainedMinor',p.tax_minor-c.tax_credit_minor,'taxReference',c.tax_reference,
  'refundTargetMinor',p.service_minor-service+c.tax_credit_minor,'deliveredMilestones',c.delivered_ids);
END $$;

CREATE FUNCTION public.rab_review_segment_correction(p_admin uuid,p_booking uuid,p_payment uuid,p_delivered text[],
 p_tax_credit bigint,p_tax_reference text,p_reference text,p_due bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_segment_correction_terms; p public.rent_buddy_booking_payments; ids text[];
BEGIN
 PERFORM 1 FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 SELECT * INTO p FROM public.rent_buddy_booking_payments WHERE id=p_payment AND booking_id=p_booking FOR UPDATE;
 IF NOT FOUND OR p.state NOT IN ('succeeded','partially_refunded','refunded') OR p.amount_minor<>p.amount_captured_minor
 OR p.payer_fee_minor<>0 OR p.platform_tax_minor<>p.tax_minor OR p.commission_bps<>1000 OR p.commission_minor<>p.service_minor/10
 OR p_tax_credit IS NULL OR p_tax_credit NOT BETWEEN 0 AND p.tax_minor
 OR (p.tax_minor>0 AND (coalesce(length(trim(p_tax_reference)),0) NOT BETWEEN 1 AND 500 OR cardinality(p.tax_calculation_refs)=0))
 OR NOT EXISTS(SELECT FROM public.rab_accepted_segment_terms WHERE booking_id=p_booking AND settlement_terms IS NOT NULL)
 OR EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking AND id<>p.id AND state NOT IN ('failed','canceled'))
 THEN RAISE EXCEPTION 'payment_evidence_required'; END IF;
 IF NOT EXISTS(SELECT FROM public.rab_segment_correction_terms WHERE booking_id=p_booking)
 AND (p.amount_refunded_minor<>0 OR p.platform_fee_refunded_minor<>0 OR EXISTS(
 SELECT FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=p.id AND state IN ('requested','pending','succeeded')))
 THEN RAISE EXCEPTION 'prior_refund_requires_reconciliation'; END IF;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO ids FROM unnest(p_delivered) id;
 IF p_delivered IS NULL OR cardinality(ids)<>cardinality(p_delivered) OR array_position(ids,NULL) IS NOT NULL
 THEN RAISE EXCEPTION 'invalid_milestone'; END IF;
 INSERT INTO public.rab_segment_correction_terms(booking_id,payment_id,actor,reference,delivered_ids,tax_credit_minor,tax_reference,commission_credit_minor)
 VALUES(p_booking,p.id,p_admin,p_reference,ids,p_tax_credit,p_tax_reference,p.commission_minor-p_due/10) ON CONFLICT(booking_id) DO NOTHING;
 SELECT * INTO STRICT c FROM public.rab_segment_correction_terms WHERE booking_id=p_booking;
 IF (c.payment_id,c.delivered_ids,c.tax_credit_minor,c.tax_reference,c.reference) IS DISTINCT FROM
 (p_payment,ids,p_tax_credit,p_tax_reference,p_reference) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
 RETURN public.rab_decide_segment(p_admin,p_booking,p_due,p_reference);
END $$;

ALTER FUNCTION public.rab_segment_statement(uuid) RENAME TO rab_segment_statement_legacy;
CREATE FUNCTION public.rab_segment_statement(p_booking uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE summary jsonb:=public.rab_segment_statement_legacy(p_booking); a jsonb; p public.rent_buddy_booking_payments;
 remaining bigint; expected_fee bigint; outcome text;
BEGIN
 IF summary IS NULL OR summary->>'state' IN ('reconciled','decision_required','cash_review','refund_pending') THEN RETURN summary; END IF;
 SELECT pay.* INTO p FROM public.rab_segment_correction_terms c JOIN public.rent_buddy_booking_payments pay ON pay.id=c.payment_id WHERE c.booking_id=p_booking;
 IF NOT FOUND THEN RETURN summary; END IF;
 a:=public.rab_segment_allocation(p_booking);
 remaining:=(a->>'refundTargetMinor')::bigint-p.amount_refunded_minor;
 expected_fee:=(a->>'commissionCreditMinor')::bigint+(a->>'taxCreditMinor')::bigint;
 outcome:=CASE WHEN p.state NOT IN ('succeeded','partially_refunded','refunded') OR p.amount_captured_minor<>p.amount_minor
   OR EXISTS(SELECT FROM public.rab_cash_reports WHERE booking_id=p_booking) OR p.provider_cancel_owed
   OR EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking AND id<>p.id AND (provider_cancel_owed OR state NOT IN ('failed','canceled')))
   THEN 'finance_reconciliation' WHEN remaining>0 THEN 'refund_due'
   WHEN remaining<0 OR p.payout_id IS NOT NULL OR p.platform_fee_refunded_minor<>expected_fee
   OR p.platform_fee_collected_minor<>p.commission_minor+p.platform_tax_minor
   OR NOT EXISTS(SELECT FROM public.payment_transactions tx
      JOIN public.payment_ledger_entries e ON e.transaction_id=tx.id JOIN public.payment_accounts acct ON acct.id=e.account_id
      WHERE tx.scope='rab_payments' AND tx.currency=p.currency AND tx.cause_kind='booking' AND tx.cause_id=p_booking::text
      AND tx.kind IN ('capture','refund') AND starts_with(tx.idempotency_key,'rabpay:'||p.id::text||':')
      HAVING count(*)>0 AND coalesce(sum(e.amount_minor) FILTER(WHERE acct.account_type='tax_withheld'),0)=(a->>'taxRetainedMinor')::bigint
      AND coalesce(sum(e.amount_minor) FILTER(WHERE acct.account_type='platform_revenue'),0)=(a->>'commissionMinor')::bigint
      AND coalesce(sum(e.amount_minor) FILTER(WHERE acct.account_type='user_payable' AND acct.owner_id=p.recipient_party_id),0)
         =(a->>'serviceEarningsMinor')::bigint+p.tip_minor
      AND coalesce(sum(e.amount_minor) FILTER(WHERE acct.account_type='processor_clearing'),0)=p.amount_refunded_minor-p.amount_captured_minor)
   THEN 'finance_reconciliation' ELSE 'balanced' END;
 RETURN summary||jsonb_build_object('state',outcome,'allocation',a,'refundDueMinor',CASE WHEN outcome='refund_due' THEN remaining END);
END $$;

-- The old decision endpoint must not settle a reviewed allocation without evidence.
CREATE OR REPLACE FUNCTION public.rab_check_segment_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a jsonb:=public.rab_segment_allocation(NEW.booking_id);
BEGIN
 IF a->>'reason'='delivery_and_tax_evidence_required' OR (a->>'state'='calculated' AND NEW.due_minor<>(a->>'deliveredServiceMinor')::bigint)
 THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.rab_check_settlement_quote(),public.rab_check_designated_payment(),public.rab_segment_allocation(uuid),
 public.rab_segment_statement(uuid),public.rab_review_segment_correction(uuid,uuid,uuid,text[],bigint,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_segment_allocation(uuid),public.rab_segment_statement(uuid),
 public.rab_review_segment_correction(uuid,uuid,uuid,text[],bigint,text,text,bigint) TO service_role;
CREATE OR REPLACE FUNCTION public.rab_check_appointment_charge() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF b.rab_quote_version IS NOT NULL AND
   (b.status NOT IN ('scheduled','confirmed','in_progress','completed_pending_traveler_confirmation','completed')
    OR NEW.currency<>'USD' OR b.rab_accepted_version IS DISTINCT FROM b.rab_quote_version
    OR CASE WHEN b.rab_settlement_terms IS NULL THEN NEW.amount_minor-NEW.tip_minor<>b.reviewed_total_minor
       ELSE NEW.service_minor<>b.reviewed_total_minor OR NEW.payer_fee_minor<>0
       OR NEW.amount_minor<>NEW.service_minor+NEW.tip_minor+NEW.tax_minor END)
 THEN RAISE EXCEPTION 'appointment_payment_review_required'; END IF;
 RETURN NEW;
END $$;

-- Enrich only the occurrences that the current plan reader already exposes.
ALTER FUNCTION public.rab_plan_view(uuid,uuid) RENAME TO rab_plan_view_before_settlement;
CREATE FUNCTION public.rab_plan_view(p_actor uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE plan jsonb:=public.rab_plan_view_before_settlement(p_actor,p_id); enriched jsonb;
BEGIN
 IF plan IS NULL THEN RETURN NULL; END IF;
 SELECT jsonb_agg(CASE WHEN b.rab_settlement_terms IS NULL THEN e ELSE e||jsonb_build_object('settlementTerms',b.rab_settlement_terms) END ORDER BY ord)
 INTO enriched FROM jsonb_array_elements(plan->'occurrences') WITH ORDINALITY AS x(e,ord)
 LEFT JOIN public.rent_buddy_bookings b ON b.id=(e->>'id')::uuid AND (plan->>'traveler'='true' OR e->>'mine'='true');
 IF enriched IS NULL OR enriched=plan->'occurrences' THEN RETURN plan; END IF;
 RETURN plan||jsonb_build_object('occurrences',enriched,'token',encode(sha256(convert_to((plan->>'token')||enriched::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION public.rab_plan_view(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_view(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.rab_payment_case_evidence(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_payment_case_with_responsibility(p_booking)||jsonb_build_object('allocation',public.rab_segment_allocation(p_booking),
   'acceptedTerms',(SELECT settlement_terms FROM public.rab_accepted_segment_terms WHERE booking_id=p_booking),
   'reviewedCorrection',(SELECT jsonb_build_object('paymentId',c.payment_id,'deliveredMilestones',c.delivered_ids,
     'taxCreditMinor',c.tax_credit_minor,'taxReference',c.tax_reference,'dueMinor',d.due_minor,'reference',c.reference)
     FROM public.rab_segment_correction_terms c JOIN public.rab_segment_decisions d USING(booking_id) WHERE c.booking_id=p_booking),
   'taxReceipts',coalesce((SELECT jsonb_agg(jsonb_build_object('paymentId',id,'taxMinor',tax_minor,'references',tax_calculation_refs))
       FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking),'[]'));
$$;
COMMIT;
