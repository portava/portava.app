-- A legacy booking payout and its staff audit entry must change together.
BEGIN;
CREATE FUNCTION public.transition_audited_booking_payout(p_payout uuid,p_actor uuid,p_action text,p_notes text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  payout public.rent_buddy_payouts%ROWTYPE;
  action_time timestamptz := statement_timestamp();
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('hold','release') THEN
    RAISE EXCEPTION 'Unknown booking payout action' USING ERRCODE='22023';
  END IF;
  -- Hold authorization through the commit, including when admin access changes concurrently.
  PERFORM 1 FROM public.profiles WHERE id=p_actor AND role='admin' FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;

  SELECT * INTO payout FROM public.rent_buddy_payouts WHERE id=p_payout FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','missing'); END IF;
  IF (p_action='hold' AND payout.status IN ('on_hold','released')) OR
     (p_action='release' AND payout.status IS DISTINCT FROM 'on_hold') THEN
    RETURN jsonb_build_object('outcome','conflict','currentStatus',payout.status);
  END IF;
  IF p_action='hold' THEN
    UPDATE public.rent_buddy_payouts SET status='on_hold',hold_reason=p_notes,
      held_by=p_actor,held_at=action_time,updated_at=action_time WHERE id=p_payout RETURNING * INTO STRICT payout;
  ELSE
    UPDATE public.rent_buddy_payouts SET status='released',released_by=p_actor,
      released_at=action_time,updated_at=action_time WHERE id=p_payout RETURNING * INTO STRICT payout;
  END IF;
  INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,notes)
    VALUES(p_actor,'payout',p_payout::text,CASE p_action WHEN 'hold' THEN 'payout_held' ELSE 'payout_released' END,p_notes);
  RETURN jsonb_build_object('outcome','applied','payout',to_jsonb(payout));
END $$;
REVOKE ALL ON FUNCTION public.transition_audited_booking_payout(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.transition_audited_booking_payout(uuid,uuid,text,text) TO service_role;
COMMIT;
