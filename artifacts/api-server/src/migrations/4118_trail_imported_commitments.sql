BEGIN;
CREATE TABLE public.trip_reservation_calendar_reviews(
 reservation uuid PRIMARY KEY REFERENCES public.trip_reservations(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL,revision bigint NOT NULL,mode text NOT NULL CHECK(mode IN ('timed','lodging')),
 origin uuid REFERENCES public.places(id),destination uuid REFERENCES public.places(id),
 CHECK((mode='timed' AND origin IS NOT NULL AND destination IS NOT NULL) OR (mode='lodging' AND origin IS NULL AND destination IS NULL))
);
ALTER TABLE public.trip_reservation_calendar_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_reservation_calendar_reviews FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trip_calendar_public_place(pid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.places pl WHERE pl.id=pid AND pl.status='active' AND pl.merged_into_place_id IS NULL
 AND public.canonical_place_is_visible(pl.id) AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=pl.id AND g.sensitivity_level IS DISTINCT FROM 'public'));
$$;
CREATE FUNCTION public.trip_reservation_calendar_review(actor uuid,target uuid,item uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.trip_reservations; mode text:=p->>'mode'; start_place uuid:=(p->>'origin')::uuid; end_place uuid:=(p->>'destination')::uuid;
BEGIN
 SELECT * INTO r FROM public.trip_reservations WHERE id=item AND trip_id=target AND user_id=actor AND status='confirmed' FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN '{"error":"forbidden"}';END IF;
 IF mode IS NOT NULL THEN
  IF r.version IS DISTINCT FROM (p->>'version')::bigint OR mode NOT IN ('timed','lodging','withdraw') OR
   (mode='lodging' AND r.type<>'stay') OR (mode='timed' AND (r.starts_at IS NULL OR r.ends_at IS NULL OR r.starts_at>=r.ends_at OR
   NOT public.trip_calendar_public_place(start_place) OR NOT public.trip_calendar_public_place(end_place))) THEN RETURN '{"error":"conflict"}'; END IF;
  IF mode='withdraw' THEN DELETE FROM public.trip_reservation_calendar_reviews WHERE reservation=item AND owner_id=actor;
  ELSE INSERT INTO public.trip_reservation_calendar_reviews VALUES(item,actor,r.version,mode,start_place,end_place)
   ON CONFLICT(reservation) DO UPDATE SET owner_id=excluded.owner_id,revision=excluded.revision,mode=excluded.mode,origin=excluded.origin,destination=excluded.destination;
  END IF;
 END IF;
 RETURN jsonb_build_object('version',r.version,'mode',(SELECT v.mode FROM public.trip_reservation_calendar_reviews v WHERE v.reservation=item AND v.revision=r.version),
 'places',coalesce((SELECT jsonb_agg(to_jsonb(choice)) FROM (SELECT pl.id,pl.name,pl.city FROM public.places pl
 WHERE length(trim(p->>'search')) BETWEEN 2 AND 100 AND strpos(lower(pl.name),lower(trim(p->>'search')))>0 AND public.trip_calendar_public_place(pl.id)
 ORDER BY pl.name,pl.id LIMIT 30) choice),'[]'));
END; $$;
REVOKE ALL ON FUNCTION public.trip_calendar_public_place(uuid),public.trip_reservation_calendar_review(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trip_reservation_calendar_review(uuid,uuid,uuid,jsonb) TO service_role;
ALTER FUNCTION public.trip_group_calendar_entries(uuid,uuid,bigint,bigint,uuid[]) RENAME TO trip_group_plan_calendar_entries;
CREATE FUNCTION public.trip_group_calendar_entries(target uuid,person uuid,lo bigint,hi bigint,excluded uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH base AS (SELECT public.trip_group_plan_calendar_entries(target,person,lo,hi,excluded || ARRAY(
  SELECT i.id FROM public.trip_plan_items i JOIN public.trip_reservations r ON i.source_type='manual' AND i.source_id=r.id::text AND i.trip_id=r.trip_id
  JOIN public.trip_reservation_calendar_reviews d ON d.reservation=r.id AND d.owner_id=person AND d.revision=r.version
  WHERE r.user_id=person AND r.trip_id=target AND r.status='confirmed' AND i.creator_id=person
    AND (d.mode='lodging' OR (public.trip_calendar_public_place(d.origin) AND public.trip_calendar_public_place(d.destination))))) v),
 imports AS (
  SELECT r.id,r.type,r.starts_at,r.ends_at,coalesce(d.origin,p.place_id) AS place_id,d.destination,d.mode,p.id AS plan,
    (r.starts_at=p.starts_at AND r.ends_at=p.ends_at) AS synchronized
  FROM public.trip_reservations r
  LEFT JOIN public.trip_reservation_calendar_reviews d ON d.reservation=r.id AND d.owner_id=person AND d.revision=r.version
   AND (d.mode='lodging' OR (public.trip_calendar_public_place(d.origin) AND public.trip_calendar_public_place(d.destination)))
  LEFT JOIN LATERAL (
   SELECT i.id,i.place_id,i.starts_at,i.ends_at,count(*) OVER () AS matches
   FROM public.trip_plan_items i WHERE i.trip_id=r.trip_id AND i.source_type='manual' AND i.source_id=r.id::text
   AND i.creator_id=r.user_id AND i.removed_at IS NULL AND coalesce(i.status,'') NOT IN ('cancelled','canceled')
   ORDER BY i.id LIMIT 1
  ) p ON p.matches=1
  WHERE r.trip_id=target AND r.user_id=person AND r.status='confirmed'
    AND (r.starts_at IS NULL OR r.starts_at<to_timestamp(hi))
    AND (r.ends_at IS NULL OR r.ends_at>to_timestamp(lo))
 ), resolved AS (
  SELECT *,mode='lodging' OR (starts_at<ends_at AND (mode='timed' OR (type IN ('activity','other') AND synchronized AND place_id IS NOT NULL))) AS known
  FROM imports
 )
 SELECT v || jsonb_build_object('complete',(v->>'complete')::boolean AND NOT EXISTS(SELECT FROM resolved WHERE known IS NOT TRUE),
  'commitments', (v->'commitments') || coalesce((SELECT jsonb_agg(jsonb_build_object('id','reservation:'||r.id,
  'place',r.place_id,'start',floor(extract(epoch FROM r.starts_at))::bigint,'end',ceil(extract(epoch FROM r.ends_at))::bigint) || CASE WHEN r.destination IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('end_place',r.destination) END
  ORDER BY r.id) FROM resolved r WHERE r.known AND r.mode IS DISTINCT FROM 'lodging' AND NOT EXISTS(SELECT FROM jsonb_array_elements(v->'commitments') j
  WHERE j->>'id'='trip:'||r.plan)), '[]'::jsonb))
 FROM base;
$$;
REVOKE ALL ON FUNCTION public.trip_group_calendar_entries(uuid,uuid,bigint,bigint,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
