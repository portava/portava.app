-- Independent, test-money-only booking contract. Installation creates no
-- earnings and leaves all historical reservations on their original policy.
BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES('rab_verified_booking_commission',false) ON CONFLICT(flag) DO NOTHING;
ALTER TABLE public.rent_buddy_bookings ADD COLUMN hold_booking_commission boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.lock_verified_booking_commission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.hold_booking_commission := EXISTS(SELECT FROM public.feature_flags WHERE flag='rab_verified_booking_commission' AND enabled);
    IF NEW.hold_booking_commission AND (NEW.ledger_allocation_version<>2 OR
        nullif(to_jsonb(NEW)->'booking_rate_terms'->>'version','') IS NULL) THEN
      RAISE EXCEPTION 'Verified commission requires a pinned booking rate and cumulative allocation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.hold_booking_commission IS DISTINCT FROM OLD.hold_booking_commission THEN
    RAISE EXCEPTION 'Commission recognition is fixed at booking creation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_lock_verified_booking_commission BEFORE INSERT OR UPDATE OF hold_booking_commission ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.lock_verified_booking_commission();

-- Opaque booking/payment references carry no profile or connected-account ID.
-- Only service functions can write these facts. No FK blocks account erasure.
CREATE TABLE public.rent_buddy_commission_proofs (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id uuid NOT NULL, payment_id uuid NOT NULL, provider text NOT NULL, event_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('capture','refund','dispute')), reference text NOT NULL, currency text NOT NULL,
  amount_minor bigint NOT NULL CHECK((kind='dispute' AND amount_minor=0) OR (kind<>'dispute' AND amount_minor>0)), booked_commission_minor bigint, collected_fee_minor bigint, rate_version text,
  CHECK(kind<>'capture' OR (booked_commission_minor IS NOT NULL AND booked_commission_minor>=0 AND collected_fee_minor IS NOT NULL AND collected_fee_minor>=booked_commission_minor AND rate_version IS NOT NULL)), occurred_at timestamptz NOT NULL,
  CONSTRAINT rb_commission_signed_event UNIQUE(provider,event_id),
  CONSTRAINT rb_commission_signed_object UNIQUE(provider,kind,reference)
);
CREATE UNIQUE INDEX rb_commission_one_capture ON public.rent_buddy_commission_proofs(booking_id) WHERE kind='capture';
CREATE INDEX rb_commission_proofs_by_booking ON public.rent_buddy_commission_proofs(booking_id,seq);

-- Distinct provider events can attest the same refund. Bind every acknowledged
-- event to its first object even when the underlying proof already existed.
CREATE TABLE public.rent_buddy_commission_event_bindings (
  provider text NOT NULL, event_id text NOT NULL, proof_id bigint NOT NULL REFERENCES public.rent_buddy_commission_proofs(seq),
  PRIMARY KEY(provider,event_id)
);
ALTER TABLE public.rent_buddy_commission_event_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rent_buddy_commission_event_bindings FROM PUBLIC,anon,authenticated,service_role;

-- Each reversal, including one that rounded to zero, names both the original
-- earning and its own successful refund. The ledger itself stays append-only.
CREATE TABLE public.rent_buddy_commission_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), booking_id uuid NOT NULL,
  proof_id bigint NOT NULL UNIQUE REFERENCES public.rent_buddy_commission_proofs(seq),
  earning_id uuid REFERENCES public.rent_buddy_commission_entries(id),
  rate_version text NOT NULL, currency text NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor>=0),
  recognized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ledger_tx uuid UNIQUE REFERENCES public.payment_transactions(id)
);
CREATE UNIQUE INDEX rb_commission_one_earning ON public.rent_buddy_commission_entries(booking_id) WHERE earning_id IS NULL;
CREATE INDEX rb_commission_splits ON public.rent_buddy_commission_entries(earning_id) WHERE earning_id IS NOT NULL;
ALTER TABLE public.rent_buddy_commission_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rent_buddy_commission_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rent_buddy_commission_proofs,public.rent_buddy_commission_entries FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.rent_buddy_commission_proofs_seq_seq FROM PUBLIC,anon,authenticated,service_role;

