BEGIN;
-- A split amendment under the same immutable request and quote has the same people,
-- route evidence, planning window, membership binding and maximum grant lifetime.
-- Preserve the source of carried planning facts and decisions for later inspection.
ALTER TABLE public.trail_itinerary_contributions
 ADD COLUMN carried_from uuid,
 ADD COLUMN source_revision integer,
 ADD COLUMN carried_attendance boolean NOT NULL DEFAULT false,
 ADD COLUMN carried_payment boolean NOT NULL DEFAULT false,
 ADD COLUMN carry_until bigint,
 ADD FOREIGN KEY (carried_from,person) REFERENCES public.trail_itinerary_contributions(version,person);

CREATE FUNCTION public.trail_carry_split_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE v public.trail_itinerary_versions; prev public.trail_itinerary_versions;
 prior public.trail_itinerary_contributions; q public.trail_itinerary_quotes; r public.trail_itinerary_requests;
 t bigint:=floor(extract(epoch FROM statement_timestamp())); deadline bigint; stop_count integer; relevant_changed boolean;
BEGIN
 SELECT * INTO v FROM public.trail_itinerary_versions WHERE id=NEW.version;
 IF v.previous IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO prev FROM public.trail_itinerary_versions WHERE id=v.previous AND quote=v.quote AND NOT current;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT * INTO q FROM public.trail_itinerary_quotes WHERE id=v.quote AND current;
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=q.request AND active;
 IF r.id IS NULL OR NOT (r.binding ? 'stop_attendees') OR public.trail_request_current(r,t) IS NOT TRUE THEN RETURN NEW; END IF;
 SELECT * INTO prior FROM public.trail_itinerary_contributions WHERE version=prev.id AND person=NEW.person;
 IF prior.facts IS NULL OR prior.calendar IS DISTINCT FROM public.trail_person_calendar(r,NEW.person,prior.facts) THEN RETURN NEW; END IF;
 -- The same group and quote already hold this person's current shared planning facts.
 -- Each permission to spend on a carrier booking stays on its original instruction.
 deadline:=least((r.binding->>'until')::bigint,(r.binding->>'deadline')::bigint,
    (SELECT min((s->>'until')::bigint) FROM jsonb_array_elements(r.binding->'stops') s),
    (SELECT min((l->>'until')::bigint) FROM jsonb_array_elements(q.legs) l),prior.carry_until);
 IF deadline IS NULL OR deadline<=t THEN RETURN NEW; END IF;
 NEW.facts:=prior.facts;
 NEW.calendar:=prior.calendar;
 NEW.carried_from:=prev.id;
 NEW.source_revision:=prior.revision;
 NEW.carry_until:=deadline;
 stop_count:=jsonb_array_length(r.binding->'stops');
 -- Compare every payer's share on a line the person attends, rides, formerly
 -- funded or now funds. Equal personal totals alone cannot preserve consent.
 SELECT EXISTS(SELECT FROM jsonb_array_elements(v.allocations) WITH ORDINALITY a(split,ord)
   WHERE a.split<>prev.allocations->(a.ord::int-1)
   AND ((a.split->>NEW.person::text)::numeric>0 OR (prev.allocations->(a.ord::int-1)->>NEW.person::text)::numeric>0
   OR CASE WHEN ord<=stop_count THEN (r.binding->'stop_attendees'->(ord::int-1)) ? NEW.person::text
      ELSE (q.legs->(ord::int-1-stop_count)->'passengers') ? NEW.person::text END)) INTO relevant_changed;
 IF relevant_changed OR EXISTS(SELECT FROM public.trail_itinerary_contributions x WHERE x.version=prev.id
    AND (x.facts IS NULL OR x.calendar IS DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts))) THEN RETURN NEW; END IF;
 NEW.carried_attendance:=coalesce(prior.attendance_generation=prev.generation,false);
 NEW.carried_payment:=coalesce(prior.payment_generation=prev.generation,false);
 NEW.attendance_generation:=CASE WHEN NEW.carried_attendance THEN v.generation END;
 NEW.payment_generation:=CASE WHEN NEW.carried_payment THEN v.generation END;
 IF (NOT NEW.person=ANY(r.attendees) OR NEW.carried_attendance) AND (NOT NEW.person=ANY(r.payers) OR NEW.carried_payment) THEN
   NEW.approved:=v.generation;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.trail_carry_split_consent() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trail_split_carry BEFORE INSERT ON public.trail_itinerary_contributions
 FOR EACH ROW EXECUTE FUNCTION public.trail_carry_split_consent();
COMMIT;
