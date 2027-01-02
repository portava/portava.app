-- 4392 · Finance settles a Buddy refund whose outcome nobody recorded (Payments owner, 2026-12-18).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4392
-- was free on every branch and worktree checked on 2026-12-18. It depends on
-- 3931 (refunds) and 4386, and replaces two functions: rab_rescue_finance_state (4219) and
-- rab_check_replacement_finance (4204).
--
-- THE GAP. A refund that was sent and never answered stays `pending` without a
-- provider reference. It keeps its charge out of every payout, which is right,
-- but when the provider's event never comes nothing could ever close it.
--
-- THE RULE (owner, 2026-12-18). Finance settles it from what the provider says,
-- never from what the operator says. So this function takes no outcome. The API
-- server reads the provider, and the outcome follows from that reading here:
--   made      the provider has the refund and reports it succeeded
--   pending   the provider has it and has not finished; the refund stays blocked
--   failed    the provider has it and reports it failed or canceled
--   not_made  every refund of the charge was read, none is this request's, none
--             could have been made in its place unexplained, and the request can
--             no longer be sent
-- Anything else is refused and changes nothing. The payment, the account, the
-- amount, the currency and the mode must all match what is recorded here.
--
-- FINANCE ONLY. `rab_finance_operators` names who may decide. No API role can
-- write it: the database owner adds and revokes operators. While it is empty,
-- nobody can settle anything.
--
-- THE RECORD. One row per refund and outcome, never changed and never deleted:
-- who, when, why, what the provider said, and what the refund said before.
-- Money is not booked here. The API server books it through the same counters,
-- and so under the same journal keys, as the provider's own event.
--
-- A FAILED ATTEMPT IS NOT OVER. The provider keeps its intent open, and the payer can still complete it. A closed
-- rescue therefore stays in reconciliation, not `released`, until the provider has ended every attempt of its booking.
-- For the same reason a booking cannot be replaced while ending one of its attempts is owed: the traveller could pay twice.
--
-- DEPLOY ORDER. Apply before the worker that calls it: until then the service
-- client's capability check refuses the call and nothing is changed.
-- Rollback: db/rollback/2026-12-18-4392-rab-refund-reconciliation-rollback.sql.
BEGIN;
SET LOCAL lock_timeout='3s';

DO $pre$
BEGIN
 IF to_regclass('public.rent_buddy_payment_refunds') IS NULL OR to_regprocedure('public.rab_payout_balance(uuid,text,uuid)') IS NULL
   OR to_regprocedure('public.rab_rescue_finance_state(public.rent_buddy_bookings)') IS NULL OR to_regprocedure('public.rab_check_replacement_finance()') IS NULL
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4392): 3931, 4204, 4219 and 4386 must be applied first.'; END IF;
END $pre$;

-- When a refund was first sent. The provider keeps a request's key from then on, and not from when the refund was asked
-- for: one that was turned away and opened again later is sent for the first time long after it was recorded.
ALTER TABLE public.rent_buddy_payment_refunds ADD COLUMN first_sent_at timestamptz;
COMMENT ON COLUMN public.rent_buddy_payment_refunds.first_sent_at IS
 '4392: when this refund was first sent to the provider. Null when nobody has sent it, and for one sent before 4392, whose created_at stands in. On a requested refund: it was stopped before, at this time, and the provider may hold its refusal.';

CREATE TABLE public.rab_finance_operators (
 user_id uuid PRIMARY KEY,
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 granted_by text NOT NULL CHECK(length(trim(granted_by)) BETWEEN 2 AND 200),
 revoked_at timestamptz
);
COMMENT ON TABLE public.rab_finance_operators IS
 '4392: who may take a Finance decision about Buddy money. Written by the database owner only. Being an administrator is required as well, and is checked by the API.';
ALTER TABLE public.rab_finance_operators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_finance_operators FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.rab_finance_operator(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rab_finance_operators o WHERE o.user_id=p_user AND o.revoked_at IS NULL)
$$;

