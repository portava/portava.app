-- Resolve new Memory invitations under the recipient's choices. Existing tags
-- also represent private reviews and removals during a merge, so leave those
-- historical transfers to the Memory graph kernel.
BEGIN;

CREATE OR REPLACE FUNCTION public.memory_tag_recipients(p_actor uuid, p_candidates uuid[])
RETURNS uuid[] LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
  WITH profiles AS MATERIALIZED (
    SELECT p.id, p.tag_permission::text AS choice FROM public.profiles p
     WHERE p.id = ANY(p_candidates) AND p.id <> p_actor
     ORDER BY p.id FOR SHARE OF p
  ), candidates AS MATERIALIZED (
    SELECT p.id, p.choice, u.who_can_tag AS legacy_choice,
      EXISTS (SELECT FROM public.user_follows f WHERE f.follower_id=p_actor AND f.following_id=p.id) AS follows_target,
      EXISTS (SELECT FROM public.user_follows f WHERE f.follower_id=p.id AND f.following_id=p_actor) AS follows_actor
    FROM profiles p
    LEFT JOIN public.user_privacy_settings u ON u.user_id=p.id
    LEFT JOIN public.profile_privacy_settings pref ON pref.user_id=p.id
    WHERE pref.allow_tagging IS DISTINCT FROM FALSE
      AND NOT EXISTS (SELECT FROM public.blocks b WHERE (b.blocker_id=p_actor AND b.blocked_id=p.id)
        OR (b.blocker_id=p.id AND b.blocked_id=p_actor))
  ), direct AS (
    SELECT public.reciprocal_tag_dm_peers(p_actor, ARRAY(
      SELECT id FROM candidates WHERE NOT follows_actor AND 'interacted' IN (choice, legacy_choice)
    )) AS ids
  )
  SELECT COALESCE(array_agg(c.id ORDER BY c.id), ARRAY[]::uuid[])
  FROM candidates c CROSS JOIN direct
  WHERE (SELECT bool_and(CASE rule
    WHEN 'anyone' THEN true WHEN 'everyone' THEN true WHEN 'approval_required' THEN true
    WHEN 'followers' THEN c.follows_target
    WHEN 'friends_only' THEN c.follows_target AND c.follows_actor
    WHEN 'friends' THEN c.follows_target AND c.follows_actor
    WHEN 'interacted' THEN c.follows_actor OR c.id=ANY(direct.ids)
    ELSE false END)
    FROM unnest(ARRAY[c.choice, COALESCE(c.legacy_choice,c.choice)]) AS choices(rule))
