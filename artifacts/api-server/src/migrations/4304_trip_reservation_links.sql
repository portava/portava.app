BEGIN;
-- A link grants a destination trip access to the reviewed schedule only. The booking,
-- history, fare and capacity remain owned by the single original reservation.
CREATE TABLE public.trip_reservation_links (
 trip uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
 reservation uuid NOT NULL REFERENCES public.trip_reservations(id) ON DELETE CASCADE,
 note text NOT NULL DEFAULT '' CHECK(length(note)<=1000), PRIMARY KEY(trip,reservation)
);
CREATE INDEX trip_linked_reservation_idx ON public.trip_reservation_links(reservation);
ALTER TABLE public.trip_reservation_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_reservation_links FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.trip_reservation_participant(person uuid,target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT coalesce(m.status,'accepted')='accepted' AND m.role IN ('owner','co_host','member','viewer')
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only' FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=person),
 EXISTS(SELECT FROM public.trips t WHERE t.id=target AND t.owner_id=person))
$$;

-- A shared locator may contain several segments. Two explicit, different
-- occurrence references are independent. An unknown segment needs review.
CREATE FUNCTION public.trip_reservation_may_overlap(a public.trip_reservations,b public.trip_reservations)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
 SELECT a.user_id=b.user_id AND nullif(a.confirmation_ref,'')=b.confirmation_ref
 AND (nullif(a.extraction->>'occurrenceRef','')=b.extraction->>'occurrenceRef'
 OR (a.type=b.type AND (nullif(a.extraction->>'occurrenceRef','') IS NULL OR nullif(b.extraction->>'occurrenceRef','') IS NULL)));
$$;
CREATE FUNCTION public.trip_guard_linked_import() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF nullif(NEW.confirmation_ref,'') IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.trip_id::text||NEW.user_id::text,4123));
 IF EXISTS(SELECT FROM public.trip_reservation_links l JOIN public.trip_reservations b ON b.id=l.reservation
 WHERE l.trip=NEW.trip_id AND b.id<>NEW.id AND b.status<>'cancelled' AND public.trip_reservation_participant(NEW.user_id,b.trip_id)
 AND public.trip_reservation_may_overlap(NEW,b)) THEN RAISE EXCEPTION 'review_original_linked_reservation' USING ERRCODE='P4127'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trip_guard_linked_import BEFORE INSERT OR UPDATE OF confirmation_ref,extraction,type ON public.trip_reservations
 FOR EACH ROW EXECUTE FUNCTION public.trip_guard_linked_import();
REVOKE ALL ON FUNCTION public.trip_guard_linked_import(),public.trip_reservation_may_overlap(public.trip_reservations,public.trip_reservations) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.trip_reservation_links_for(actor uuid,target uuid,item uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.trip_reservations; dest uuid:=(p->>'trip')::uuid;
BEGIN
 IF NOT public.trip_reservation_participant(actor,target) THEN RETURN '{"error":"forbidden"}'; END IF;
 IF item IS NULL THEN
  RETURN jsonb_build_object('links',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'title',b.title,'type',b.type,
   'status',b.status,'start',b.starts_at,'end',b.ends_at,'note',l.note) ORDER BY b.starts_at,b.id)
   FROM public.trip_reservation_links l JOIN public.trip_reservations b ON b.id=l.reservation
   WHERE l.trip=target AND public.trip_reservation_participant(b.user_id,b.trip_id)
   AND public.trip_reservation_participant(b.user_id,target)),'[]'::jsonb));
 END IF;
 SELECT * INTO r FROM public.trip_reservations WHERE id=item AND trip_id=target AND user_id=actor FOR SHARE;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 IF dest IS NOT NULL THEN
  IF dest=target THEN RETURN '{"error":"conflict"}'; END IF;
  IF p->>'action'='unlink' THEN DELETE FROM public.trip_reservation_links WHERE trip=dest AND reservation=item;
  ELSIF p->>'action'='link' AND r.status='confirmed' AND public.trip_reservation_participant(actor,dest)
   AND r.version=(p->>'version')::bigint THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(dest::text||actor::text,4123));
   IF EXISTS(SELECT FROM public.trip_reservations b WHERE b.trip_id=dest AND b.status<>'cancelled' AND public.trip_reservation_may_overlap(r,b))
    OR EXISTS(SELECT FROM public.trip_reservation_links l JOIN public.trip_reservations b ON b.id=l.reservation
      WHERE l.trip=dest AND b.id<>item AND b.status<>'cancelled' AND public.trip_reservation_may_overlap(r,b)) THEN RETURN '{"error":"conflict"}'; END IF;
   INSERT INTO public.trip_reservation_links(trip,reservation,note) VALUES(dest,item,coalesce(p->>'note',''))
   ON CONFLICT(trip,reservation) DO UPDATE SET note=coalesce(p->>'note',trip_reservation_links.note);
  ELSE RETURN '{"error":"conflict"}'; END IF;
 END IF;
 RETURN jsonb_build_object('trips',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'title',t.title,'linked',l.trip IS NOT NULL,'note',l.note)
  ORDER BY t.title,t.id) FROM public.trips t LEFT JOIN public.trip_reservation_links l ON l.trip=t.id AND l.reservation=item
  WHERE t.id<>target AND (t.owner_id=actor OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor))
  AND public.trip_reservation_participant(actor,t.id)),'[]'::jsonb));
