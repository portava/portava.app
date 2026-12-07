-- New invitations and acceptances depend on a currently displayable approved tag.
-- An independently accepted membership keeps its own consent and exit path.
BEGIN;
CREATE OR REPLACE FUNCTION public.memory_shared_experience_invite(p_host_id uuid, p_memory_id uuid, p_invitee_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_owner  uuid;
  v_state  text;
  v_status text;
  v_id     uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag = 'memory_shared_experiences_enabled' AND enabled IS TRUE) THEN
    RETURN jsonb_build_object('outcome', 'disabled');
  END IF;
  IF p_host_id IS NULL OR p_memory_id IS NULL OR p_invitee_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT m.owner_id, m.state INTO v_owner, v_state FROM public.memories m WHERE m.id = p_memory_id FOR SHARE;
  IF NOT FOUND OR v_owner IS DISTINCT FROM p_host_id OR v_state IN ('deleted', 'removed') THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  -- Hold the display choice through the write so a concurrent withdrawal and
  -- a tag-dependent invitation have a consistent order.
  PERFORM id FROM public.profiles WHERE id = p_invitee_id
    AND tag_permission IN ('anyone', 'friends_only', 'interacted', 'approval_required') FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_invitable'); END IF;
  PERFORM t.memory_id FROM public.memory_tags t WHERE t.memory_id = p_memory_id
    AND t.tagged_user_id = p_invitee_id AND t.status = 'approved' FOR SHARE;
  IF NOT FOUND OR p_invitee_id = p_host_id THEN
    RETURN jsonb_build_object('outcome', 'not_invitable');
  END IF;
  SELECT i.status, i.id INTO v_status, v_id FROM public.memory_shared_experience_invitations i
   WHERE i.host_memory_id = p_memory_id AND i.invitee_id = p_invitee_id FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', CASE v_status WHEN 'pending' THEN 'already_invited'
                                                       WHEN 'accepted' THEN 'already_member'
                                                       ELSE 'answered' END,
                              'invitation_id', v_id);
  END IF;
  INSERT INTO public.memory_shared_experience_invitations (host_memory_id, host_id, invitee_id)
    VALUES (p_memory_id, p_host_id, p_invitee_id)
    ON CONFLICT (host_memory_id, invitee_id) DO NOTHING
    RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'already_invited');
  END IF;
  RETURN jsonb_build_object('outcome', 'invited', 'invitation_id', v_id);
END
$fn$;

CREATE OR REPLACE FUNCTION public.memory_shared_experience_respond(p_invitation_id uuid, p_invitee_id uuid, p_accept boolean, p_participant_memory_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_inv        public.memory_shared_experience_invitations%ROWTYPE;
  v_state      text;
  v_experience uuid;
BEGIN
  IF p_accept IS NOT FALSE AND NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag = 'memory_shared_experiences_enabled' AND enabled IS TRUE) THEN
    RETURN jsonb_build_object('outcome', 'disabled');
  END IF;
  IF p_invitation_id IS NULL OR p_invitee_id IS NULL OR p_accept IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT * INTO v_inv FROM public.memory_shared_experience_invitations i
   WHERE i.id = p_invitation_id AND i.invitee_id = p_invitee_id FOR UPDATE;
  IF NOT FOUND OR v_inv.status <> 'pending' THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF NOT p_accept THEN
    UPDATE public.memory_shared_experience_invitations SET status = 'declined', responded_at = now() WHERE id = v_inv.id;
    RETURN jsonb_build_object('outcome', 'declined');
  END IF;
  SELECT m.state INTO v_state FROM public.memories m WHERE m.id = v_inv.host_memory_id AND m.owner_id = v_inv.host_id FOR SHARE;
  IF NOT FOUND OR v_state IN ('deleted', 'removed') THEN
    RETURN jsonb_build_object('outcome', 'host_memory_gone');
  END IF;
  -- The invitation stands on the invitee's approved tag. A tag the host or the
  -- invitee removed since is no longer evidence they were there together.
  -- Hold the display choice through the write so a concurrent withdrawal and
  -- a tag-dependent invitation have a consistent order.
  PERFORM id FROM public.profiles WHERE id = p_invitee_id
    AND tag_permission IN ('anyone', 'friends_only', 'interacted', 'approval_required') FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_invitable'); END IF;
  PERFORM t.memory_id FROM public.memory_tags t WHERE t.memory_id = v_inv.host_memory_id
    AND t.tagged_user_id = p_invitee_id AND t.status = 'approved' FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_invitable');
  END IF;
  IF p_participant_memory_id IS NOT NULL AND (
       NOT EXISTS (SELECT 1 FROM public.memories m WHERE m.id = p_participant_memory_id
                    AND m.owner_id = p_invitee_id AND m.state NOT IN ('deleted', 'removed'))
       OR EXISTS (SELECT 1 FROM public.memory_shared_experience_invitations o
                   WHERE o.participant_memory_id = p_participant_memory_id)
       OR EXISTS (SELECT 1 FROM public.memory_shared_experiences e
                   WHERE e.host_memory_id = p_participant_memory_id)) THEN
    RETURN jsonb_build_object('outcome', 'memory_not_linkable');
  END IF;
  INSERT INTO public.memory_shared_experiences (host_id, host_memory_id)
    VALUES (v_inv.host_id, v_inv.host_memory_id)
    ON CONFLICT (host_memory_id) DO NOTHING;
  SELECT e.id INTO v_experience FROM public.memory_shared_experiences e
   WHERE e.host_memory_id = v_inv.host_memory_id FOR UPDATE;
  UPDATE public.memory_shared_experience_invitations
     SET status = 'accepted', responded_at = now(), experience_id = v_experience,
         participant_memory_id = p_participant_memory_id
   WHERE id = v_inv.id;
  RETURN jsonb_build_object('outcome', 'accepted', 'experience_id', v_experience);
END
$fn$;

-- Only the service may request this post-4047 contract. An older deployment
-- cannot silently fulfill a tag-based write using its pre-withdrawal rules.
CREATE OR REPLACE FUNCTION public.memory_shared_tag_invite(p_host_id uuid, p_memory_id uuid, p_invitee_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT public.memory_shared_experience_invite(p_host_id,p_memory_id,p_invitee_id)
$$;
CREATE OR REPLACE FUNCTION public.memory_shared_tag_accept(p_invitation_id uuid, p_invitee_id uuid, p_participant_memory_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT public.memory_shared_experience_respond(p_invitation_id,p_invitee_id,true,p_participant_memory_id)
$$;
REVOKE ALL ON FUNCTION public.memory_shared_tag_invite(uuid,uuid,uuid),
  public.memory_shared_tag_accept(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.memory_shared_tag_invite(uuid,uuid,uuid),
  public.memory_shared_tag_accept(uuid,uuid,uuid) TO service_role;
COMMIT;
