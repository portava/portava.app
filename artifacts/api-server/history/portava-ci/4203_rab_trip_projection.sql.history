BEGIN;
-- One repairable itinerary projection per logical appointment. The booking
-- transaction records only the desired generation. Trips owns plan mutations.
CREATE TABLE public.rab_trip_projections (
  request_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id),
  offer_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
  trip_id uuid NOT NULL, generation integer NOT NULL, active boolean NOT NULL,
  plan_item_id uuid, pending boolean NOT NULL DEFAULT true, retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text
);
ALTER TABLE public.rab_trip_projections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_trip_projections FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_trip_projections TO service_role;

CREATE FUNCTION public.rab_queue_trip_projection() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE active_now boolean;
BEGIN
  IF NEW.rab_request_id IS NULL OR NEW.trip_id IS NULL OR NEW.status=OLD.status THEN RETURN NULL; END IF;
  active_now:=NEW.status IN ('scheduled','confirmed');
  IF NOT active_now AND (OLD.status NOT IN ('scheduled','confirmed') OR
    NEW.status NOT IN ('cancelled_by_buddy','cancelled_by_traveler','cancelled')) THEN RETURN NULL; END IF;
  INSERT INTO public.rab_trip_projections(request_id,offer_id,trip_id,generation,active)
    VALUES(NEW.rab_request_id,NEW.id,NEW.trip_id,NEW.rab_generation,active_now)
    ON CONFLICT(request_id) DO UPDATE SET offer_id=excluded.offer_id,generation=excluded.generation,
      active=excluded.active,pending=true,retry_at=now(),last_error=NULL
      WHERE public.rab_trip_projections.generation<=excluded.generation;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_queue_trip_projection() FROM PUBLIC;
CREATE TRIGGER rab_queue_trip_projection AFTER UPDATE OF status ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.rab_queue_trip_projection();

CREATE FUNCTION public.rab_repair_trip_projection(p_request uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE link public.rab_trip_projections; b public.rent_buddy_bookings; kind text; payload jsonb; outcome jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN 'owner_disabled'; END IF;
  SELECT * INTO link FROM public.rab_trip_projections WHERE pending AND retry_at<=now()
    AND (p_request IS NULL OR request_id=p_request) ORDER BY retry_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=link.offer_id;
  IF link.plan_item_id IS NULL AND NOT link.active THEN
    UPDATE public.rab_trip_projections SET pending=false WHERE request_id=link.request_id;
    RETURN 'released_before_projection';
  END IF;
  IF link.plan_item_id IS NULL THEN
    kind:='ADD_PLAN';
    payload:=jsonb_build_object('title','Buddy appointment','category','activity','status','confirmed',
      'source_type','rent_buddy','source_id',link.request_id,'privacy_scope','private','visibility','members',
      'location_is_private',true,'day_date',b.booking_date,'starts_at',b.rab_starts_at,
      'ends_at',b.rab_starts_at+b.duration_h*interval '1 hour','lock_type','fixed');
  ELSE
    kind:='UPDATE_PLAN';
    payload:=jsonb_build_object('item_id',link.plan_item_id,'patch',jsonb_build_object(
      'title',CASE WHEN link.active THEN 'Buddy appointment' WHEN b.status='cancelled_by_buddy' THEN 'Buddy replacement needed' ELSE 'Buddy appointment cancelled' END,
      'status',CASE WHEN link.active THEN 'confirmed' WHEN b.status='cancelled_by_buddy' THEN 'tentative' ELSE 'cancelled' END,
      'day_date',CASE WHEN link.active THEN b.booking_date END,'starts_at',CASE WHEN link.active THEN b.rab_starts_at END,
      'ends_at',CASE WHEN link.active THEN b.rab_starts_at+b.duration_h*interval '1 hour' END,
      'lock_type',CASE WHEN link.active THEN 'fixed' ELSE 'flexible' END));
  END IF;
  BEGIN
    outcome:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'type',kind,'trip_id',link.trip_id,
      'actor_role','user','actor_user_id',b.traveler_id,'idempotency_key','rab/'||link.request_id||'/'||link.generation||'/'||link.active,
      'payload',payload));
    IF NOT coalesce((outcome->>'ok')::boolean,false) OR nullif(outcome->'result'->>'id','') IS NULL THEN
      RAISE EXCEPTION 'Trip owner refused projection: %',coalesce(outcome->>'reason','missing receipt');
    END IF;
    UPDATE public.rab_trip_projections SET plan_item_id=(outcome->'result'->>'id')::uuid,pending=false,last_error=NULL
      WHERE request_id=link.request_id;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.rab_trip_projections SET last_error=SQLSTATE,retry_at=now()+interval '1 minute' WHERE request_id=link.request_id;
    RETURN 'retry';
  END;
  RETURN 'applied';
END;
$$;
REVOKE ALL ON FUNCTION public.rab_repair_trip_projection(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_repair_trip_projection(uuid) TO service_role;
COMMIT;