END $$;

-- Extend the existing calendar owner with the same reservation id in each trip.
-- A changed reservation invalidates its prior place/time review until reviewed again.
ALTER FUNCTION public.trip_group_calendar_entries(uuid,uuid,bigint,bigint,uuid[]) RENAME TO trip_group_calendar_before_links;
CREATE FUNCTION public.trip_group_calendar_entries(target uuid,person uuid,lo bigint,hi bigint,excluded uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH base AS (SELECT public.trip_group_calendar_before_links(target,person,lo,hi,excluded) v), linked AS (
 SELECT r.id,r.starts_at,r.ends_at,d.origin,d.destination,d.mode,
  coalesce(d.mode='lodging' OR (d.mode='timed' AND r.starts_at<r.ends_at
  AND public.trip_calendar_public_place(d.origin) AND public.trip_calendar_public_place(d.destination)),false) AS valid
 FROM public.trip_reservation_links l JOIN public.trip_reservations r ON l.reservation=r.id
 LEFT JOIN public.trip_reservation_calendar_reviews d ON d.reservation=r.id AND d.revision=r.version AND d.owner_id=person
 WHERE l.trip=target AND r.user_id=person AND r.status='confirmed' AND public.trip_reservation_participant(person,r.trip_id)
 AND public.trip_reservation_participant(person,target)
 AND (r.starts_at IS NULL OR r.starts_at<to_timestamp(hi)) AND (r.ends_at IS NULL OR r.ends_at>to_timestamp(lo)))
 SELECT v||jsonb_build_object('complete',(v->>'complete')::boolean AND NOT EXISTS(SELECT FROM linked WHERE NOT valid),
  'commitments',(v->'commitments')||coalesce((SELECT jsonb_agg(jsonb_build_object('id','reservation:'||id,'place',origin,'end_place',destination,
  'start',floor(extract(epoch FROM starts_at))::bigint,'end',ceil(extract(epoch FROM ends_at))::bigint) ORDER BY id)
  FROM linked WHERE valid AND mode='timed'),'[]'::jsonb)) FROM base
$$;
REVOKE ALL ON FUNCTION public.trip_reservation_participant(uuid,uuid),public.trip_group_calendar_entries(uuid,uuid,bigint,bigint,uuid[]),
 public.trip_reservation_links_for(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trip_reservation_links_for(uuid,uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.trip_reservation_calendar_review(actor uuid,target uuid,item uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.trip_reservations; mode text:=p->>'mode'; start_place uuid:=(p->>'origin')::uuid; end_place uuid:=(p->>'destination')::uuid;
BEGIN
 SELECT * INTO r FROM public.trip_reservations WHERE id=item AND trip_id=target AND user_id=actor AND status='confirmed' FOR SHARE;
 IF NOT FOUND OR NOT public.trip_reservation_participant(actor,target) THEN RETURN '{"error":"forbidden"}';END IF;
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
COMMIT;
