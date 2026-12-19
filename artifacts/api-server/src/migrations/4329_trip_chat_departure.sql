BEGIN;
-- 3763 owns loss of chat access. Only a chat interval it actually closed
-- on voluntary trip departure may follow a fresh return invitation. Older
-- and unclassified exits stay closed. 3934 reserves removed_at for groups.
ALTER TABLE public.message_thread_members ADD COLUMN trip_access_ended_at timestamptz
  CHECK (trip_access_ended_at IS NULL OR (left_at IS NOT NULL AND left_at=trip_access_ended_at));
REVOKE SELECT(trip_access_ended_at) ON public.message_thread_members FROM PUBLIC,anon,authenticated;
-- A returned interval stays private even when the general history switch
-- later turns off or its read fails. Retain this floor across rollback.
ALTER TABLE public.message_thread_members ADD COLUMN IF NOT EXISTS trip_return_from_at timestamptz
  CHECK (trip_return_from_at IS NULL OR (visible_from_at IS NOT NULL AND visible_from_at=trip_return_from_at));
REVOKE SELECT(trip_return_from_at) ON public.message_thread_members FROM PUBLIC,anon,authenticated;
DO $acl$
BEGIN
  IF to_regclass('public.trip_return_invitations') IS NULL OR
    has_column_privilege('anon','public.message_thread_members','trip_return_from_at','SELECT') OR
    has_column_privilege('authenticated','public.message_thread_members','trip_return_from_at','SELECT') OR
    has_column_privilege('anon','public.message_thread_members','trip_access_ended_at','SELECT') OR
    has_column_privilege('authenticated','public.message_thread_members','trip_access_ended_at','SELECT') THEN
    RAISE EXCEPTION '4329: require 4328 and restricted thread column grants';
  END IF;
END $acl$;
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_members_end_thread_membership()'::regprocedure);
  needle text:=$old$  UPDATE public.message_thread_members tm
     SET left_at = now()
    FROM public.message_threads th$old$;
  replacement text:=$new$  -- A trip owner is still crew when only their redundant source row disappears.
  IF TG_OP='DELETE' AND OLD.role='owner' AND OLD.status='accepted' AND EXISTS (
      SELECT FROM public.trips WHERE id=OLD.trip_id AND owner_id=OLD.user_id) THEN
    RETURN NULL;
  END IF;
  UPDATE public.message_thread_members tm
     SET left_at = now(),
         trip_access_ended_at = CASE WHEN TG_OP='UPDATE' AND NEW.status='left'
           AND OLD.status='accepted' AND OLD.role::text IN ('member','viewer','co_host')
           AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id THEN now() END
    FROM public.message_threads th$new$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle)
     OR position('AND tm.left_at IS NULL' IN body)=0 THEN
    RAISE EXCEPTION '4329: unexpected trip departure trigger';
  END IF;
  EXECUTE replace(body,needle,replacement);
END $patch$;

-- Both existing sync paths may have read an old roster. Do not let a
-- delayed add outlive removal or an old upsert reopen a deliberate exit.
-- Acquire the source lock before inserts. On updates the thread row may
-- already be locked, so refuse contention instead of inverting lock order.
CREATE FUNCTION public.guard_trip_chat_access()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  trip uuid;
  host uuid;
