-- Private checklist evidence for existing creator pilot invitations.
BEGIN;

CREATE TABLE public.creator_pilot_reviews (
  creator_id uuid NOT NULL REFERENCES public.creator_pilot_invitations(creator_id) ON DELETE CASCADE,
  invitation_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('fraud', 'compliance')),
  decision_id uuid NOT NULL UNIQUE,
  outcome text NOT NULL CHECK (outcome IN ('cleared', 'held', 'withdrawn')),
  decided_at timestamptz NOT NULL CHECK (isfinite(decided_at)),
  expires_at timestamptz CHECK (isfinite(expires_at) AND expires_at > decided_at),
  PRIMARY KEY (creator_id, kind)
);
ALTER TABLE public.creator_pilot_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.creator_pilot_reviews FROM PUBLIC, anon, authenticated, service_role;

-- The program operator records an independent decision already made. Keep only
-- the current result per review. No case notes, detector inputs or tax documents.
CREATE FUNCTION public.record_creator_pilot_review(
  p_creator uuid, p_invitation uuid, p_kind text, p_decision uuid, p_outcome text,
  p_decided_at timestamptz, p_expires_at timestamptz DEFAULT NULL, p_replaces uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $op$
BEGIN
  IF p_creator IS NULL OR p_invitation IS NULL OR p_decision IS NULL OR p_kind IS NULL
    OR p_kind NOT IN ('fraud','compliance') OR p_outcome IS NULL OR p_outcome NOT IN ('cleared','held','withdrawn')
    OR p_decided_at IS NULL OR NOT isfinite(p_decided_at) OR p_decided_at > statement_timestamp()
    OR (p_expires_at IS NOT NULL AND (NOT isfinite(p_expires_at) OR p_expires_at <= p_decided_at))
    OR p_replaces = p_decision THEN
    RAISE EXCEPTION 'Invalid creator pilot review' USING ERRCODE='22023';
  END IF;

  -- Lock the invitation before the review, as replacement and withdrawal do.
  PERFORM FROM public.creator_pilot_invitations WHERE creator_id=p_creator AND invitation_id=p_invitation
    AND issued_at <= p_decided_at AND withdrawn_at IS NULL
    AND (expires_at IS NULL OR expires_at > statement_timestamp()) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_replaces IS NULL THEN
    INSERT INTO public.creator_pilot_reviews(creator_id, invitation_id, kind, decision_id, outcome, decided_at, expires_at)
      VALUES(p_creator, p_invitation, p_kind, p_decision, p_outcome, p_decided_at, p_expires_at)
      ON CONFLICT (creator_id, kind) DO NOTHING;
  ELSE
    UPDATE public.creator_pilot_reviews SET decision_id=p_decision, outcome=p_outcome,
      decided_at=p_decided_at, expires_at=p_expires_at
      WHERE creator_id=p_creator AND invitation_id=p_invitation AND kind=p_kind
        AND decision_id=p_replaces AND decided_at <= p_decided_at;
  END IF;
  RETURN EXISTS (SELECT FROM public.creator_pilot_reviews WHERE creator_id=p_creator AND invitation_id=p_invitation
    AND kind=p_kind AND decision_id=p_decision AND decided_at=p_decided_at AND outcome=p_outcome
    AND expires_at IS NOT DISTINCT FROM p_expires_at);
END
$op$;
REVOKE ALL ON FUNCTION public.record_creator_pilot_review(uuid,uuid,text,uuid,text,timestamptz,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.erase_replaced_creator_reviews()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $erase$
BEGIN
  DELETE FROM public.creator_pilot_reviews WHERE creator_id=OLD.creator_id AND invitation_id=OLD.invitation_id;
  RETURN NULL;
END
$erase$;
REVOKE ALL ON FUNCTION public.erase_replaced_creator_reviews() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER erase_reviews_on_creator_invitation_change
  AFTER UPDATE OF invitation_id, withdrawn_at ON public.creator_pilot_invitations FOR EACH ROW
  WHEN (OLD.invitation_id IS DISTINCT FROM NEW.invitation_id OR OLD.withdrawn_at IS DISTINCT FROM NEW.withdrawn_at)
  EXECUTE FUNCTION public.erase_replaced_creator_reviews();

CREATE OR REPLACE FUNCTION public.creator_pilot_checklist_facts(p_creator uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT jsonb_build_object(
    'invitation', CASE
      WHEN i.creator_id IS NULL OR i.issued_at > statement_timestamp()
        OR i.withdrawn_at < i.issued_at THEN 'unknown'
      WHEN i.withdrawn_at IS NOT NULL THEN 'withdrawn'
      WHEN i.expires_at <= statement_timestamp() THEN 'expired'
      ELSE 'active' END,
    'pilotReviews', CASE WHEN i.issued_at <= statement_timestamp() AND i.withdrawn_at IS NULL
      AND (i.expires_at IS NULL OR i.expires_at > statement_timestamp()) THEN (
        SELECT CASE WHEN bool_or(r.outcome='held') THEN 'held'
          WHEN count(*) FILTER (WHERE r.outcome='cleared')=2 THEN 'cleared' ELSE 'unknown' END
        FROM public.creator_pilot_reviews r WHERE r.creator_id=u.id AND r.invitation_id=i.invitation_id
          AND r.decided_at <= statement_timestamp() AND (r.expires_at IS NULL OR r.expires_at > statement_timestamp())
      ) ELSE 'unknown' END,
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
      SELECT 1 FROM (
        SELECT DISTINCT current_suggestion.trail_id, current_suggestion.source_type, current_suggestion.source_id
        FROM public.trail_suggestions_for_decision current_suggestion
        JOIN public.trail_content_suggestions suggestion ON suggestion.id=current_suggestion.id
        WHERE suggestion.suggested_by=u.id AND current_suggestion.owner_id<>u.id
          AND current_suggestion.state='accepted'
        LIMIT 3
      ) suggestions
      UNION ALL
      SELECT 1 FROM (SELECT id FROM public.hidden_gems
        WHERE submitted_by=u.id AND status='active' AND verification_level='admin' LIMIT 3) gems
      LIMIT 3
    ) accepted),
    'reviewHold', EXISTS (SELECT FROM public.creator_attributions a WHERE a.beneficiary_user_id=u.id
      AND a.fraud_hold AND NOT EXISTS (SELECT FROM public.creator_attributions later WHERE later.supersedes_id=a.id))
  ) FROM auth.users u LEFT JOIN public.profiles p ON p.id=u.id
    LEFT JOIN public.creator_pilot_invitations i ON i.creator_id=u.id WHERE u.id=p_creator
$fn$;
REVOKE ALL ON FUNCTION public.creator_pilot_checklist_facts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creator_pilot_checklist_facts(uuid) TO service_role;
COMMIT;
