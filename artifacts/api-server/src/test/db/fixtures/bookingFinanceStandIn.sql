-- TEST STAND-IN for Finance (Chat 02). Not a proposal and not a calculator: a test writes down what Finance answered.
-- bookingSupplementaryCaptureProposal.sql reads the two functions. Chat 02 provides the real ones over its own records.
CREATE TABLE public.test_finance_obligations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), booking_id uuid NOT NULL, change_id uuid NOT NULL, service_minor bigint NOT NULL, refund_minor bigint NOT NULL DEFAULT 0,
 currency text NOT NULL DEFAULT 'USD', as_of timestamptz NOT NULL DEFAULT clock_timestamp(),
 -- The captured payments that the answer takes into account.
 counted uuid[]);
CREATE TABLE public.test_finance_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL UNIQUE, outcome text NOT NULL CHECK (outcome IN ('returned','replacement')), replaces_id uuid);
CREATE FUNCTION public.rab_finance_obligation(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('obligation',id,'change',change_id,'service_minor',service_minor,'refund_minor',refund_minor,'currency',currency,'counted',coalesce(to_jsonb(counted),'[]'))
 FROM public.test_finance_obligations WHERE booking_id=p_booking ORDER BY as_of DESC LIMIT 1 $$;
CREATE FUNCTION public.rab_finance_duplicate_decision(p_payment uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('decision',id,'outcome',outcome,'replaces',replaces_id) FROM public.test_finance_decisions WHERE payment_id=p_payment $$;
