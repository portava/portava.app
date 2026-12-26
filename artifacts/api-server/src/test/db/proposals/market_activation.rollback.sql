-- Takes market_activation.sql out again. It refuses while one of the switches is on: without the lock nothing would hold it.
-- Proofs and commands go with it, so save them first if there are any.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.feature_flags WHERE enabled AND flag IN ('ban_return_enabled','safety_review_enabled','retention_execution_enabled','privacy_requests_enabled','child_safety_desk_enabled','five_market_payments_enabled')) THEN
    RAISE EXCEPTION 'market_activation: turn the switches off first'; END IF;
END $guard$;
DROP TRIGGER IF EXISTS market_flag_guard ON public.feature_flags;
DROP FUNCTION IF EXISTS public.market_flag_guard(), public.market_feature_ready(text), public.market_feature_commanded(text), public.market_feature_missing(text);
DROP TABLE IF EXISTS public.market_activation_commands, public.market_evidence, public.market_requirements;
DROP FUNCTION IF EXISTS public.market_proof_only_grows();
DELETE FROM public.feature_flags WHERE flag IN ('safety_review_enabled','retention_execution_enabled','privacy_requests_enabled','child_safety_desk_enabled','five_market_payments_enabled');
COMMIT;
