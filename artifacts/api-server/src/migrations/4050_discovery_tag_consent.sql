-- Owner decisions 10 and 11. Return proof of a two-way direct conversation
-- without returning a message, thread ID, timestamp or message count.
BEGIN;

CREATE OR REPLACE FUNCTION public.reciprocal_tag_dm_peers(p_actor uuid, p_candidates uuid[])
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT COALESCE(array_agg(DISTINCT peer.user_id), ARRAY[]::uuid[])
  FROM public.message_thread_members AS actor
  JOIN public.message_threads AS thread ON thread.id = actor.thread_id
  JOIN public.message_thread_members AS peer ON peer.thread_id = actor.thread_id
  WHERE actor.user_id = p_actor
    AND peer.user_id <> p_actor AND peer.user_id = ANY(p_candidates)
    AND thread.thread_type = 'direct'
    AND NOT EXISTS (SELECT 1 FROM public.message_thread_members extra
                    WHERE extra.thread_id = thread.id AND extra.user_id NOT IN (p_actor, peer.user_id))
    AND EXISTS (SELECT 1 FROM public.messages sent WHERE sent.thread_id = thread.id
                AND sent.sender_id = p_actor AND sent.msg_type <> 'system' AND sent.deleted_at IS NULL AND sent.unsent_at IS NULL)
    AND EXISTS (SELECT 1 FROM public.messages reply WHERE reply.thread_id = thread.id
                AND reply.sender_id = peer.user_id AND reply.msg_type <> 'system' AND reply.deleted_at IS NULL AND reply.unsent_at IS NULL)
$function$;

REVOKE ALL ON FUNCTION public.reciprocal_tag_dm_peers(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reciprocal_tag_dm_peers(uuid, uuid[]) TO service_role;

-- The existing parties-only policy remains the upper bound. A tagger loses
-- direct access after an opt-out. The tagged person retains their private list.
DROP POLICY IF EXISTS tags_respect_nobody ON public.tags;
CREATE POLICY tags_respect_nobody ON public.tags AS RESTRICTIVE FOR SELECT TO authenticated
USING (tagged_user_id = (SELECT auth.uid()) OR (suppressed IS FALSE AND EXISTS (
  SELECT 1 FROM public.profiles p WHERE p.id = tagged_user_id AND p.tag_permission <> 'nobody'
)));

-- Serialize insert and concurrent permission changes against the same profile.
CREATE OR REPLACE FUNCTION public.guard_tag_recipient_choice() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  recipient_choice text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.tagged_user_id = OLD.tagged_user_id
    AND (NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status <> 'approved') THEN RETURN NEW; END IF;
  SELECT tag_permission::text INTO recipient_choice FROM public.profiles WHERE id = NEW.tagged_user_id FOR SHARE;
  IF recipient_choice IS NULL OR recipient_choice = 'nobody' THEN
    RAISE EXCEPTION 'Recipient does not allow tagging' USING ERRCODE = '42501';
  END IF;
  -- Existing pending tags can be approved by their recipient. For new tags,
  -- enforce a more restrictive choice made since the API read their profile.
  IF TG_OP = 'INSERT' OR NEW.tagged_user_id IS DISTINCT FROM OLD.tagged_user_id THEN
    CASE recipient_choice
      WHEN 'friends_only' THEN
        IF NOT EXISTS (SELECT 1 FROM public.user_follows WHERE follower_id = NEW.tagger_id AND following_id = NEW.tagged_user_id)
          OR NOT EXISTS (SELECT 1 FROM public.user_follows WHERE follower_id = NEW.tagged_user_id AND following_id = NEW.tagger_id)
        THEN RAISE EXCEPTION 'Recipient requires mutual follows' USING ERRCODE = '42501'; END IF;
      WHEN 'interacted' THEN
        IF NOT EXISTS (SELECT 1 FROM public.user_follows WHERE follower_id = NEW.tagged_user_id AND following_id = NEW.tagger_id)
          AND NOT (NEW.tagged_user_id = ANY(public.reciprocal_tag_dm_peers(NEW.tagger_id, ARRAY[NEW.tagged_user_id])))
        THEN RAISE EXCEPTION 'Recipient requires an interaction' USING ERRCODE = '42501'; END IF;
      WHEN 'approval_required' THEN
        IF NEW.status <> 'pending' THEN RAISE EXCEPTION 'Recipient requires approval' USING ERRCODE = '42501'; END IF;
      WHEN 'anyone' THEN NULL;
      ELSE RAISE EXCEPTION 'Unknown recipient choice' USING ERRCODE = '42501';
    END CASE;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_tag_recipient_choice() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS tags_recipient_choice ON public.tags;
CREATE TRIGGER tags_recipient_choice BEFORE INSERT OR UPDATE OF tagged_user_id, status ON public.tags
FOR EACH ROW EXECUTE FUNCTION public.guard_tag_recipient_choice();
COMMIT;
