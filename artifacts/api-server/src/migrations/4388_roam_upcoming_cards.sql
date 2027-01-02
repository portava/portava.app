BEGIN;
-- Keep the started-only city ranking intact. A scheduled city card expires
-- at start and cannot claim the late-admission or assistance window.
ALTER TABLE public.roam_reviewed_cards ADD COLUMN upcoming boolean NOT NULL DEFAULT false
  CHECK (NOT upcoming OR (lane='city' AND grant_id IS NULL));

CREATE FUNCTION public.roam_upcoming_panel(actor uuid,city_key text,qty integer,place_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=clock_timestamp(); cards jsonb;
BEGIN
 IF actor IS NULL OR qty IS NULL OR qty<1 OR nullif(btrim(city_key),'') IS NULL THEN RETURN '{"error":"invalid_selection"}'; END IF;
 DELETE FROM public.roam_reviewed_cards WHERE token IN
   (SELECT token FROM public.roam_reviewed_cards WHERE used_key IS NULL AND expires_at<=t ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED);
 WITH eligible AS MATERIALIZED (
   SELECT o.id,o.checkpoint,o.venue,v.city,v.name,o.starts_at,o.ends_at,o.meeting,o.meet_until,o.activity,
     least(o.starts_at,o.request_until,o.meet_until,o.ends_at) AS cutoff,w.remaining
   FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue
   CROSS JOIN LATERAL public.roam_panel_window(o,t) w
   WHERE o.published AND o.moment_id IS NULL AND o.active AND o.admissions_open AND NOT o.started
     AND t<least(o.starts_at,o.request_until,o.meet_until,o.ends_at)
     AND w.grant_id IS NULL AND qty<=o.capacity AND (qty<=w.remaining OR o.waitlist_enabled)
     AND lower(v.city)=lower(btrim(city_key)) AND (place_key IS NULL OR v.id=place_key)
     AND o.host_id<>actor AND NOT actor=ANY(o.cohosts) AND public.roam_can_view(o,actor)
     AND NOT EXISTS(SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts'])
     AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
       (p.state IN ('approved','checked_in') OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>t)))
   ORDER BY o.starts_at,o.id LIMIT 2
 ), issued AS (
   INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane,upcoming)
   SELECT id,actor,qty,checkpoint,venue,city,cutoff,'city',true FROM eligible RETURNING token,outing_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'card',i.token,'party',qty,'checkpoint',e.checkpoint,
   'meeting',e.meeting,'meetUntil',e.meet_until,'requestUntil',e.cutoff,'venue',e.venue,'place',e.name,'city',e.city,
   'remaining',e.remaining,'startsAt',e.starts_at,'endsAt',e.ends_at,'activity',e.activity,
   'upcoming',true,'waitlist',qty>e.remaining) ORDER BY e.starts_at,e.id),'[]'::jsonb)
 INTO cards FROM eligible e JOIN issued i ON i.outing_id=e.id;
 RETURN jsonb_build_object('cards',cards);
END $$;
REVOKE ALL ON FUNCTION public.roam_upcoming_panel(uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_upcoming_panel(uuid,text,integer,uuid) TO service_role;

DO $guard$
DECLARE owner_oid oid:='public.roam_consume_review(public.roam_occurrences,uuid,jsonb,uuid,timestamptz)'::regprocedure;
BEGIN
 IF (SELECT prosrc FROM pg_proc WHERE oid=owner_oid) IS DISTINCT FROM $prior$
BEGIN
 UPDATE public.roam_reviewed_cards c SET used_key=action_key FROM public.places v WHERE c.token=(cmd->>'card')::uuid
 AND c.outing_id=o.id AND c.viewer=actor AND c.party=(cmd->>'party')::int AND c.checkpoint=o.checkpoint
 AND c.venue=o.venue AND v.id=o.venue AND c.city=v.city AND c.expires_at>t AND c.used_key IS NULL
 AND (c.lane IN ('trip','assisted') OR (c.lane IN ('city','final') AND o.started AND o.starts_at<=t));
 RETURN FOUND;
END $prior$ THEN
   RAISE EXCEPTION '4388 requires the reviewed card consumer. Inspect intervening changes';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.roam_consume_review(o public.roam_occurrences,actor uuid,cmd jsonb,action_key uuid,t timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.roam_reviewed_cards c SET used_key=action_key FROM public.places v WHERE c.token=(cmd->>'card')::uuid
 AND c.outing_id=o.id AND c.viewer=actor AND c.party=(cmd->>'party')::int AND c.checkpoint=o.checkpoint
 AND c.venue=o.venue AND v.id=o.venue AND c.city=v.city AND c.expires_at>t AND c.used_key IS NULL
 AND (c.lane IN ('trip','assisted') OR (NOT c.upcoming AND c.lane IN ('city','final') AND o.started AND o.starts_at<=t)
   OR (c.upcoming AND NOT o.started AND t<o.starts_at AND o.published AND public.roam_can_view(o,actor)
     AND NOT EXISTS (SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts'])
     AND NOT EXISTS (SELECT FROM public.roam_panel_window(o,t) w WHERE w.grant_id IS NOT NULL)));
 RETURN FOUND;
END $$;
COMMIT;
