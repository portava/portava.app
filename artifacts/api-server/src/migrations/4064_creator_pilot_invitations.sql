-- A creator's program invitation is distinct from approving a listing for referrals.
-- Only the provisioning operator records a real decision. New installations start empty.
BEGIN;
CREATE TABLE public.creator_pilot_invitations (
  creator_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitation_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (isfinite(issued_at)),
  expires_at timestamptz CHECK (isfinite(expires_at) AND expires_at > issued_at),
  withdrawn_at timestamptz CHECK (isfinite(withdrawn_at)),
  FOREIGN KEY (creator_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.creator_pilot_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.creator_pilot_invitations FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.creator_pilot_invitations IS
  'Current creator pilot invitation only. For reissue or withdrawal, match the creator_id and the invitation_id being superseded. A change to a prior invitation must not affect its replacement.';

-- AccountDeletionService anonymises the profile before removing the Auth user.
-- Migration 2136 cascades that removal to the profile. Erase the invitation as
-- soon as anonymisation commits, even when the later Auth operation needs a retry.
CREATE FUNCTION public.erase_tombstoned_creator_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $erase$
BEGIN
  DELETE FROM public.creator_pilot_invitations WHERE creator_id=NEW.id;
  RETURN NULL;
END
$erase$;
REVOKE ALL ON FUNCTION public.erase_tombstoned_creator_invitation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER erase_creator_invitation_on_tombstone
  AFTER UPDATE OF account_status ON public.profiles FOR EACH ROW
  WHEN (NEW.account_status='deleted' AND OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION public.erase_tombstoned_creator_invitation();

-- The operator supplies a stable decision ID and time for retries. Replacing an
-- invitation requires the ID being retired, even when a delayed request arrives.
CREATE FUNCTION public.record_creator_pilot_invitation(
  p_creator uuid, p_invitation uuid, p_issued_at timestamptz,
  p_expires_at timestamptz DEFAULT NULL, p_replaces uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $op$
BEGIN
  IF p_creator IS NULL OR p_invitation IS NULL OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR (p_expires_at IS NOT NULL AND (NOT isfinite(p_expires_at) OR p_expires_at <= p_issued_at))
    OR p_invitation = p_replaces THEN
    RAISE EXCEPTION 'Invalid creator invitation decision' USING ERRCODE='22023';
  END IF;
  -- Serialize with profile anonymisation so issuance cannot restore erased evidence.
  PERFORM FROM public.profiles WHERE id=p_creator AND account_status IS DISTINCT FROM 'deleted' FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_replaces IS NULL THEN
    INSERT INTO public.creator_pilot_invitations(creator_id, invitation_id, issued_at, expires_at)
      VALUES(p_creator, p_invitation, p_issued_at, p_expires_at) ON CONFLICT (creator_id) DO NOTHING;
  ELSE
    UPDATE public.creator_pilot_invitations SET invitation_id=p_invitation, issued_at=p_issued_at,
      expires_at=p_expires_at, withdrawn_at=NULL
      WHERE creator_id=p_creator AND invitation_id=p_replaces;
  END IF;
  RETURN EXISTS (SELECT FROM public.creator_pilot_invitations WHERE creator_id=p_creator
    AND invitation_id=p_invitation AND issued_at=p_issued_at AND expires_at IS NOT DISTINCT FROM p_expires_at
    AND withdrawn_at IS NULL);
END
$op$;
CREATE FUNCTION public.withdraw_creator_pilot_invitation(p_creator uuid, p_invitation uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $op$
  WITH matched AS (
    UPDATE public.creator_pilot_invitations SET withdrawn_at=coalesce(withdrawn_at, statement_timestamp())
      WHERE creator_id=p_creator AND invitation_id=p_invitation RETURNING 1
  ) SELECT EXISTS (SELECT FROM matched)
$op$;
REVOKE ALL ON FUNCTION public.record_creator_pilot_invitation(uuid,uuid,timestamptz,timestamptz,uuid),
  public.withdraw_creator_pilot_invitation(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.creator_pilot_checklist_facts(p_creator uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT jsonb_build_object(
    'invitation', CASE
      WHEN i.creator_id IS NULL OR i.issued_at > statement_timestamp()
        OR i.withdrawn_at < i.issued_at THEN 'unknown'
      WHEN i.withdrawn_at IS NOT NULL THEN 'withdrawn'
      WHEN i.expires_at <= statement_timestamp() THEN 'expired'
      ELSE 'active' END,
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