CREATE TABLE public.rab_refund_reconciliations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 refund_id uuid NOT NULL REFERENCES public.rent_buddy_payment_refunds(id) ON DELETE RESTRICT,
 outcome text NOT NULL CHECK(outcome IN ('made','pending','failed','not_made')),
 refund_ref text,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 2000),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 previous jsonb NOT NULL CHECK(jsonb_typeof(previous)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT rrr_once UNIQUE(refund_id,outcome),
 CONSTRAINT rrr_reference CHECK((outcome='not_made')=(refund_ref IS NULL))
);
COMMENT ON TABLE public.rab_refund_reconciliations IS
 '4392: every Finance settlement of a Buddy refund, with the operator, the reason and what the provider said. Append only.';
ALTER TABLE public.rab_refund_reconciliations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_refund_reconciliations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_refund_reconciliations TO service_role;

-- Shared by every Finance record: a decision is history, also for the owner.
CREATE FUNCTION public.rab_finance_record_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 RAISE EXCEPTION 'A Finance decision is never changed or removed (%).',TG_TABLE_NAME USING ERRCODE='RB409';
END $$;
CREATE TRIGGER rrr_append_only BEFORE UPDATE OR DELETE ON public.rab_refund_reconciliations
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rrr_no_truncate BEFORE TRUNCATE ON public.rab_refund_reconciliations
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

-- No writer, this one included, can turn a refund into a success without the
-- provider's own answer for exactly that refund beside it.
CREATE FUNCTION public.rab_refund_success_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.refund_ref IS NULL OR NEW.last_snapshot->>'refundRef' IS DISTINCT FROM NEW.refund_ref
    OR NEW.last_snapshot->>'state' IS DISTINCT FROM 'succeeded' THEN
   RAISE EXCEPTION 'A refund succeeds only on the provider''s own answer for it (4392).' USING ERRCODE='RB409';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rbprf_success_guard BEFORE INSERT OR UPDATE OF state,refund_ref,last_snapshot ON public.rent_buddy_payment_refunds
 FOR EACH ROW WHEN (NEW.state='succeeded')
 EXECUTE FUNCTION public.rab_refund_success_guard();

