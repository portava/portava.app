-- A post, comment or chat mention uses the ordinary tags table. Preserve the
-- original for private review while retiring every copy in the activity inbox.
BEGIN;
CREATE OR REPLACE FUNCTION public.mention_notice_allowed(
  p_recipient uuid, p_source_type text, p_source_id text, p_actor uuid
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
  WITH active AS MATERIALIZED (
    SELECT FROM public.tags t
    WHERE t.tagged_user_id=p_recipient AND t.tagger_id=p_actor AND t.source_type=p_source_type
      AND p_source_type IN ('post','comment','message') AND t.source_id::text=p_source_id
      AND t.suppressed IS FALSE AND t.status IN ('pending','approved')
    FOR SHARE OF t
  )
  SELECT EXISTS (SELECT FROM active) AND public.memory_tag_approval_allowed(p_recipient)
$fn$;
REVOKE ALL ON FUNCTION public.mention_notice_allowed(uuid,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mention_notice_allowed(uuid,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mention_notice_deliverable(p_recipient uuid, p_notice uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT FROM public.notifications n WHERE n.id=p_notice AND n.user_id=p_recipient
    AND n.event_type IN ('pulse.user_tagged','telegraph.mention') AND n.dismissed_at IS NULL
    AND (n.expires_at IS NULL OR n.expires_at>now())
    AND public.mention_notice_allowed(n.user_id,n.source_type,n.source_id,n.actor_id))
$fn$;
REVOKE ALL ON FUNCTION public.mention_notice_deliverable(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mention_notice_deliverable(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.check_stored_mention_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF NOT public.mention_notice_allowed(NEW.user_id,NEW.source_type,NEW.source_id,NEW.actor_id) THEN RETURN NULL; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.check_stored_mention_notice() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS mention_notice_consent ON public.notifications;
CREATE TRIGGER mention_notice_consent BEFORE INSERT OR UPDATE OF event_type,source_type,source_id,user_id,actor_id,dismissed_at ON public.notifications
FOR EACH ROW WHEN (NEW.dismissed_at IS NULL AND NEW.event_type IN ('pulse.user_tagged','telegraph.mention'))
EXECUTE FUNCTION public.check_stored_mention_notice();

CREATE OR REPLACE FUNCTION public.retire_mention_notices() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE recipient uuid;
BEGIN
  IF TG_TABLE_NAME='tags' THEN
    UPDATE public.notifications SET dismissed_at=now()
    WHERE user_id=OLD.tagged_user_id AND event_type IN ('pulse.user_tagged','telegraph.mention') AND dismissed_at IS NULL
      AND source_type=OLD.source_type AND source_id=OLD.source_id::text AND actor_id=OLD.tagger_id;
  ELSE
    IF TG_TABLE_NAME='profiles' THEN recipient:=NEW.id; ELSE recipient:=NEW.user_id; END IF;
    UPDATE public.notifications SET dismissed_at=now()
    WHERE user_id=recipient AND event_type IN ('pulse.user_tagged','telegraph.mention') AND dismissed_at IS NULL;
  END IF;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.retire_mention_notices() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS mention_notice_profile_optout ON public.profiles;
CREATE TRIGGER mention_notice_profile_optout AFTER UPDATE OF tag_permission ON public.profiles
FOR EACH ROW WHEN (NEW.tag_permission='nobody' AND OLD.tag_permission IS DISTINCT FROM NEW.tag_permission)
EXECUTE FUNCTION public.retire_mention_notices();
DROP TRIGGER IF EXISTS mention_notice_legacy_optout ON public.user_privacy_settings;
CREATE TRIGGER mention_notice_legacy_optout AFTER INSERT OR UPDATE OF who_can_tag ON public.user_privacy_settings
FOR EACH ROW WHEN (NEW.who_can_tag IN ('no_one','nobody')) EXECUTE FUNCTION public.retire_mention_notices();
DROP TRIGGER IF EXISTS mention_notice_toggle_optout ON public.profile_privacy_settings;
CREATE TRIGGER mention_notice_toggle_optout AFTER INSERT OR UPDATE OF allow_tagging ON public.profile_privacy_settings
FOR EACH ROW WHEN (NEW.allow_tagging IS FALSE) EXECUTE FUNCTION public.retire_mention_notices();
DROP TRIGGER IF EXISTS mention_notice_after_remove ON public.tags;
CREATE TRIGGER mention_notice_after_remove AFTER UPDATE OF status,suppressed,source_type,source_id,tagger_id,tagged_user_id ON public.tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved') AND OLD.suppressed IS FALSE AND
  (NEW.status NOT IN ('pending','approved') OR NEW.suppressed OR
   (NEW.source_type,NEW.source_id,NEW.tagger_id,NEW.tagged_user_id) IS DISTINCT FROM
   (OLD.source_type,OLD.source_id,OLD.tagger_id,OLD.tagged_user_id)))
EXECUTE FUNCTION public.retire_mention_notices();
DROP TRIGGER IF EXISTS mention_notice_after_delete ON public.tags;
CREATE TRIGGER mention_notice_after_delete AFTER DELETE ON public.tags
FOR EACH ROW WHEN (OLD.status IN ('pending','approved') AND OLD.suppressed IS FALSE)
EXECUTE FUNCTION public.retire_mention_notices();

-- Some installed clients read their own inbox over PostgREST. The ordinary
-- owner policy applies as well, including to a request with an exact row ID.
DROP POLICY IF EXISTS notification_tag_display ON public.notifications;
CREATE POLICY notification_tag_display ON public.notifications AS RESTRICTIVE FOR SELECT TO anon,authenticated
USING (event_type NOT IN ('trip.memory_tagged','pulse.user_tagged','telegraph.mention') OR dismissed_at IS NULL);
UPDATE public.notifications n SET dismissed_at=now()
WHERE n.event_type IN ('pulse.user_tagged','telegraph.mention') AND n.dismissed_at IS NULL
  AND NOT public.mention_notice_allowed(n.user_id,n.source_type,n.source_id,n.actor_id);

-- Earlier Pulse digests copied arbitrary titles or bodies and recorded no
-- source IDs. Only replace a body that contains actual mention copy for that
-- recipient or the old producer's exact stock phrase.
UPDATE public.notifications d SET body='Open Activity Center to see current updates.'
WHERE d.event_type='digest.pulse' AND (d.body ILIKE '%mentioned you%' OR EXISTS (
  SELECT FROM public.notifications n WHERE n.user_id=d.user_id AND n.event_type='pulse.user_tagged'
  AND ((n.body<>'' AND d.body=n.body) OR (n.title<>'' AND strpos(d.body,n.title)>0))
));
-- A pending tag dismissal or a legacy opt-out must also retire open screens.
DROP TRIGGER IF EXISTS tag_notice_display_changed ON public.notifications;
CREATE TRIGGER tag_notice_display_changed AFTER UPDATE OF dismissed_at ON public.notifications
FOR EACH ROW WHEN (OLD.dismissed_at IS NULL AND NEW.dismissed_at IS NOT NULL
  AND NEW.event_type IN ('pulse.user_tagged','telegraph.mention','trip.memory_tagged'))
EXECUTE FUNCTION public.advance_tag_display_revision();
COMMIT;
