BEGIN;
-- A private pointer only. No meeting snapshot, membership or stored confirmation.
-- Rollback retains pointers so a later reinstall can recover existing saves.
CREATE TABLE IF NOT EXISTS public.roam_calendar_links (
  viewer uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  outing_id uuid NOT NULL REFERENCES public.roam_occurrences(id) ON DELETE CASCADE,
  PRIMARY KEY(viewer,outing_id)
);
CREATE INDEX IF NOT EXISTS roam_calendar_outing ON public.roam_calendar_links(outing_id);
ALTER TABLE public.roam_calendar_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_calendar_links FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_calendar(actor uuid,op text,outing uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz; entries jsonb;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled)
 THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='remove' AND outing IS NOT NULL THEN
   DELETE FROM public.roam_calendar_links WHERE viewer=actor AND outing_id=outing;
   RETURN '{"linked":false}';
 ELSIF op='save' AND outing IS NOT NULL THEN
   PERFORM 1 FROM public.roam_occurrences o WHERE o.id=outing AND public.roam_can_view(o,actor) FOR SHARE;
   IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
   INSERT INTO public.roam_calendar_links(viewer,outing_id) VALUES(actor,outing) ON CONFLICT DO NOTHING;
   RETURN '{"linked":true}';
 ELSIF op IS DISTINCT FROM 'list' OR outing IS NOT NULL THEN RETURN '{"error":"invalid_action"}';
 END IF;
 t:=clock_timestamp();
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',o.id,'meeting',o.meeting,'startsAt',o.starts_at,'endsAt',o.ends_at,
   'status',CASE WHEN NOT o.active OR t>=o.ends_at THEN 'ended'
     WHEN t<o.starts_at THEN 'upcoming' WHEN o.started THEN 'happening' ELSE 'awaiting_host' END,
   'checkpoint',o.checkpoint,'acceptedCheckpoint',p.checkpoint,'party',p.party,
   'membership',v.state,'confirmed',coalesce(v.state IN ('approved','checked_in'),false),
   'needsReconfirm',coalesce(v.state='reconfirm',false)
 ) ORDER BY o.starts_at,o.id),'[]'::jsonb) INTO entries
 FROM public.roam_calendar_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
 LEFT JOIN public.roam_parties p ON p.outing_id=o.id AND p.booker_id=l.viewer
 CROSS JOIN LATERAL (SELECT CASE WHEN p.booker_id IS NOT NULL THEN
   public.roam_party_view(p,o,t)->>'state' END AS state) v
 WHERE l.viewer=actor AND public.roam_can_view(o,actor);
 RETURN jsonb_build_object('items',entries);
END $$;
REVOKE ALL ON FUNCTION public.roam_calendar(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_calendar(uuid,text,uuid) TO service_role;
COMMIT;
