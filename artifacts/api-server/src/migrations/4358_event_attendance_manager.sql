-- Keep the role owner and optional co-host permission locked until the
-- manager's decision commits. No changes to stored attendance or approvals.
-- Drain event writers before rollback. See scripts/rollback/4358_event_attendance_manager.sql.
BEGIN;

CREATE FUNCTION public.event_require_attendance_manager(p_event_id uuid, p_actor_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  owner_id uuid;
  actor_role text;
  rights jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Admission requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  SELECT host_id INTO owner_id FROM public.events WHERE id=p_event_id FOR SHARE;
  IF FOUND AND owner_id=p_actor_id THEN RETURN; END IF;
  -- A concurrent ban can already hold the role row and need the event lock.
  -- Return a retryable conflict instead of waiting in reverse order.
  SELECT role::text INTO actor_role FROM public.event_roles
   WHERE event_id=p_event_id AND user_id=p_actor_id FOR SHARE NOWAIT;
  IF actor_role='moderator' THEN RETURN; END IF;
  IF actor_role='co_host' THEN
    SELECT permissions INTO rights FROM public.event_cohosts
     WHERE event_id=p_event_id AND user_id=p_actor_id FOR SHARE NOWAIT;
    -- POST /roles predates the optional permissions record. POST /cohosts
    -- defaults manage_rsvps to true. A present record must affirm the right.
    IF NOT FOUND OR rights->'manage_rsvps'='true'::jsonb THEN RETURN; END IF;
  END IF;
  RAISE EXCEPTION 'Attendance authority changed' USING ERRCODE='P4358';
END
$fn$;

CREATE FUNCTION public.event_guard_manager_decision()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF TG_TABLE_NAME='event_cohosts' THEN
    -- Serialize the first explicit permission record with a role-only reader.
    PERFORM 1 FROM public.events WHERE id=NEW.event_id FOR NO KEY UPDATE;
  ELSIF TG_TABLE_NAME='event_join_requests' THEN
    IF NEW.status IN ('approved','denied') THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.reviewed_by);
    END IF;
  ELSE
    IF NEW.confirmed_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.confirmed_at,NEW.confirmed_by) IS DISTINCT FROM (OLD.confirmed_at,OLD.confirmed_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.confirmed_by);
    END IF;
    IF NEW.no_show_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.no_show_at,NEW.no_show_by) IS DISTINCT FROM (OLD.no_show_at,OLD.no_show_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.no_show_by);
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER event_manager_rights BEFORE INSERT ON public.event_cohosts
  FOR EACH ROW EXECUTE FUNCTION public.event_guard_manager_decision();
CREATE TRIGGER event_manager_review BEFORE UPDATE OF status,reviewed_by,reviewed_at ON public.event_join_requests
  FOR EACH ROW EXECUTE FUNCTION public.event_guard_manager_decision();
CREATE TRIGGER event_manager_attendance BEFORE INSERT OR UPDATE OF confirmed_at,confirmed_by,no_show_at,no_show_by
  ON public.event_attendee_states FOR EACH ROW EXECUTE FUNCTION public.event_guard_manager_decision();

-- event_rsvps has no deciding actor column. Its manager endpoints must supply
-- the authenticated actor here. Self-service and queue acceptance stay separate.
CREATE FUNCTION public.event_manage_rsvp(p_event_id uuid,p_actor_id uuid,p_user_id uuid,p_action text,p_status public.event_rsvp_status)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  removed public.event_rsvp_status;
BEGIN
  PERFORM 1 FROM public.events WHERE id=p_event_id FOR NO KEY UPDATE;
  PERFORM public.event_require_attendance_manager(p_event_id,p_actor_id);
  IF p_action='remove' AND p_status IS NULL THEN
    DELETE FROM public.event_rsvps WHERE event_id=p_event_id AND user_id=p_user_id
      RETURNING status INTO removed;
    RETURN jsonb_build_object('action','remove','removed',FOUND,'prior_status',removed);
  ELSIF p_action='status' AND p_status::text IN ('going','maybe','interested','cant_go') THEN
    INSERT INTO public.event_rsvps(event_id,user_id,status,updated_at)
      VALUES (p_event_id,p_user_id,p_status,clock_timestamp())
      ON CONFLICT (event_id,user_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at;
    RETURN jsonb_build_object('action','status','status',p_status);
  END IF;
  RAISE EXCEPTION 'Invalid manager operation' USING ERRCODE='invalid_parameter_value';
END
$fn$;

-- Co-host rights and role are one removal. Lock the event before either
-- child row and recheck host identity after a concurrent transfer.
CREATE FUNCTION public.event_remove_cohost(p_event_id uuid,p_actor_id uuid,p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  had_rights boolean;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Admission requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  PERFORM 1 FROM public.events WHERE id=p_event_id AND host_id=p_actor_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Host changed' USING ERRCODE='P4358'; END IF;
  DELETE FROM public.event_cohosts WHERE event_id=p_event_id AND user_id=p_user_id;
  had_rights := FOUND;
  DELETE FROM public.event_roles WHERE event_id=p_event_id AND user_id=p_user_id AND role='co_host';
  RETURN had_rights OR FOUND;
END
$fn$;

REVOKE ALL ON FUNCTION public.event_guard_manager_decision(),
  public.event_remove_cohost(uuid,uuid,uuid),
  public.event_require_attendance_manager(uuid,uuid),
  public.event_manage_rsvp(uuid,uuid,uuid,text,public.event_rsvp_status)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_guard_manager_decision(),
  public.event_remove_cohost(uuid,uuid,uuid),
  public.event_require_attendance_manager(uuid,uuid),
  public.event_manage_rsvp(uuid,uuid,uuid,text,public.event_rsvp_status)
  TO service_role;
COMMIT;
