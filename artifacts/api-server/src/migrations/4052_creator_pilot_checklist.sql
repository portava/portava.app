-- Owner decision 18. Return only facts about the requested creator to the server.
-- The API supplies its authenticated caller. No client role can call this function.
BEGIN;
ALTER TYPE public.appeal_target_type ADD VALUE IF NOT EXISTS 'creator_payout_eligibility';
DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.appeals'::regclass
    AND conname='creator_payout_appeal_is_own') THEN
    ALTER TABLE public.appeals ADD CONSTRAINT creator_payout_appeal_is_own
      CHECK (target_type::text <> 'creator_payout_eligibility' OR target_id=appellant_id);
  END IF;
END $constraints$;

CREATE OR REPLACE FUNCTION public.creator_pilot_checklist_facts(p_creator uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT jsonb_build_object(
    'accountMature', u.created_at <= statement_timestamp() - interval '720 hours',
    'goodStanding', CASE WHEN p.account_status IS NULL THEN NULL ELSE
      p.account_status='active'
      AND NOT EXISTS (SELECT FROM public.user_account_states s WHERE s.user_id=u.id
        AND s.state IN ('suspended','banned') AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
      AND NOT EXISTS (SELECT FROM public.trust_restrictions t WHERE t.user_id=u.id AND t.lifted_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())) END,
    -- A pending recheck never erases a decided age. Test and legacy attempts
    -- do not determine the age of a creator applying for a real payment program.
    'verifiedMinor', (SELECT v.is_over_18=false FROM public.identity_verifications v
      WHERE v.user_id=u.id AND v.provider_mode='live' AND v.is_over_18 IS NOT NULL
        AND (v.status='verified' OR (v.status='failed' AND v.failure_reason='underage' AND v.is_over_18 IS FALSE))
      ORDER BY v.created_at DESC, v.id DESC LIMIT 1),
    'approvedTrail', EXISTS (SELECT FROM public.trails t WHERE t.created_by=u.id AND t.review_state='approved'),
    'acceptedContributions', (SELECT count(*) FROM (
      -- A suggestion's recorded acceptance is the proof of authorship; 4045's
      -- resulting membership credits its accepting owner. Retention can leave a lower bound.
      SELECT 1 FROM (SELECT DISTINCT trail_id, source_type, source_id FROM public.trail_content_suggestions
        WHERE suggested_by=u.id AND owner_id<>u.id AND state='accepted' LIMIT 3) suggestions
      UNION ALL
      SELECT 1 FROM (SELECT id FROM public.hidden_gems
        WHERE submitted_by=u.id AND status='active' AND verification_level='admin' LIMIT 3) gems
      LIMIT 3
    ) accepted),
    'reviewHold', EXISTS (SELECT FROM public.creator_attributions a WHERE a.beneficiary_user_id=u.id
      AND a.fraud_hold AND NOT EXISTS (SELECT FROM public.creator_attributions later WHERE later.supersedes_id=a.id))
  ) FROM auth.users u LEFT JOIN public.profiles p ON p.id=u.id WHERE u.id=p_creator
$fn$;
REVOKE ALL ON FUNCTION public.creator_pilot_checklist_facts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creator_pilot_checklist_facts(uuid) TO service_role;
COMMIT;
