-- TEST STAND-IN for Finance (Chat 02). Not a proposal and not a calculator: a test writes down what Finance answered.
-- bookingSupplementaryCaptureProposal.sql reads the two functions and the confirmed transfers, and asks for four rules of Finance. Chat 02 provides the real ones over its own records.
CREATE TABLE public.test_finance_obligations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), booking_id uuid NOT NULL, change_id uuid NOT NULL, service_minor bigint NOT NULL, refund_minor bigint NOT NULL DEFAULT 0,
 currency text NOT NULL DEFAULT 'USD', as_of timestamptz NOT NULL DEFAULT clock_timestamp(),
 -- The captured payments that the answer takes into account.
 counted uuid[]);
CREATE TABLE public.test_finance_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL UNIQUE, outcome text NOT NULL CHECK (outcome IN ('returned','replacement')), replaces_id uuid);
-- Transfers outside the provider that Finance has confirmed. The reference is a synthetic one.
CREATE TABLE public.test_confirmed_transfers (payment_id uuid NOT NULL, amount_minor bigint NOT NULL CHECK (amount_minor>0), reference text NOT NULL);
-- Finance's own adds what the traveller has twice. Nobody has anything twice in these tests.
CREATE FUNCTION public.rab_all_outside(p_payment uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce(sum(amount_minor),0)::bigint FROM public.test_confirmed_transfers WHERE payment_id=p_payment $$;
CREATE FUNCTION public.rab_finance_obligation(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('obligation',id,'change',change_id,'service_minor',service_minor,'refund_minor',refund_minor,'currency',currency,'counted',coalesce(to_jsonb(counted),'[]'))
 FROM public.test_finance_obligations WHERE booking_id=p_booking ORDER BY as_of DESC LIMIT 1 $$;
CREATE FUNCTION public.rab_finance_duplicate_decision(p_payment uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('decision',id,'outcome',outcome,'replaces',replaces_id) FROM public.test_finance_decisions WHERE payment_id=p_payment $$;
-- In the place of Finance's four rules about a replaced payment, so that the installation finds them where Finance has them.
-- Nothing is written off and no balance is worked out in these tests, so they say nothing.
CREATE FUNCTION public.rab_debt_is_repaid(p_payment uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT false $$;
CREATE FUNCTION public.rab_credit_waits(p public.rent_buddy_booking_payments) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT false $$;
CREATE FUNCTION public.rab_paid_by_another(p public.rent_buddy_booking_payments) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT 0::bigint $$;
CREATE FUNCTION public.rab_payment_made_for(p public.rent_buddy_booking_payments) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT NULL::text $$;
CREATE FUNCTION public.rab_payment_was_for(p public.rent_buddy_booking_payments) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT public.rab_payment_made_for(p) $$;
CREATE FUNCTION public.rab_paid_for_the_same(p public.rent_buddy_booking_payments) RETURNS SETOF public.rent_buddy_booking_payments LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT o.* FROM public.rent_buddy_booking_payments o WHERE false AND public.rab_payment_was_for(o)=public.rab_payment_was_for(p) $$;
DO $rules$
DECLARE off text:=pg_get_functiondef('public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)'::regprocedure); next_ text:=' -- One charge''s earlier write-off first:';
 position_ text:=pg_get_functiondef('public.rab_charge_position(public.rent_buddy_booking_payments)'::regprocedure); then_ text:='CASE WHEN unknown THEN greatest(net,0) ELSE least(';
 with_ text:=pg_get_functiondef('public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint)'::regprocedure); net_ text:=' SELECT c.net_minor-(';
BEGIN
 EXECUTE replace(off,next_,' IF public.rab_debt_is_repaid(p_payment) THEN RETURN jsonb_build_object(''refused'',''payment_replaced'')||before_; END IF;'||chr(10)||next_);
 EXECUTE replace(position_,then_,'CASE WHEN unknown OR public.rab_credit_waits(p) THEN greatest(net,0) ELSE least(');
 EXECUTE replace(with_,net_,' SELECT public.rab_paid_by_another(p)+c.net_minor-(');
END $rules$;
-- As Finance has it: nobody calls this directly, not even the server.
REVOKE ALL ON FUNCTION public.rab_all_outside(uuid) FROM PUBLIC,anon,authenticated,service_role;