$fn$;
REVOKE ALL ON FUNCTION public.memory_tag_recipients(uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memory_tag_recipients(uuid,uuid[]) TO service_role;

-- The kernel-off writer uses the same consent decision in the insert's own
-- transaction. A new Memory tag always awaits the recipient's own approval.
CREATE OR REPLACE FUNCTION public.memory_invite_participants(p_memory_id uuid, p_actor uuid, p_candidates uuid[])
RETURNS uuid[] LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
  WITH owned AS (
    SELECT m.id FROM public.memories m WHERE m.id=p_memory_id AND m.owner_id=p_actor FOR KEY SHARE
  ), inserted AS (
    INSERT INTO public.memory_tags(memory_id,tagged_user_id,status)
      SELECT m.id, r.id, 'pending' FROM owned m
        CROSS JOIN unnest(public.memory_tag_recipients(p_actor,p_candidates)) AS r(id)
    ON CONFLICT (memory_id,tagged_user_id) DO NOTHING
    RETURNING tagged_user_id
  )
  SELECT COALESCE(array_agg(tagged_user_id ORDER BY tagged_user_id), ARRAY[]::uuid[]) FROM inserted
$fn$;
REVOKE ALL ON FUNCTION public.memory_invite_participants(uuid,uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memory_invite_participants(uuid,uuid,uuid[]) TO service_role;

-- A pending invitation remains privately reviewable when the recipient opts out.
-- It may still be removed. Rechecking the follow/DM condition on approval would
-- change who may accept an invitation that was legitimately issued earlier.
CREATE OR REPLACE FUNCTION public.memory_tag_approval_allowed(p_recipient uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
  WITH recipient AS MATERIALIZED (
    SELECT p.tag_permission::text AS choice FROM public.profiles p
    WHERE p.id=p_recipient FOR SHARE OF p
  )
  SELECT EXISTS (
    SELECT FROM recipient p
    LEFT JOIN public.user_privacy_settings legacy ON legacy.user_id=p_recipient
    LEFT JOIN public.profile_privacy_settings pref ON pref.user_id=p_recipient
    WHERE p.choice IN ('anyone','approval_required','friends_only','interacted')
      AND (legacy.who_can_tag IS NULL OR legacy.who_can_tag IN ('anyone','everyone','approval_required','followers','friends','friends_only','interacted'))
      AND pref.allow_tagging IS DISTINCT FROM FALSE
  )
$fn$;
REVOKE ALL ON FUNCTION public.memory_tag_approval_allowed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memory_tag_approval_allowed(uuid) TO service_role;

-- All writers, including a direct authenticated status update where granted,
-- run the same atomic check. The graph merge can only retain or narrow status.
CREATE OR REPLACE FUNCTION public.guard_memory_tag_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF NOT public.memory_tag_approval_allowed(NEW.tagged_user_id) THEN
    RAISE EXCEPTION 'Memory tag approval disabled' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_memory_tag_approval() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS memory_tags_guard_approval ON public.memory_tags;
CREATE TRIGGER memory_tags_guard_approval BEFORE UPDATE OF status ON public.memory_tags
FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.guard_memory_tag_approval();

-- Preserve historical tag records. Withdraw the notification listing, badge
-- and digest source in the same transaction as a revocation.
CREATE OR REPLACE FUNCTION public.dismiss_memory_tag_notifications() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF TG_TABLE_NAME IN ('user_privacy_settings','profile_privacy_settings') THEN
    UPDATE public.notifications SET dismissed_at=now()
     WHERE user_id=NEW.user_id AND event_type='trip.memory_tagged' AND dismissed_at IS NULL;
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    UPDATE public.notifications SET dismissed_at=now()
     WHERE user_id=NEW.id AND event_type='trip.memory_tagged' AND dismissed_at IS NULL;
  ELSE
    UPDATE public.notifications SET dismissed_at=now()
     WHERE user_id=OLD.tagged_user_id AND event_type='trip.memory_tagged' AND dismissed_at IS NULL
       AND (metadata->>'memoryId'=OLD.memory_id::text OR action_url='/memory/' || OLD.memory_id::text);
  END IF;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.dismiss_memory_tag_notifications() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS memory_tag_inbox_optout ON public.profiles;
CREATE TRIGGER memory_tag_inbox_optout AFTER UPDATE OF tag_permission ON public.profiles
FOR EACH ROW WHEN (NEW.tag_permission='nobody' AND OLD.tag_permission IS DISTINCT FROM NEW.tag_permission)
EXECUTE FUNCTION public.dismiss_memory_tag_notifications();
DROP TRIGGER IF EXISTS memory_tag_inbox_legacy_optout ON public.user_privacy_settings;
CREATE TRIGGER memory_tag_inbox_legacy_optout AFTER INSERT OR UPDATE OF who_can_tag ON public.user_privacy_settings
FOR EACH ROW WHEN (NEW.who_can_tag IN ('no_one','nobody')) EXECUTE FUNCTION public.dismiss_memory_tag_notifications();
DROP TRIGGER IF EXISTS memory_tag_inbox_toggle_optout ON public.profile_privacy_settings;
CREATE TRIGGER memory_tag_inbox_toggle_optout AFTER INSERT OR UPDATE OF allow_tagging ON public.profile_privacy_settings
FOR EACH ROW WHEN (NEW.allow_tagging IS FALSE) EXECUTE FUNCTION public.dismiss_memory_tag_notifications();
DROP TRIGGER IF EXISTS memory_tag_inbox_removed ON public.memory_tags;
CREATE TRIGGER memory_tag_inbox_removed AFTER UPDATE OF status ON public.memory_tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved') AND NEW.status='removed')
EXECUTE FUNCTION public.dismiss_memory_tag_notifications();
DROP TRIGGER IF EXISTS memory_tag_inbox_deleted ON public.memory_tags;
CREATE TRIGGER memory_tag_inbox_deleted AFTER DELETE ON public.memory_tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved')) EXECUTE FUNCTION public.dismiss_memory_tag_notifications();

DROP TRIGGER IF EXISTS memory_tag_display_removed ON public.memory_tags;
CREATE TRIGGER memory_tag_display_removed AFTER UPDATE OF status ON public.memory_tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved') AND NEW.status='removed')
EXECUTE FUNCTION public.advance_tag_display_revision();
DROP TRIGGER IF EXISTS memory_tag_display_deleted ON public.memory_tags;
CREATE TRIGGER memory_tag_display_deleted AFTER DELETE ON public.memory_tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved')) EXECUTE FUNCTION public.advance_tag_display_revision();

-- These rows may predate the profile opt-out trigger or a participant removal.
UPDATE public.notifications n SET dismissed_at=now()
 WHERE n.event_type='trip.memory_tagged' AND n.dismissed_at IS NULL
   AND (EXISTS (SELECT FROM public.profiles p WHERE p.id=n.user_id AND p.tag_permission='nobody')
        OR EXISTS (SELECT FROM public.user_privacy_settings u WHERE u.user_id=n.user_id AND u.who_can_tag IN ('no_one','nobody'))
        OR EXISTS (SELECT FROM public.profile_privacy_settings p WHERE p.user_id=n.user_id AND p.allow_tagging IS FALSE)
        OR NOT EXISTS (SELECT FROM public.memory_tags t WHERE t.tagged_user_id=n.user_id
          AND t.status IN ('pending','approved') AND
          (n.metadata->>'memoryId'=t.memory_id::text OR n.action_url='/memory/' || t.memory_id::text)));

-- Older trip digests copied the tag notification text with no source IDs.
-- Keep the digest, its other metadata and count; replace the copied phrase.
UPDATE public.notifications SET body = CASE
  WHEN body = 'Tap to approve or remove the tag.' THEN 'Open your Activity Center to see current trip updates.'
  ELSE replace(body, 'You were tagged in a Memory', 'Trip update') END
 WHERE event_type='digest.trips' AND (body='Tap to approve or remove the tag.' OR strpos(body,'You were tagged in a Memory')>0);

CREATE OR REPLACE FUNCTION public.memory_tag_notice_allowed(p_recipient uuid, p_memory_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
  WITH active AS MATERIALIZED (
    SELECT FROM public.memory_tags t WHERE t.memory_id=p_memory_id AND t.tagged_user_id=p_recipient
      AND t.status IN ('pending','approved') FOR SHARE OF t
  )
  SELECT EXISTS (SELECT FROM active) AND public.memory_tag_approval_allowed(p_recipient)
$fn$;
REVOKE ALL ON FUNCTION public.memory_tag_notice_allowed(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.memory_tag_notice_allowed(uuid,uuid) TO service_role;

-- A late inbox write after an opt-out or removal cannot reintroduce the notice.
CREATE OR REPLACE FUNCTION public.guard_memory_tag_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  memory_key text := COALESCE(NEW.metadata->>'memoryId', substring(NEW.action_url FROM '^/memory/(.*)$'));
BEGIN
  IF memory_key IS NULL OR memory_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
  IF NOT public.memory_tag_notice_allowed(NEW.user_id, memory_key::uuid) THEN RETURN NULL; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_memory_tag_notice() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS memory_tag_notice_consent ON public.notifications;
CREATE TRIGGER memory_tag_notice_consent BEFORE INSERT ON public.notifications
FOR EACH ROW WHEN (NEW.event_type='trip.memory_tagged') EXECUTE FUNCTION public.guard_memory_tag_notice();

-- Narrow 3913's candidate array before its existing pending insert, event and
-- receipt. Approval, removal and the separate graph merge keep their contracts.
DO $upgrade$
DECLARE
  definition text := pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure);
  marker text := 'IF cardinality(v_tag_ids) > 0 THEN';
  replacement text := marker || E'\n        v_tag_ids := public.memory_tag_recipients(v_actor, v_tag_ids);';
  approval_marker text := 'UPDATE public.memory_tags SET status = v_status';
  approval_guard text := $guard$IF v_status = 'approved' AND NOT public.memory_tag_approval_allowed(v_tagged) THEN
        INSERT INTO public.memory_command_audit (command_id,command_type,memory_id,actor_user_id,idempotency_key,outcome,reason)
        VALUES (v_cmd_id,v_type,v_memory_id,v_actor,v_key,'rejected','MEMORY_TAG_APPROVAL_DISABLED');
        RETURN jsonb_build_object('ok',false,'reason','MEMORY_TAG_APPROVAL_DISABLED','contract_version',1);
      END IF;
      $guard$ || approval_marker;
BEGIN
  IF strpos(definition,'MEMORY_AUTH_BLOCKED')=0 OR
      (length(definition)-length(replace(definition,marker,'')))<>length(marker) OR
      (length(definition)-length(replace(definition,approval_marker,'')))<>length(approval_marker) THEN
    RAISE EXCEPTION 'Expected the 3913 Memory participant create and status branches';
  END IF;
  IF strpos(definition,replacement)=0 THEN definition := replace(definition,marker,replacement); END IF;
  IF strpos(definition,approval_guard)=0 THEN definition := replace(definition,approval_marker,approval_guard); END IF;
  EXECUTE definition;
END $upgrade$;
COMMIT;