-- Fail closed if a pre-4058 server tries to recognize a held booking directly
-- at capture. Individual booked revenue legs must match a pending instruction.
CREATE FUNCTION public.guard_verified_booking_revenue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.payment_transactions%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT FROM public.payment_accounts WHERE id=NEW.account_id AND account_type='platform_revenue') THEN RETURN NEW; END IF;
  SELECT * INTO STRICT t FROM public.payment_transactions WHERE id=NEW.transaction_id;
  IF t.subject_kind<>'booking' OR t.subject_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN NEW; END IF;
  IF EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=t.subject_id::uuid AND hold_booking_commission) AND NOT EXISTS(
    SELECT FROM public.rent_buddy_commission_entries e WHERE e.booking_id=t.subject_id::uuid AND e.ledger_tx IS NULL
      AND t.scope='rab_service_commission' AND t.idempotency_key='rabearned:'||e.id AND t.currency=e.currency
      AND NEW.amount_minor=CASE WHEN e.earning_id IS NULL THEN e.amount_minor ELSE -e.amount_minor END
  ) THEN RAISE EXCEPTION 'Commission awaits a verified booking service instruction' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_verified_booking_revenue BEFORE INSERT ON public.payment_ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.guard_verified_booking_revenue();

CREATE FUNCTION public.post_verified_booking_commission(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.rent_buddy_commission_entries%ROWTYPE; reserve uuid; revenue uuid; tx uuid; credit bigint;
BEGIN
  SELECT * INTO STRICT e FROM public.rent_buddy_commission_entries WHERE id=p_id;
  IF e.amount_minor=0 OR e.ledger_tx IS NOT NULL THEN RETURN; END IF;
  reserve := (public.payment_account_ensure(jsonb_build_object('owner_kind','platform','owner_label','portava','account_type','hold_reserve','currency',e.currency))->>'account_id')::uuid;
  revenue := (public.payment_account_ensure(jsonb_build_object('owner_kind','platform','owner_label','portava','account_type','platform_revenue','currency',e.currency))->>'account_id')::uuid;
  credit := CASE WHEN e.earning_id IS NULL THEN e.amount_minor ELSE -e.amount_minor END;
  tx := (public.payment_post_transaction(jsonb_build_object(
    'scope','rab_service_commission','idempotency_key','rabearned:'||e.id,
    'kind',CASE WHEN e.earning_id IS NULL THEN 'fee' ELSE 'refund' END,
    'currency',e.currency,'original_currency',e.currency,'original_amount_minor',e.amount_minor,
    'cause_kind','booking','cause_id',e.booking_id,'subject_kind','booking','subject_id',e.booking_id,
    'attribution_version','verified-booking/v1','beneficiary_account_id',CASE WHEN credit>0 THEN revenue ELSE reserve END,
    'occurred_at',e.recognized_at,'entries',jsonb_build_array(
      jsonb_build_object('account_id',reserve,'amount_minor',-credit,'entry_reason',CASE WHEN credit>0 THEN 'hold_release' ELSE 'refund' END),
      jsonb_build_object('account_id',revenue,'amount_minor',credit,'entry_reason',CASE WHEN credit>0 THEN 'platform_fee' ELSE 'refund' END)
    )))->>'transaction_id')::uuid;
  UPDATE public.rent_buddy_commission_entries SET ledger_tx=tx WHERE id=e.id;
END $$;

CREATE FUNCTION public.reconcile_verified_booking_commission(p_booking uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.rent_buddy_bookings%ROWTYPE; c public.rent_buddy_commission_proofs%ROWTYPE;
  pay public.rent_buddy_booking_payments%ROWTYPE; earning public.rent_buddy_commission_entries%ROWTYPE;
  refund public.rent_buddy_commission_proofs%ROWTYPE; gross bigint; seen bigint; reversed bigint; target bigint; entry_id uuid; last_recognition timestamptz;
  cash_captured numeric; cash_refunded numeric; commission_held numeric;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking AND hold_booking_commission FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO c FROM public.rent_buddy_commission_proofs WHERE booking_id=p_booking AND kind='capture';
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO STRICT pay FROM public.rent_buddy_booking_payments WHERE id=c.payment_id;
  SELECT coalesce(sum(amount_minor),0) INTO gross FROM public.rent_buddy_commission_proofs WHERE payment_id=c.payment_id AND kind='refund';
  IF gross>c.amount_minor THEN RAISE EXCEPTION 'Successful refunds exceed original capture' USING ERRCODE='23514'; END IF;
  -- Neither an API snapshot alone nor an unbound aggregate refund can post
  -- revenue. Wait for both the physical cash movement and named signed facts.
  IF pay.amount_captured_minor<>c.amount_minor OR pay.amount_refunded_minor<>gross OR pay.intent_state IS DISTINCT FROM 'succeeded'
     OR NOT EXISTS(SELECT FROM public.rent_buddy_ledger_allocation_cursors
       WHERE payment_id=pay.id AND kind='capture' AND amount_minor=c.amount_minor AND fee_minor=c.collected_fee_minor) THEN RETURN; END IF;
  -- The reserve is pooled by currency. Release only the funds actually
  -- recorded for this payment, never another booking's reserve or a mutable
  -- projection without its corresponding capture/refund cash transactions.
  SELECT coalesce(-sum(e.amount_minor) FILTER (WHERE t.kind='capture' AND a.account_type='processor_clearing' AND owner.label=pay.provider),0),
    coalesce(sum(e.amount_minor) FILTER (WHERE t.kind='refund' AND a.account_type='processor_clearing' AND owner.label=pay.provider),0),
    coalesce(sum(e.amount_minor) FILTER (WHERE t.kind='capture' AND a.account_type='hold_reserve' AND owner.label='portava'),0)
    INTO cash_captured,cash_refunded,commission_held
    FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
    JOIN public.payment_accounts a ON a.id=e.account_id JOIN public.payment_parties owner ON owner.id=a.owner_id
    WHERE t.scope='rab_payments' AND t.subject_kind='booking' AND t.subject_id=p_booking::text
      AND t.currency=c.currency AND t.kind IN ('capture','refund')
      AND t.idempotency_key LIKE 'rabpay:'||pay.id||':v2:'||t.kind||':%';
  IF cash_captured<>c.amount_minor OR cash_refunded<>gross OR commission_held<>c.booked_commission_minor THEN RETURN; END IF;
  SELECT * INTO earning FROM public.rent_buddy_commission_entries WHERE booking_id=p_booking AND earning_id IS NULL;
  IF NOT FOUND THEN
    -- An original edition with any cash share requires separate split and
    -- rounding legs. Expiry of temporary referral evidence cannot free it.
    IF (to_jsonb(b)->'booking_rate_terms'->>'launchCashShareBps')::integer IS DISTINCT FROM 0 OR
       (to_jsonb(b)->'booking_rate_terms'->>'referralNetCommissionBps')::integer IS DISTINCT FROM 0 THEN RETURN; END IF;
    -- A provider dispute observed by this booking service can arrive out of
    -- order or coexist with another dispute. A later mutable status cannot
    -- certify that every hold is clear. No cash release is implemented here.
    IF EXISTS(SELECT FROM public.rent_buddy_commission_proofs WHERE booking_id=p_booking AND kind='dispute') THEN RETURN; END IF;
    IF pay.state NOT IN ('succeeded','partially_refunded','refunded') OR NOT EXISTS(
      SELECT FROM public.traveler_confirmed_booking_services WHERE booking_id=p_booking) THEN RETURN; END IF;
    INSERT INTO public.rent_buddy_commission_entries(booking_id,proof_id,rate_version,currency,amount_minor)
      VALUES(p_booking,c.seq,c.rate_version,c.currency,c.booked_commission_minor) RETURNING * INTO earning;
    PERFORM public.post_verified_booking_commission(earning.id);
  END IF;
  SELECT coalesce(sum(p.amount_minor),0),coalesce(sum(e.amount_minor),0),max(e.recognized_at) INTO seen,reversed,last_recognition
    FROM public.rent_buddy_commission_entries e JOIN public.rent_buddy_commission_proofs p ON e.proof_id=p.seq WHERE e.earning_id=earning.id;
  FOR refund IN SELECT p.* FROM public.rent_buddy_commission_proofs p WHERE p.payment_id=c.payment_id AND p.kind='refund'
    AND NOT EXISTS(SELECT FROM public.rent_buddy_commission_entries e WHERE e.proof_id=p.seq) ORDER BY p.seq LOOP
    seen:=seen+refund.amount_minor;
    target:=trunc(earning.amount_minor::numeric*seen/c.amount_minor)::bigint;
    INSERT INTO public.rent_buddy_commission_entries(booking_id,proof_id,earning_id,rate_version,currency,amount_minor,recognized_at)
      VALUES(p_booking,refund.seq,earning.id,earning.rate_version,earning.currency,target-reversed,
             greatest(clock_timestamp(),earning.recognized_at,last_recognition))
      RETURNING id,recognized_at INTO entry_id,last_recognition;
    PERFORM public.post_verified_booking_commission(entry_id);
    reversed:=target;
  END LOOP;
END $$;

CREATE FUNCTION public.record_verified_booking_commission(p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pay public.rent_buddy_booking_payments%ROWTYPE; b public.rent_buddy_bookings%ROWTYPE;
  receipt public.payment_webhook_events%ROWTYPE; prior public.rent_buddy_commission_proofs%ROWTYPE;
  amount bigint := (p->>'amount')::bigint; k text := p->>'kind'; ref text := p->>'reference';
BEGIN
  SELECT * INTO STRICT pay FROM public.rent_buddy_booking_payments WHERE id=(p->>'payment')::uuid;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=pay.booking_id FOR NO KEY UPDATE;
  IF NOT b.hold_booking_commission THEN RETURN; END IF;
  SELECT * INTO STRICT receipt FROM public.payment_webhook_events WHERE provider=p->>'provider' AND provider_event_id=p->>'event';
  IF receipt.endpoint<>'connect' OR pay.livemode OR pay.provider IS DISTINCT FROM p->>'provider'
     OR pay.intent_ref IS DISTINCT FROM p->>'intent' OR pay.recipient_ref IS DISTINCT FROM p->>'recipient' OR pay.currency IS DISTINCT FROM p->>'currency'
     OR ref IS NULL OR length(ref) NOT BETWEEN 1 AND 255 OR amount IS NULL OR (k='dispute' AND amount<>0) OR (k<>'dispute' AND amount NOT BETWEEN 1 AND pay.amount_minor)
     OR pay.commission_rule_version IS DISTINCT FROM 'rab-booking/'||(to_jsonb(b)->'booking_rate_terms'->>'version')
     OR pay.commission_bps IS DISTINCT FROM (to_jsonb(b)->'booking_rate_terms'->>'buddyCommissionBps')::integer
     OR pay.platform_payer_fee_minor<>0 OR pay.payer_fee_minor<>0
     OR pay.commission_minor<>trunc(pay.service_minor::numeric*pay.commission_bps/10000)
     OR k IS NULL OR k NOT IN ('capture','refund','dispute') THEN
    RAISE EXCEPTION 'Verified commission fact does not match booked terms' USING ERRCODE='23514';
  END IF;
  IF (k='capture' AND receipt.event_type NOT IN ('payment_intent.succeeded','charge.succeeded','charge.captured'))
     OR (k='refund' AND receipt.event_type NOT IN ('refund.created','refund.updated','refund.succeeded','charge.refund.updated'))
     OR (k='dispute' AND receipt.event_type NOT LIKE 'charge.dispute.%' AND receipt.event_type NOT LIKE 'dispute.%') THEN
    RAISE EXCEPTION 'Webhook type does not attest this financial fact' USING ERRCODE='23514';
  END IF;
  IF k='capture' AND (ref IS DISTINCT FROM pay.intent_ref OR amount<>pay.amount_minor OR
      (p->>'fee')::bigint IS DISTINCT FROM pay.commission_minor+pay.platform_tax_minor) THEN
    RAISE EXCEPTION 'Verified gross capture and collected commission differ' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.rent_buddy_commission_proofs(booking_id,payment_id,provider,event_id,kind,reference,currency,amount_minor,occurred_at,booked_commission_minor,collected_fee_minor,rate_version)
    VALUES(b.id,pay.id,pay.provider,receipt.provider_event_id,k,ref,pay.currency,amount,receipt.occurred_at,
      CASE WHEN k='capture' THEN pay.commission_minor END,CASE WHEN k='capture' THEN (p->>'fee')::bigint END,
      CASE WHEN k='capture' THEN pay.commission_rule_version END) ON CONFLICT DO NOTHING;
  SELECT * INTO prior FROM public.rent_buddy_commission_proofs WHERE provider=pay.provider AND kind=k AND reference=ref;
  IF NOT FOUND OR prior.payment_id<>pay.id OR prior.amount_minor<>amount OR prior.currency<>pay.currency OR EXISTS(
    SELECT FROM public.rent_buddy_commission_proofs WHERE provider=pay.provider AND event_id=receipt.provider_event_id AND seq<>prior.seq)
  THEN RAISE EXCEPTION 'Conflicting verified commission proof' USING ERRCODE='23514'; END IF;
  INSERT INTO public.rent_buddy_commission_event_bindings(provider,event_id,proof_id)
    VALUES(pay.provider,receipt.provider_event_id,prior.seq) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.rent_buddy_commission_event_bindings
    WHERE provider=pay.provider AND event_id=receipt.provider_event_id AND proof_id=prior.seq) THEN
    RAISE EXCEPTION 'Verified event already identifies a different financial fact' USING ERRCODE='23514';
  END IF;
  PERFORM public.reconcile_verified_booking_commission(b.id);
END $$;

CREATE FUNCTION public.on_verified_booking_commission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_bookings' THEN PERFORM public.reconcile_verified_booking_commission(NEW.id);
  ELSE PERFORM public.reconcile_verified_booking_commission(NEW.booking_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER commission_on_completion AFTER UPDATE OF status ON public.rent_buddy_bookings FOR EACH ROW
  WHEN (NEW.hold_booking_commission AND NEW.status='completed') EXECUTE FUNCTION public.on_verified_booking_commission();
CREATE TRIGGER commission_on_confirmation AFTER INSERT ON public.buddy_booking_events FOR EACH ROW
  WHEN (NEW.event IN ('completed','traveler_confirmed')) EXECUTE FUNCTION public.on_verified_booking_commission();
CREATE TRIGGER commission_on_payment AFTER UPDATE OF state,amount_captured_minor,amount_refunded_minor ON public.rent_buddy_booking_payments
  FOR EACH ROW EXECUTE FUNCTION public.on_verified_booking_commission();

-- This rehearsal creates journal entries only. It cannot authorize disbursement
-- through the pre-existing monthly payout workflow.
CREATE FUNCTION public.prevent_commission_rehearsal_payout() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_monthly_payouts' THEN
    IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_bookings b ON b.id=p.booking_id
      WHERE b.hold_booking_commission AND p.id=ANY(NEW.booking_payment_ids)) THEN
      RAISE EXCEPTION 'Settlement is disabled for this booking commission rehearsal' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.payout_id IS NOT NULL AND EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=NEW.booking_id AND hold_booking_commission)
    THEN RAISE EXCEPTION 'Settlement is disabled for this booking commission rehearsal' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_no_settlement BEFORE INSERT OR UPDATE OF payout_id ON public.rent_buddy_booking_payments
FOR EACH ROW WHEN (NEW.payout_id IS NOT NULL) EXECUTE FUNCTION public.prevent_commission_rehearsal_payout();
CREATE TRIGGER commission_no_payout_plan BEFORE INSERT OR UPDATE OF booking_payment_ids ON public.rent_buddy_monthly_payouts
FOR EACH ROW EXECUTE FUNCTION public.prevent_commission_rehearsal_payout();
REVOKE ALL ON FUNCTION public.lock_verified_booking_commission(),public.guard_verified_booking_revenue(),
  public.post_verified_booking_commission(uuid),public.reconcile_verified_booking_commission(uuid),
  public.on_verified_booking_commission(),public.prevent_commission_rehearsal_payout(),
  public.record_verified_booking_commission(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_verified_booking_commission(jsonb) TO service_role;
COMMIT;