BEGIN
  IF NEW.left_at IS NOT NULL THEN
    -- Explicit leave queued behind a trip departure. Keep the closure
    -- instant and its history bounds, consume the automatic return marker.
    IF TG_OP='UPDATE' AND OLD.trip_access_ended_at IS NOT NULL AND NEW.trip_access_ended_at IS NULL THEN
      NEW.left_at:=OLD.left_at;
    END IF;
    RETURN NEW;
  END IF;
  SELECT trip_id INTO trip FROM public.message_threads WHERE id=NEW.thread_id AND thread_type='trip';
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.left_at IS NOT NULL AND
     (OLD.trip_access_ended_at IS NULL OR NEW.trip_access_ended_at IS NOT NULL OR pg_trigger_depth()<2) THEN
    RAISE EXCEPTION 'A chat exit cannot be reversed by synchronization';
  END IF;
  SELECT owner_id INTO host FROM public.trips WHERE id=trip FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trip chat is unavailable'; END IF;
  IF NEW.user_id IS DISTINCT FROM host THEN
    IF NEW.role='admin' THEN RAISE EXCEPTION 'Trip chat organizer changed'; END IF;
    PERFORM FROM public.trip_members WHERE trip_id=trip AND user_id=NEW.user_id
      AND status='accepted' AND role IN ('member','owner') FOR SHARE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Trip chat membership changed'; END IF;
  END IF;
  -- A returning traveler may never have opened the earlier thread.
  -- A delayed sync must not use its stale request time for a fresh interval.
  IF TG_OP='INSERT' AND EXISTS (SELECT FROM public.trip_return_invitations
      WHERE trip_id=trip AND traveler_id=NEW.user_id) THEN
    NEW.trip_return_from_at:=clock_timestamp();
    NEW.visible_from_at:=NEW.trip_return_from_at;
    NEW.joined_at:=NEW.trip_return_from_at;
  END IF;
  IF TG_OP='UPDATE' AND OLD.left_at IS NULL THEN NEW.joined_at:=OLD.joined_at; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_trip_chat_access() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_trip_chat_access BEFORE INSERT OR UPDATE OF role,left_at ON public.message_thread_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_trip_chat_access();

-- 4328 records the reviewed generation. A role change, an owner adding
-- someone directly or simply opening chat cannot start another interval.
CREATE FUNCTION public.resume_trip_chat_after_acceptance()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  stamp timestamptz:=clock_timestamp();
BEGIN
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled' AND enabled)
     AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id AND OLD.created_at=NEW.created_at
     AND EXISTS (SELECT FROM public.trip_return_invitations
       WHERE trip_id=NEW.trip_id AND traveler_id=NEW.user_id AND invited_at=NEW.created_at) THEN
    -- The existing Telegraph triggers set the new sequence floor and
    -- clear the closed interval's end. Preserve mute and notification choices.
    UPDATE public.message_thread_members m SET left_at=NULL,trip_access_ended_at=NULL,
      role='member',joined_at=stamp,visible_from_at=stamp,trip_return_from_at=stamp
      FROM public.message_threads t
      WHERE m.thread_id=t.id AND t.trip_id=NEW.trip_id AND t.thread_type='trip'
        AND m.user_id=NEW.user_id AND m.trip_access_ended_at IS NOT NULL
        AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.resume_trip_chat_after_acceptance() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER resume_trip_chat_after_acceptance AFTER UPDATE OF role,status ON public.trip_members
  FOR EACH ROW WHEN (OLD.role='invited' AND OLD.status='invited' AND NEW.role='member' AND NEW.status='accepted')
  EXECUTE FUNCTION public.resume_trip_chat_after_acceptance();

-- The app uses Telegraph's time window. Direct authenticated readers must
-- also respect the new interval. Restrict only a viewer's own return trips,
-- alongside the existing membership and block policies. The existing
-- exception for the sender's own earlier messages is intentional (Q6).
CREATE OR REPLACE FUNCTION authz.trip_chat_return_visible(p_thread uuid,p_created timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $window$
  SELECT NOT EXISTS (
    SELECT FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
    WHERE m.thread_id=p_thread AND m.user_id=auth.uid() AND t.thread_type='trip'
      AND (p_created IS NULL OR m.visible_from_at IS NULL OR p_created<m.visible_from_at)
      AND EXISTS (SELECT FROM public.trip_return_invitations r
        WHERE r.trip_id=t.trip_id AND r.traveler_id=m.user_id)
  )
$window$;
REVOKE ALL ON FUNCTION authz.trip_chat_return_visible(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION authz.trip_chat_return_visible(uuid,timestamptz) TO authenticated;
DROP POLICY IF EXISTS trip_chat_return_history ON public.messages;
CREATE POLICY trip_chat_return_history ON public.messages AS RESTRICTIVE FOR SELECT TO authenticated
  USING (sender_id=auth.uid() OR authz.trip_chat_return_visible(thread_id,created_at));
COMMIT;
