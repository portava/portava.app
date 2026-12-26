-- PROPOSAL, not a migration. Unnumbered: whoever joins this gives it a number after 4423. Nothing applies this file except
-- its test, marketActivation.db.test.ts.
--
-- The lock for the five countries (planning brief of 26 December 2026). A feature that touches somebody's rights, money or
-- data can only be switched on when, for each of the five countries, everything that has to be confirmed is confirmed, AND
-- the owner has given a separate command for that feature.
--
--   market_requirements          what has to be confirmed, the same list as src/lib/markets/requirements.ts
--   market_evidence              the proof: which document, from whom, valid from when until when. It only grows
--   market_activation_commands   the owner's own command to switch one feature on
--
-- NOBODY BUT THE OWNER OF THE DATABASE CAN WRITE A PROOF OR A COMMAND. The server can read both. So neither a page of the
-- team nor a program can approve anything. This file contains no proof and no command, and while there is none the trigger
-- on feature_flags refuses to turn the six switches on, whoever asks. Turning one off is always possible.
--
-- A proof that runs out stops counting on that day. The server asks market_feature_ready() each time it starts something new.
-- Rollback: market_activation.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.market_requirements (
  requirement_id text NOT NULL CHECK (requirement_id ~ '^[a-z0-9_]{3,60}$'),
  feature text NOT NULL CHECK (feature IN ('returning_review','safety_review','retention','account_deletion','privacy_requests','child_safety','payments')),
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  confirmed_by text NOT NULL CHECK (confirmed_by IN ('legal','provider','registration','operations')),
  PRIMARY KEY (requirement_id, feature, market)
);
CREATE TABLE IF NOT EXISTS public.market_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requirement_id text NOT NULL,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  decision text NOT NULL CHECK (decision IN ('confirmed','withdrawn')),
  -- The document itself stays with the owner. Its fingerprint shows later which one was meant.
  document_title text NOT NULL CHECK (length(btrim(document_title)) BETWEEN 5 AND 300),
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  issued_by text NOT NULL CHECK (length(btrim(issued_by)) BETWEEN 3 AND 300),
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  -- Laws and contracts change. Nothing is confirmed for more than two years.
  CONSTRAINT market_evidence_span CHECK (valid_until > valid_from AND valid_until <= valid_from + 731)
);
CREATE INDEX IF NOT EXISTS market_evidence_latest ON public.market_evidence (requirement_id, market, id DESC);
CREATE TABLE IF NOT EXISTS public.market_activation_commands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feature text NOT NULL CHECK (feature IN ('returning_review','safety_review','retention','account_deletion','privacy_requests','child_safety','payments')),
  command text NOT NULL CHECK (command IN ('activate','stop')),
  -- The owner's words, as they were given.
  words text NOT NULL CHECK (length(btrim(words)) >= 10),
  given_at timestamptz NOT NULL DEFAULT now()
);

-- Both only grow. Something wrong is answered with a later line, so what was believed on a day can be seen afterwards.
CREATE OR REPLACE FUNCTION public.market_proof_only_grows() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN RAISE EXCEPTION 'market_proof_only_grows' USING HINT='Write a later line that withdraws it.'; END;$fn$;
CREATE OR REPLACE TRIGGER market_evidence_only_grows BEFORE UPDATE OR DELETE ON public.market_evidence FOR EACH ROW EXECUTE FUNCTION public.market_proof_only_grows();
CREATE OR REPLACE TRIGGER market_evidence_not_emptied BEFORE TRUNCATE ON public.market_evidence FOR EACH STATEMENT EXECUTE FUNCTION public.market_proof_only_grows();
CREATE OR REPLACE TRIGGER market_commands_only_grow BEFORE UPDATE OR DELETE ON public.market_activation_commands FOR EACH ROW EXECUTE FUNCTION public.market_proof_only_grows();
CREATE OR REPLACE TRIGGER market_commands_not_emptied BEFORE TRUNCATE ON public.market_activation_commands FOR EACH STATEMENT EXECUTE FUNCTION public.market_proof_only_grows();

