BEGIN;

-- Find an independently attested post-visit agreement. No user rating or
-- outcome weight is an input. Identity derivation is always account -> token.
CREATE OR REPLACE FUNCTION authz.local_expert_confirmation_basis(p_claim uuid, p_visitor uuid)
RETURNS TABLE(contribution_id uuid, author_token uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH visitor AS (
    SELECT array_append(public.intel_contributor_tokens_for_actor(p_visitor), p_visitor) AS identities
  )
  SELECT o.id, o.actor_id
  FROM public.intel_claims c
  JOIN public.intel_observations o ON o.id = c.observation_id AND o.subject_id = c.subject_id
    AND o.subject_kind = c.subject_kind AND o.zone_id IS NOT DISTINCT FROM c.zone_id
    AND o.claim_type = c.claim_type AND o.value = c.value AND jsonb_typeof(o.value) = 'object'
  CROSS JOIN visitor
  WHERE c.id = p_claim AND c.status = 'active' AND c.superseded_by IS NULL
    AND c.expires_at > statement_timestamp() AND c.hard_expires_at > statement_timestamp()
    AND public.canonical_place_is_visible(c.subject_id)
    -- The active claim passed the existing pilot approval. Only the two
    -- states accepted by isPilotClaimable can support it or its visit.
    AND o.visibility = 'public' AND o.moderation_state IN ('pending', 'allowed')
    AND o.lifecycle_state IN ('submitted','published','reconfirmed')
    AND o.source_class IN ('firsthand_unverified','verified_firsthand') AND o.commercial_disclosure = 'none'
    AND (o.expires_at IS NULL OR o.expires_at > statement_timestamp())
    AND o.group_key IS NOT NULL AND o.group_key <> ''
    AND o.actor_id IS NOT NULL AND NOT (o.actor_id = ANY(visitor.identities))
    AND c.claim_type IN ('crowd.level','crowd.trajectory','queue.wait','access.walk_in','access.reservation',
      'access.dress','price.cover','music.current','inventory.status','service.wait','transit.condition',
      'crowd.direction','event.status','closure.state')
    AND (SELECT count(*) FROM public.feature_flags WHERE enabled AND flag IN
        ('intel_rewards','intel_presence_verification_enabled')) = 2
    AND EXISTS (
      SELECT FROM public.intel_confirmations cf
      JOIN public.intel_contribution_consent vc ON vc.user_id = p_visitor
        AND vc.enabled AND vc.withdrawn_at IS NULL AND vc.consented_at <= cf.created_at
      JOIN public.intel_presence_verifications pv ON pv.actor_id = ANY(visitor.identities)
        AND pv.level_reached IN ('P2','P3','P4') AND pv.method IS NOT NULL
        AND pv.evidence->>'geofence' = 'inside' AND pv.verified_at <= cf.created_at
      JOIN public.intel_observations visit ON visit.id = pv.observation_id
        AND visit.actor_id = ANY(visitor.identities) AND visit.subject_id = c.subject_id
        AND visit.observed_at >= c.observed_at AND visit.observed_at <= cf.created_at
        AND visit.received_at <= cf.created_at AND visit.received_at >= vc.consented_at
        AND visit.visibility = 'public' AND visit.moderation_state IN ('pending', 'allowed')
        AND visit.lifecycle_state IN ('submitted','published','reconfirmed')
        AND visit.source_class IN ('firsthand_unverified','verified_firsthand') AND visit.commercial_disclosure = 'none'
        AND visit.group_key IS NOT NULL AND visit.group_key <> '' AND visit.group_key <> o.group_key
      WHERE cf.claim_id = c.id AND cf.actor_id = ANY(visitor.identities) AND cf.stance = 'agree'
        AND cf.created_at <= statement_timestamp() AND cf.created_at >= c.created_at
    )
$$;
REVOKE ALL ON FUNCTION authz.local_expert_confirmation_basis(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The service resolves this pseudonym only in application memory by deriving
-- identities for consenting accounts. This interface cannot return an account.
CREATE OR REPLACE FUNCTION public.local_expert_eligible_author(p_claim uuid, p_visitor uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT author_token FROM authz.local_expert_confirmation_basis(p_claim, p_visitor)
$$;
REVOKE ALL ON FUNCTION public.local_expert_eligible_author(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.local_expert_eligible_author(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.record_local_expert_recognition(p_claim uuid, p_visitor uuid, p_author uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  receipt_key text;
  consenting integer;
BEGIN
  IF p_visitor IS NULL OR p_author IS NULL OR p_visitor = p_author THEN RETURN false; END IF;
  -- Serialize both parties' current consent with withdrawal. Use stable order
  -- even when the same two accounts contribute to one another's facts.
  PERFORM user_id FROM public.intel_contribution_consent WHERE user_id IN (p_author,p_visitor)
    AND enabled AND withdrawn_at IS NULL ORDER BY user_id FOR SHARE;
  GET DIAGNOSTICS consenting = ROW_COUNT;
  IF consenting <> 2 THEN RETURN false; END IF;

  -- Recheck from persisted evidence inside this transaction. The pepper must
  -- match the epoch that actually identified this source: retries after rotation
  -- keep their original receipt, and erased epochs cannot be awarded.
  SELECT 'local-expert:' || encode(sha256(convert_to(
      'rumazi-local-expert/v1|' || k.pepper || '|' || b.contribution_id::text,'UTF8')),'hex')
    INTO receipt_key
    FROM authz.local_expert_confirmation_basis(p_claim,p_visitor) b
    JOIN public.intel_contributor_pepper k
      ON public.intel_contributor_token_for_pepper(p_author,k.epoch,k.pepper) = b.author_token
    JOIN public.intel_observations o ON o.id = b.contribution_id
    JOIN public.intel_contribution_consent ac ON ac.user_id = p_author AND ac.consented_at <= o.received_at;
  IF receipt_key IS NULL THEN RETURN false; END IF;

  INSERT INTO public.intel_reward_ledger
    (actor_id,source,qiu,earned_units,cash_amount,ledger_version,commercial_use_permission,idempotency_key)
  VALUES (p_author,'local_expert',0,1,0,'local-expert/v1',true,receipt_key)
  ON CONFLICT (actor_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.record_local_expert_recognition(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_local_expert_recognition(uuid,uuid,uuid) TO service_role;
COMMIT;