-- The provider may still be working on a refund sent this recently. The same
-- time is REFUND_LEASE_MS in refunds.ts, where a second press stops on it.
CREATE FUNCTION public.rab_refund_in_flight(p_updated timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT abs(extract(epoch FROM clock_timestamp()-p_updated))<180
$$;

-- Answers {"outcome",…} when the refund now says what the provider says, and
-- {"refused": why} when nothing was changed. `p_seen` is the refund's
-- updated_at from before the provider was read: a refund written since then is
-- read again by the caller, never overwritten with an older answer.
--
-- `p_evidence` is the reading itself, and which refund is meant is worked out
-- here from it: provider, account, intentRef, currency, livemode, capturedMinor,
-- refundedMinor, refunds [{ref,state,amountMinor,currency,requestKey,createdAt}], complete,
-- requestIds, checkedAt, and namedRef, the only part an operator can supply.
-- `p_snapshot` is the provider's refund in the form the server stores.
CREATE FUNCTION public.rab_reconcile_refund(p_operator uuid,p_refund uuid,p_reason text,p_seen timestamptz,p_evidence jsonb,p_snapshot jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE
 r public.rent_buddy_payment_refunds; p public.rent_buddy_booking_payments; done public.rab_refund_reconciliations;
 refunds_ jsonb:=p_evidence->'refunds'; named text:=p_evidence->>'namedRef'; ours jsonb; ref text; said text; result text; next_state text;
 amount bigint; captured bigint; refunded bigint; succeeded bigint; unfinished bigint; dead bigint; others bigint; same integer; asked timestamptz;
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_refund IS NULL OR p_seen IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 -- The payment first: the order in which a posting and a payout read them.
 SELECT q.* INTO p FROM public.rent_buddy_booking_payments q JOIN public.rent_buddy_payment_refunds x ON x.booking_payment_id=q.id
  WHERE x.id=p_refund FOR SHARE OF q;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 SELECT * INTO STRICT r FROM public.rent_buddy_payment_refunds WHERE id=p_refund FOR UPDATE;
 IF r.updated_at IS DISTINCT FROM p_seen THEN RETURN '{"refused":"refund_changed"}'; END IF;

 -- What was read must be this payment: its provider, account, intent, currency and mode.
 IF NOT coalesce(jsonb_typeof(p_evidence)='object'
   AND p_evidence->>'provider'=r.provider AND r.provider=p.provider
   AND p_evidence->>'account'=p.recipient_ref AND p_evidence->>'intentRef'=p.intent_ref
   AND p_evidence->>'currency'=r.currency AND r.currency=p.currency
   AND p_evidence->'livemode'=coalesce(p.last_snapshot->'livemode','false'::jsonb)
   AND p_evidence->>'capturedMinor' ~ '^[0-9]{1,15}$' AND p_evidence->>'refundedMinor' ~ '^[0-9]{1,15}$'
   AND p_evidence->>'checkedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
   AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0
   AND jsonb_typeof(refunds_)='array' AND p_evidence ? 'namedRef',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(refunds_) e WHERE NOT coalesce(length(e->>'ref') BETWEEN 1 AND 255
     AND e->>'state' IN ('succeeded','pending','failed','canceled') AND e->>'amountMinor' ~ '^[1-9][0-9]{0,14}$'
     AND e->>'currency'=r.currency AND e ? 'requestKey'
     AND e->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$',false))
   OR (SELECT count(*)<>count(DISTINCT e->>'ref') FROM jsonb_array_elements(refunds_) e) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 captured:=(p_evidence->>'capturedMinor')::bigint; refunded:=(p_evidence->>'refundedMinor')::bigint;
 IF captured>p.amount_minor OR refunded>captured THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 -- A reading proves something only while it is fresh, whole and in agreement with itself.
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF p_evidence->'complete' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"refused":"not_conclusive","why":"list_incomplete"}'; END IF;
 SELECT coalesce(sum(n) FILTER(WHERE st='succeeded'),0),coalesce(sum(n) FILTER(WHERE st='pending'),0),coalesce(sum(n) FILTER(WHERE st IN ('failed','canceled')),0)
  INTO succeeded,unfinished,dead FROM (SELECT (e->>'amountMinor')::bigint AS n,e->>'state' AS st FROM jsonb_array_elements(refunds_) e) t;
 -- The provider does not document when an unfinished or a failed refund leaves the charge's own total, so either is accepted.
 IF refunded NOT BETWEEN succeeded AND succeeded+unfinished+dead THEN RETURN '{"refused":"not_conclusive","why":"totals_disagree"}'; END IF;

 -- A refund made before this one was asked for cannot have been made in place of it. The five minutes are for clocks.
 asked:=r.created_at-interval '5 minutes';
 -- Ours is the one that carries this request's key. One made by hand at the provider carries none, and counts only when
 -- it is already on record here or the operator named it.
 SELECT count(*) INTO same FROM jsonb_array_elements(refunds_) e WHERE e->>'requestKey'=r.idempotency_key;
 IF same>1 THEN RETURN '{"refused":"not_conclusive","why":"two_refunds_for_one_request"}'; END IF;
 SELECT e INTO ours FROM jsonb_array_elements(refunds_) e
  WHERE CASE WHEN same=1 THEN e->>'requestKey'=r.idempotency_key ELSE e->>'ref'=coalesce(r.refund_ref,named) END;
 ref:=ours->>'ref';
 IF named IS DISTINCT FROM ref AND named IS NOT NULL THEN RETURN '{"refused":"reference_does_not_match"}'; END IF;
 SELECT coalesce(sum((e->>'amountMinor')::bigint),0) INTO others FROM jsonb_array_elements(refunds_) e
  WHERE e->>'state' IN ('succeeded','pending') AND e->>'ref' IS DISTINCT FROM ref;

 IF ours IS NOT NULL THEN
  said:=ours->>'state'; amount:=(ours->>'amountMinor')::bigint;
  IF r.refund_ref IS NOT NULL AND r.refund_ref<>ref THEN RETURN '{"refused":"other_refund_recorded"}'; END IF;
  IF ours->>'requestKey'<>r.idempotency_key OR EXISTS(SELECT FROM public.rent_buddy_payment_refunds x WHERE x.provider=r.provider AND x.refund_ref=ref AND x.id<>r.id)
    THEN RETURN '{"refused":"belongs_to_another_refund"}'; END IF;
  -- Named by the operator. It settles this request only when it gave the money back, and once nothing of ours can still
  -- arrive beside it. The 24 hours below do not apply: recording it is what stops this request from being sent again.
  IF same=0 AND r.refund_ref IS NULL THEN
   IF said NOT IN ('succeeded','pending') OR (ours->>'createdAt')::timestamptz<asked THEN RETURN '{"refused":"reference_does_not_match"}'; END IF;
   IF r.state='pending' AND public.rab_refund_in_flight(r.updated_at) THEN RETURN '{"refused":"not_conclusive","why":"in_flight"}'; END IF;
  END IF;
  IF NOT coalesce(p_snapshot->>'refundRef'=ref AND p_snapshot->>'state'=said AND p_snapshot->>'intentRef'=p.intent_ref
    AND p_snapshot->>'recipientRef'=p.recipient_ref AND p_snapshot#>>'{amount,amountMinor}'=ours->>'amountMinor'
    AND p_snapshot#>>'{amount,currency}'=r.currency AND p_snapshot->'livemode'=p_evidence->'livemode',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
  -- A full refund has no amount of its own until it is answered: it is everything the other refunds left.
  IF r.amount_minor IS NOT NULL THEN
   IF r.amount_minor<>amount THEN RETURN '{"refused":"amount_differs"}'; END IF;
  -- One with this request's own key is ours at any amount the charge has: a refund that failed since it was asked left more.
  ELSIF (CASE WHEN same=0 AND r.refund_ref IS NULL THEN amount+others<>captured ELSE amount+others>captured END) THEN RETURN '{"refused":"amount_differs"}'; END IF;
  result:=CASE said WHEN 'succeeded' THEN 'made' WHEN 'pending' THEN 'pending' ELSE 'failed' END;
  next_state:=said;
 ELSE
  IF r.refund_ref IS NOT NULL THEN RETURN '{"refused":"not_conclusive","why":"recorded_refund_not_found"}'; END IF;
  IF r.state IN ('failed','canceled','refused') THEN
   SELECT * INTO done FROM public.rab_refund_reconciliations WHERE refund_id=r.id AND outcome='not_made';
   IF FOUND THEN RETURN jsonb_build_object('outcome','not_made','state',r.state,'reconciliationId',done.id,'replayed',true); END IF;
   RETURN jsonb_build_object('refused','already_closed','state',r.state);
  END IF;
  -- No worker sends it once 23 hours have passed since it was first sent (StripeConnectProvider.ts). The hour after that
  -- is for a request already on its way and for clocks that differ.
  IF clock_timestamp()-coalesce(r.first_sent_at,r.created_at)<interval '24 hours' THEN RETURN '{"refused":"not_conclusive","why":"window_open"}'; END IF;
  IF public.rab_refund_in_flight(r.updated_at) THEN RETURN '{"refused":"not_conclusive","why":"in_flight"}'; END IF;
  -- Money that went back and belongs to no refund on record may have been given in place of this one. Not when it could
  -- not even be named for it, above: then this request is over, and what is still owed waits for Finance as after any failure.
  IF EXISTS(SELECT FROM jsonb_array_elements(refunds_) e WHERE e->>'state' IN ('succeeded','pending')
     AND NOT (e->>'requestKey' IS NULL AND ((e->>'createdAt')::timestamptz<asked OR coalesce((e->>'amountMinor')::bigint<>r.amount_minor,succeeded+unfinished<>captured))) AND NOT EXISTS(
     SELECT FROM public.rent_buddy_payment_refunds x WHERE x.booking_payment_id=r.booking_payment_id AND x.id<>r.id
      AND (x.refund_ref=e->>'ref' OR x.idempotency_key=e->>'requestKey'))) THEN RETURN '{"refused":"not_conclusive","why":"unexplained_refund"}'; END IF;
  result:='not_made'; next_state:='failed';
 END IF;

 -- A final answer of the provider is not taken back by an earlier one.
 IF r.state='succeeded' AND next_state='pending' OR r.state IN ('failed','canceled') AND r.refund_ref IS NOT NULL AND next_state IN ('pending','succeeded')
  THEN RETURN jsonb_build_object('refused','already_closed','state',r.state); END IF;
 SELECT * INTO done FROM public.rab_refund_reconciliations WHERE refund_id=r.id AND outcome=result;
 IF r.state=next_state AND r.refund_ref IS NOT DISTINCT FROM ref THEN
  -- Already so, by the provider's event or by an earlier run. Nothing is decided, so nothing is added to the history.
  RETURN jsonb_build_object('outcome',result,'state',r.state,'reconciliationId',done.id,'replayed',true);
 END IF;
 IF done.id IS NOT NULL THEN RETURN jsonb_build_object('refused','already_decided','reconciliationId',done.id); END IF;

 INSERT INTO public.rab_refund_reconciliations(refund_id,outcome,refund_ref,operator_id,reason,evidence,previous)
 VALUES(r.id,result,ref,p_operator,trim(p_reason),p_evidence,
   jsonb_build_object('state',r.state,'refundRef',r.refund_ref,'amountMinor',r.amount_minor,'updatedAt',r.updated_at)) RETURNING * INTO done;
 UPDATE public.rent_buddy_payment_refunds SET state=next_state,refund_ref=coalesce(ref,refund_ref),amount_minor=coalesce(amount,amount_minor),
   last_snapshot=CASE WHEN ref IS NULL THEN last_snapshot ELSE p_snapshot END,
   updated_at=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond') WHERE id=r.id;
 RETURN jsonb_build_object('outcome',result,'state',next_state,'reconciliationId',done.id,'replayed',false);
END $$;

-- 4219's, with one more case: a failed attempt whose intent the provider has not ended (openAttempts.ts, mayStillBeTaken).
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

-- 4204's, with one more case: an attempt whose end is still owed, whatever its state. The API server ends it and asks again.
CREATE OR REPLACE FUNCTION public.rab_check_replacement_finance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_supersedes IS NOT NULL AND EXISTS (
    SELECT FROM public.rent_buddy_bookings b WHERE b.rab_request_id=NEW.rab_request_id AND
      (b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(
        SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id
        AND (p.provider_cancel_owed OR p.state NOT IN ('failed','canceled','refunded','reversed')))))
    THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.rab_finance_operator(uuid),public.rab_finance_record_append_only(),public.rab_refund_success_guard(),
 public.rab_refund_in_flight(timestamptz),public.rab_reconcile_refund(uuid,uuid,text,timestamptz,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_finance_operator(uuid),public.rab_reconcile_refund(uuid,uuid,text,timestamptz,jsonb,jsonb) TO service_role;

DO $post$
DECLARE api text; t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['public.rab_finance_operators','public.rab_refund_reconciliations'] LOOP
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=t::regclass) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4392): % has no row security.',t; END IF;
  FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF has_table_privilege(api,t,'INSERT') OR has_table_privilege(api,t,'UPDATE') OR has_table_privilege(api,t,'DELETE') OR has_table_privilege(api,t,'TRUNCATE')
     THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4392): % can write %.',api,t; END IF;
  END LOOP;
 END LOOP;
 FOREACH api IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF has_function_privilege(api,'public.rab_finance_operator(uuid)','EXECUTE') OR has_function_privilege(api,'public.rab_reconcile_refund(uuid,uuid,text,timestamptz,jsonb,jsonb)','EXECUTE')
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4392): % can call a Finance function.',api; END IF;
 END LOOP;
END $post$;
COMMIT;
