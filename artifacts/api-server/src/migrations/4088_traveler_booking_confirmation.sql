-- Both traveler completion routes record the booking and its source evidence together.
BEGIN;
CREATE OR REPLACE FUNCTION public.confirm_traveler_booking_service(p_booking uuid, p_traveler uuid, p_from_status text)
RETURNS TABLE(id uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $confirm$
DECLARE
  recorded_at timestamptz := statement_timestamp();
BEGIN
  IF p_from_status IS NULL OR p_from_status NOT IN ('in_progress','completed_pending_traveler_confirmation') THEN
    RETURN;
  END IF;

  UPDATE public.rent_buddy_bookings b
    SET status='completed', updated_at=recorded_at,
        completed_at=CASE WHEN p_from_status='in_progress' THEN recorded_at ELSE b.completed_at END
    WHERE b.id=p_booking AND b.traveler_id=p_traveler AND b.status::text=p_from_status
    RETURNING b.id INTO id;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
    VALUES (id,p_traveler,CASE WHEN p_from_status='in_progress' THEN 'completed' ELSE 'traveler_confirmed' END,
            p_from_status,'completed','{}'::jsonb);
  RETURN NEXT;
END
$confirm$;
REVOKE ALL ON FUNCTION public.confirm_traveler_booking_service(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_traveler_booking_service(uuid,uuid,text) TO service_role;
COMMIT;
