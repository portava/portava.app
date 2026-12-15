BEGIN;
CREATE TABLE public.rab_slot_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), viewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  digest text NOT NULL, buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL, next_check timestamptz NOT NULL DEFAULT now(), notified_at timestamptz,
  UNIQUE(viewer_id,digest,buddy_id)
);
CREATE INDEX rab_slot_watch_queue ON public.rab_slot_watches(next_check,id) WHERE notified_at IS NULL;
ALTER TABLE public.rab_slot_watches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_slot_watches FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.rab_slot_watches TO service_role;
CREATE FUNCTION public.rab_watch_slot(p_viewer uuid,p_digest text,p_buddy uuid,p_version bigint,p_action text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE inv jsonb; watch uuid;
BEGIN
  IF p_action='cancel' THEN
    DELETE FROM public.rab_slot_watches WHERE viewer_id=p_viewer AND digest=p_digest AND buddy_id=p_buddy RETURNING id INTO watch;
    UPDATE public.notifications SET dismissed_at=now() WHERE id=watch AND user_id=p_viewer;
    RETURN NULL;
  END IF;
  IF p_action='watch' THEN
    inv:=public.rab_read_inventory(p_viewer,p_digest);
    IF inv IS NULL OR (inv->>'sourceVersion')::bigint IS DISTINCT FROM p_version
      OR (inv->'terms'->>'start')::bigint<=extract(epoch FROM now()) OR
      (inv->>'expiresAt')::bigint<=extract(epoch FROM now()) OR (inv->>'issuedAt')::bigint>extract(epoch FROM now())
      THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    INSERT INTO public.rab_slot_watches(viewer_id,digest,buddy_id,starts_at)
      VALUES(p_viewer,p_digest,p_buddy,to_timestamp((inv->'terms'->>'start')::bigint)) ON CONFLICT DO NOTHING;
  ELSIF p_action<>'status' THEN RAISE EXCEPTION 'invalid_action'; END IF;
  SELECT id INTO watch FROM public.rab_slot_watches WHERE viewer_id=p_viewer AND digest=p_digest AND buddy_id=p_buddy AND starts_at>now();
  RETURN watch;
END;
$$;
CREATE FUNCTION public.rab_due_slot_watches() RETURNS SETOF public.rab_slot_watches LANGUAGE sql SET search_path=pg_catalog,public AS $$
  WITH due AS (SELECT id FROM public.rab_slot_watches WHERE starts_at>now() AND next_check<=now() AND notified_at IS NULL
    ORDER BY next_check,id LIMIT 50 FOR UPDATE SKIP LOCKED)
  UPDATE public.rab_slot_watches w SET next_check=now()+interval '1 minute' FROM due WHERE w.id=due.id RETURNING w.*;
$$;
CREATE FUNCTION public.rab_notify_slot(p_watch uuid,p_source bigint,p_provider bigint,p_until bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE w public.rab_slot_watches; inv jsonb; t timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO w FROM public.rab_slot_watches WHERE id=p_watch FOR UPDATE;
  IF NOT FOUND OR w.notified_at IS NOT NULL OR w.starts_at<=t OR to_timestamp(p_until)<=t THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='rent_buddy_enabled' AND enabled IS TRUE) THEN RETURN false; END IF;
  inv:=public.rab_read_inventory(w.viewer_id,w.digest);
  IF inv IS NULL OR (inv->>'sourceVersion')::bigint IS DISTINCT FROM p_source OR (inv->>'expiresAt')::bigint<=extract(epoch FROM t)
    OR NOT EXISTS(SELECT FROM jsonb_array_elements(inv->'candidates') c WHERE c->>'id'=w.buddy_id::text
      AND (c->>'provider_version')::bigint=p_provider AND (c->>'provider_expires')::bigint>extract(epoch FROM t)) THEN RETURN false; END IF;
  INSERT INTO public.notifications(id,user_id,category,event_type,title,body,action_url,source_type,source_id,expires_at)
    VALUES(w.id,w.viewer_id,'rent_buddy','rent_buddy.exact_slot','Check your requested Buddy time',
      'Open the appointment to review current availability and terms.',
      '/(rent-a-buddy)/appointments?alertId='||w.id,'rab_slot_watch',w.id::text,least(w.starts_at,to_timestamp(p_until)));
  UPDATE public.rab_slot_watches SET notified_at=t WHERE id=w.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_watch_slot(uuid,text,uuid,bigint,text),public.rab_due_slot_watches(),
 public.rab_notify_slot(uuid,bigint,bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_watch_slot(uuid,text,uuid,bigint,text),public.rab_due_slot_watches(),
 public.rab_notify_slot(uuid,bigint,bigint,bigint) TO service_role;
COMMIT;