-- What is missing for a feature, country by country. For each requirement the latest line counts.
CREATE OR REPLACE FUNCTION public.market_feature_missing(p_feature text)
RETURNS TABLE(requirement_id text, market text, confirmed_by text, why text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT r.requirement_id, r.market, r.confirmed_by,
    CASE WHEN e.id IS NULL THEN 'none' WHEN e.decision='withdrawn' THEN 'withdrawn' WHEN e.valid_from>today.day THEN 'not_yet' ELSE 'expired' END
  FROM (SELECT (pg_catalog.now() AT TIME ZONE 'UTC')::date AS day) today
  CROSS JOIN public.market_requirements r
  LEFT JOIN LATERAL (SELECT * FROM public.market_evidence e WHERE e.requirement_id=r.requirement_id AND e.market=r.market ORDER BY e.id DESC LIMIT 1) e ON true
  WHERE r.feature=p_feature AND NOT coalesce(e.decision='confirmed' AND today.day BETWEEN e.valid_from AND e.valid_until, false)
  ORDER BY 1,2;
$fn$;
CREATE OR REPLACE FUNCTION public.market_feature_commanded(p_feature text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce((SELECT c.command='activate' FROM public.market_activation_commands c WHERE c.feature=p_feature ORDER BY c.id DESC LIMIT 1), false);
$fn$;
-- Yes only when the list knows the feature for all five countries, nothing is missing, and the command is there.
CREATE OR REPLACE FUNCTION public.market_feature_ready(p_feature text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT (SELECT count(DISTINCT r.market)=5 FROM public.market_requirements r WHERE r.feature=p_feature)
    AND NOT EXISTS (SELECT 1 FROM public.market_feature_missing(p_feature))
    AND public.market_feature_commanded(p_feature);
$fn$;

CREATE OR REPLACE FUNCTION public.market_flag_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE feature text := CASE NEW.flag WHEN 'ban_return_enabled' THEN 'returning_review' WHEN 'safety_review_enabled' THEN 'safety_review'
  WHEN 'retention_execution_enabled' THEN 'retention' WHEN 'privacy_requests_enabled' THEN 'privacy_requests'
  WHEN 'child_safety_desk_enabled' THEN 'child_safety' WHEN 'five_market_payments_enabled' THEN 'payments' END;
BEGIN
  IF feature IS NOT NULL AND NEW.enabled AND public.market_feature_ready(feature) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'market_feature_not_ready: %', feature USING ERRCODE='check_violation',
      HINT='SELECT * FROM market_feature_missing(...) says what has to be confirmed. The owner''s command is needed as well.';
  END IF;
  RETURN NEW;
END;$fn$;
CREATE OR REPLACE TRIGGER market_flag_guard BEFORE INSERT OR UPDATE ON public.feature_flags FOR EACH ROW EXECUTE FUNCTION public.market_flag_guard();

ALTER TABLE public.market_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_activation_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_requirements, public.market_evidence, public.market_activation_commands FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.market_requirements, public.market_evidence, public.market_activation_commands TO service_role;
REVOKE ALL ON FUNCTION public.market_proof_only_grows(), public.market_flag_guard(), public.market_feature_missing(text), public.market_feature_commanded(text), public.market_feature_ready(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.market_feature_missing(text), public.market_feature_commanded(text), public.market_feature_ready(text) TO service_role;

COMMENT ON TABLE public.market_evidence IS 'Proof that something was confirmed from outside, for one country. Written by the owner of the database only. Only grows.';
COMMENT ON TABLE public.market_activation_commands IS 'The owner''s separate command to switch a feature on. Written by the owner of the database only. Only grows.';

-- BEGIN LIST (written by src/scripts/fiveMarketsList.ts from src/lib/markets/requirements.ts)
INSERT INTO public.market_requirements(requirement_id, feature, market, confirmed_by) VALUES
  ('backups_expire','account_deletion','JP','operations'),
  ('backups_expire','account_deletion','PH','operations'),
  ('backups_expire','account_deletion','TH','operations'),
  ('backups_expire','account_deletion','US','operations'),
  ('backups_expire','account_deletion','VN','operations'),
  ('backups_expire','retention','JP','operations'),
  ('backups_expire','retention','PH','operations'),
  ('backups_expire','retention','TH','operations'),
  ('backups_expire','retention','US','operations'),
  ('backups_expire','retention','VN','operations'),
  ('deletion_scope','account_deletion','JP','legal'),
  ('deletion_scope','account_deletion','PH','legal'),
  ('deletion_scope','account_deletion','TH','legal'),
  ('deletion_scope','account_deletion','US','legal'),
  ('deletion_scope','account_deletion','VN','legal'),
  ('incident_desk_trained','account_deletion','JP','operations'),
  ('incident_desk_trained','account_deletion','PH','operations'),
  ('incident_desk_trained','account_deletion','TH','operations'),
  ('incident_desk_trained','account_deletion','US','operations'),
  ('incident_desk_trained','account_deletion','VN','operations'),
  ('incident_desk_trained','child_safety','JP','operations'),
  ('incident_desk_trained','child_safety','PH','operations'),
  ('incident_desk_trained','child_safety','TH','operations'),
  ('incident_desk_trained','child_safety','US','operations'),
  ('incident_desk_trained','child_safety','VN','operations'),
  ('incident_scope','account_deletion','JP','legal'),
  ('incident_scope','account_deletion','PH','legal'),
  ('incident_scope','account_deletion','TH','legal'),
  ('incident_scope','account_deletion','US','legal'),
  ('incident_scope','account_deletion','VN','legal'),
  ('incident_scope','child_safety','JP','legal'),
  ('incident_scope','child_safety','PH','legal'),
  ('incident_scope','child_safety','TH','legal'),
  ('incident_scope','child_safety','US','legal'),
  ('incident_scope','child_safety','VN','legal'),
  ('jp_incident_contact','child_safety','JP','registration'),
  ('jp_payout_registration','payments','JP','provider'),
  ('jp_purpose_at_signup','returning_review','JP','legal'),
  ('jp_sensitive_data','returning_review','JP','legal'),
  ('jp_sensitive_data','safety_review','JP','legal'),
  ('matching_impact_assessment','returning_review','JP','legal'),
  ('matching_impact_assessment','returning_review','PH','legal'),
  ('matching_impact_assessment','returning_review','TH','legal'),
  ('matching_impact_assessment','returning_review','US','legal'),
  ('matching_impact_assessment','returning_review','VN','legal'),
  ('matching_legal_basis','returning_review','JP','legal'),
  ('matching_legal_basis','returning_review','PH','legal'),
  ('matching_legal_basis','returning_review','TH','legal'),
  ('matching_legal_basis','returning_review','US','legal'),
  ('matching_legal_basis','returning_review','VN','legal'),
  ('matching_periods','returning_review','JP','legal'),
  ('matching_periods','returning_review','PH','legal'),
  ('matching_periods','returning_review','TH','legal'),
  ('matching_periods','returning_review','US','legal'),
  ('matching_periods','returning_review','VN','legal'),
  ('older_bans','returning_review','JP','legal'),
  ('older_bans','returning_review','PH','legal'),
  ('older_bans','returning_review','TH','legal'),
  ('older_bans','returning_review','US','legal'),
  ('older_bans','returning_review','VN','legal'),
  ('ph_automated_consent','returning_review','PH','legal'),
  ('ph_automated_consent','safety_review','PH','legal'),
  ('ph_incident_contacts','child_safety','PH','registration'),
  ('ph_log_rules','retention','PH','legal'),
  ('ph_merchant_checks','payments','PH','legal'),
  ('ph_npc_registration','privacy_requests','PH','registration'),
  ('ph_npc_registration','returning_review','PH','registration'),
  ('ph_pia_2026','payments','PH','legal'),
  ('ph_pia_2026','returning_review','PH','legal'),
  ('ph_sensitive_data','returning_review','PH','legal'),
  ('ph_sensitive_data','safety_review','PH','legal'),
  ('privacy_notice','account_deletion','JP','legal'),
  ('privacy_notice','account_deletion','PH','legal'),
  ('privacy_notice','account_deletion','TH','legal'),
  ('privacy_notice','account_deletion','US','legal'),
  ('privacy_notice','account_deletion','VN','legal'),
  ('privacy_notice','privacy_requests','JP','legal'),
  ('privacy_notice','privacy_requests','PH','legal'),
  ('privacy_notice','privacy_requests','TH','legal'),
  ('privacy_notice','privacy_requests','US','legal'),
  ('privacy_notice','privacy_requests','VN','legal'),
  ('privacy_notice','returning_review','JP','legal'),
  ('privacy_notice','returning_review','PH','legal'),
  ('privacy_notice','returning_review','TH','legal'),
  ('privacy_notice','returning_review','US','legal'),
  ('privacy_notice','returning_review','VN','legal'),
  ('privacy_notice','safety_review','JP','legal'),
  ('privacy_notice','safety_review','PH','legal'),
  ('privacy_notice','safety_review','TH','legal'),
  ('privacy_notice','safety_review','US','legal'),
  ('privacy_notice','safety_review','VN','legal'),
  ('provider_agreement','payments','JP','provider'),
  ('provider_agreement','payments','PH','provider'),
  ('provider_agreement','payments','TH','provider'),
  ('provider_agreement','payments','US','provider'),
  ('provider_agreement','payments','VN','provider'),
  ('request_deadlines','account_deletion','JP','legal'),
  ('request_deadlines','account_deletion','PH','legal'),
  ('request_deadlines','account_deletion','TH','legal'),
  ('request_deadlines','account_deletion','US','legal'),
  ('request_deadlines','account_deletion','VN','legal'),
  ('request_deadlines','privacy_requests','JP','legal'),
  ('request_deadlines','privacy_requests','PH','legal'),
  ('request_deadlines','privacy_requests','TH','legal'),
  ('request_deadlines','privacy_requests','US','legal'),
  ('request_deadlines','privacy_requests','VN','legal'),
  ('request_desk_staffed','privacy_requests','JP','operations'),
  ('request_desk_staffed','privacy_requests','PH','operations'),
  ('request_desk_staffed','privacy_requests','TH','operations'),
  ('request_desk_staffed','privacy_requests','US','operations'),
  ('request_desk_staffed','privacy_requests','VN','operations'),
  ('restriction_notice','safety_review','JP','legal'),
  ('restriction_notice','safety_review','PH','legal'),
  ('restriction_notice','safety_review','TH','legal'),
  ('restriction_notice','safety_review','US','legal'),
  ('restriction_notice','safety_review','VN','legal'),
  ('retention_schedule','retention','JP','legal'),
  ('retention_schedule','retention','PH','legal'),
  ('retention_schedule','retention','TH','legal'),
  ('retention_schedule','retention','US','legal'),
  ('retention_schedule','retention','VN','legal'),
  ('review_desk_staffed','safety_review','JP','operations'),
  ('review_desk_staffed','safety_review','PH','operations'),
  ('review_desk_staffed','safety_review','TH','operations'),
  ('review_desk_staffed','safety_review','US','operations'),
  ('review_desk_staffed','safety_review','VN','operations'),
  ('reviewers_trained','returning_review','JP','operations'),
  ('reviewers_trained','returning_review','PH','operations'),
  ('reviewers_trained','returning_review','TH','operations'),
  ('reviewers_trained','returning_review','US','operations'),
  ('reviewers_trained','returning_review','VN','operations'),
  ('reviewers_trained','safety_review','JP','operations'),
  ('reviewers_trained','safety_review','PH','operations'),
  ('reviewers_trained','safety_review','TH','operations'),
  ('reviewers_trained','safety_review','US','operations'),
  ('reviewers_trained','safety_review','VN','operations'),
  ('seller_and_licence','payments','JP','legal'),
  ('seller_and_licence','payments','PH','legal'),
  ('seller_and_licence','payments','TH','legal'),
  ('seller_and_licence','payments','US','legal'),
  ('seller_and_licence','payments','VN','legal'),
  ('service_tax','payments','JP','legal'),
  ('service_tax','payments','PH','legal'),
  ('service_tax','payments','TH','legal'),
  ('service_tax','payments','US','legal'),
  ('service_tax','payments','VN','legal'),
  ('th_guides_nationals_only','payments','TH','legal'),
  ('th_incident_contact','child_safety','TH','registration'),
  ('th_individual_payouts','payments','TH','provider'),
  ('th_legitimate_interest','returning_review','TH','legal'),
  ('th_log_rules','retention','TH','legal'),
  ('th_platform_rules','safety_review','TH','legal'),
  ('th_section_26','returning_review','TH','legal'),
  ('th_section_26','safety_review','TH','legal'),
  ('us_1099k_filer','payments','US','legal'),
  ('us_1099k_filer','retention','US','legal'),
  ('us_ab1946','child_safety','US','legal'),
  ('us_automated_decisions_2027','returning_review','US','legal'),
  ('us_automated_decisions_2027','safety_review','US','legal'),
  ('us_ccpa_scope','privacy_requests','US','legal'),
  ('us_ccpa_scope','returning_review','US','legal'),
  ('us_cybertipline','account_deletion','US','registration'),
  ('us_cybertipline','child_safety','US','registration'),
  ('us_other_states','payments','US','legal'),
  ('us_other_states','privacy_requests','US','legal'),
  ('us_other_states','returning_review','US','legal'),
  ('vn_algorithm_notice','returning_review','VN','legal'),
  ('vn_consent_or_article_19','returning_review','VN','legal'),
  ('vn_guide_card','payments','VN','legal'),
  ('vn_incident_contact','child_safety','VN','registration'),
  ('vn_individual_payouts','payments','VN','provider'),
  ('vn_log_rules','retention','VN','legal'),
  ('vn_processing_dossier','privacy_requests','VN','registration'),
  ('vn_processing_dossier','returning_review','VN','registration'),
  ('vn_reported_messages','safety_review','VN','legal'),
  ('vn_transfer_dossier','privacy_requests','VN','registration'),
  ('vn_transfer_dossier','returning_review','VN','registration')
ON CONFLICT DO NOTHING;
-- END LIST

-- The switches, all off. ban_return_enabled is there since 4422.
INSERT INTO public.feature_flags(flag, enabled, description) VALUES
  ('safety_review_enabled', false, 'Time-limited restrictions with reasons, and appeals also when signed out. Off until all five countries are confirmed and the owner commands it.'),
  ('retention_execution_enabled', false, 'Carry out what the retention plan says. Off: it only counts. Off until all five countries are confirmed and the owner commands it.'),
  ('privacy_requests_enabled', false, 'Requests about personal data with the deadlines of the country. Off until all five countries are confirmed and the owner commands it.'),
  ('child_safety_desk_enabled', false, 'Child safety incidents with the duties of the country. Off until all five countries are confirmed and the owner commands it.'),
  ('five_market_payments_enabled', false, 'Payments in the five countries, beside every other lock on payments. Off until all five countries are confirmed and the owner commands it.')
ON CONFLICT (flag) DO NOTHING;

DO $check$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['returning_review','safety_review','retention','account_deletion','privacy_requests','child_safety','payments'] LOOP
    IF (SELECT count(DISTINCT r.market) FROM public.market_requirements r WHERE r.feature=f)<>5 THEN RAISE EXCEPTION 'POSTCONDITION FAILED (market_activation): % does not name all five countries', f; END IF;
    IF public.market_feature_ready(f) IS DISTINCT FROM false AND NOT EXISTS (SELECT 1 FROM public.market_activation_commands) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (market_activation): % counts as ready', f; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.feature_flags g WHERE g.enabled AND g.flag IN ('ban_return_enabled','safety_review_enabled','retention_execution_enabled','privacy_requests_enabled','child_safety_desk_enabled','five_market_payments_enabled')
      AND NOT EXISTS (SELECT 1 FROM public.market_activation_commands)) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (market_activation): a switch is on without a command'; END IF;
END $check$;
COMMIT;
