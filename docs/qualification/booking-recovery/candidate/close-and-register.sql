-- Install as part of the paused candidate. No API role can clear a recovery.
-- Keep the old operation IDs so no later registration can reuse them.
CREATE TABLE public.trail_closed_pairs (
 id uuid PRIMARY KEY, rab uuid NOT NULL UNIQUE, roam uuid NOT NULL UNIQUE,
 version uuid NOT NULL, generation bigint NOT NULL, stop uuid NOT NULL,
 booking uuid NOT NULL, link uuid NOT NULL, previous uuid, reason text NOT NULL,
 enqueued_at timestamptz, closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX trail_closed_position ON public.trail_closed_pairs(version,generation,stop,closed_at DESC);
ALTER TABLE public.trail_closed_pairs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_closed_pairs FROM PUBLIC,anon,authenticated,service_role;

-- Operations already on file when the layer is installed have unknown age.
ALTER TABLE public.rab_owner_operations ADD COLUMN pair_created_at timestamptz;
ALTER TABLE public.rab_owner_operations ALTER COLUMN pair_created_at SET DEFAULT clock_timestamp();

-- A reconciliation is closable only after its native owners have independently
-- proved no effect. This routine grants no refunds, clears no receipts and
-- never turns a held or executing operation into a successful one.
CREATE FUNCTION public.trail_close_unused_pair(target uuid, expected_rab uuid, expected_roam uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $close$
DECLARE x public.trail_mixed_recoveries; a public.rab_owner_operations; b public.rent_buddy_bookings;
 j public.roam_core_jobs; l public.roam_trip_links;
BEGIN
 SELECT * INTO x FROM public.trail_mixed_recoveries WHERE id=target FOR UPDATE NOWAIT;
 IF NOT FOUND THEN
   RETURN EXISTS(SELECT FROM public.trail_closed_pairs WHERE id=target AND rab=expected_rab AND roam=expected_roam);
 END IF;
 IF x.stopped_for IS NULL OR x.status<>'review_required' OR x.lease IS NOT NULL
   OR x.rab IS DISTINCT FROM expected_rab OR x.roam IS DISTINCT FROM expected_roam
   OR x.roam_dispatch_digest IS NOT NULL OR x.roam_dispatch_claim IS NOT NULL THEN RETURN false; END IF;
 SELECT * INTO a FROM public.rab_owner_operations WHERE id=x.rab FOR UPDATE NOWAIT;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=a.booking_id FOR UPDATE NOWAIT;
 SELECT * INTO j FROM public.roam_core_jobs WHERE operation=x.roam FOR UPDATE NOWAIT;
 SELECT * INTO l FROM public.roam_trip_links WHERE id=j.link FOR UPDATE NOWAIT;
 IF (a.state='no_effect' AND a.receipt IS NULL AND a.payer=x.organizer AND a.issuer=x.principal
    AND b.trip_id=x.trip AND b.traveler_id=x.organizer AND b.status='requested' AND b.payment_status::text='not_required'
    AND j.state IN ('needs_review','fenced') AND j.lease IS NULL AND j.receipt IS NULL AND j.principal=x.principal
    AND EXISTS(SELECT FROM public.trip_plan_items i WHERE i.id=l.stop_id AND i.trip_id=x.trip)
    AND l.booker=x.organizer AND l.receipt IS NULL AND l.retired_by_request IS NULL
    AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE previous=x.id)
    AND NOT EXISTS(SELECT FROM public.roam_parties WHERE request_id=l.id)
    AND NOT EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id)
    AND NOT EXISTS(SELECT FROM public.roam_coord_operations WHERE (operation=x.roam OR link=l.id)
       AND (state<>'fenced' OR receipt IS NOT NULL))
    AND NOT EXISTS(SELECT FROM public.rab_owner_operations WHERE booking_id=b.id AND id<>a.id AND state IN ('held','executing','confirmed'))
    AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id)
    AND NOT EXISTS(SELECT FROM public.trail_fare_instructions WHERE trip_id=x.trip AND request_id=x.request AND version_id=x.version)
    AND NOT EXISTS(SELECT FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version AND generation=x.generation AND closed_at IS NULL)
 ) IS NOT TRUE THEN RETURN false; END IF;
 INSERT INTO public.roam_coord_operations(principal,operation,link,review,state)
 VALUES(j.principal,j.operation,j.link,j.review,'fenced') ON CONFLICT(principal,operation) DO NOTHING;
 PERFORM 1 FROM public.roam_coord_operations WHERE principal=j.principal AND operation=j.operation
   AND link=j.link AND review=j.review AND state='fenced' AND receipt IS NULL FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO public.trail_closed_pairs(id,rab,roam,version,generation,stop,booking,link,previous,reason,enqueued_at)
 VALUES(x.id,x.rab,x.roam,x.version,x.generation,x.stop,b.id,l.id,x.previous,x.stopped_for,x.enqueued_at);
 DELETE FROM public.trail_mixed_recoveries WHERE id=x.id;
 RETURN true;
END $close$;
REVOKE ALL ON FUNCTION public.trail_close_unused_pair(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- 4429 still validates the live plan, terms, organizer and both review digests.
-- Reject retired identities and require new native operations on any reopened
-- stop. Returning NULL lets 4429 report its standard conflict to the booker.
CREATE FUNCTION public.trail_require_fresh_pair() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $fresh$
DECLARE old_pair public.trail_closed_pairs;
BEGIN
 IF EXISTS(SELECT FROM public.trail_closed_pairs WHERE id=NEW.id OR rab=NEW.rab OR roam=NEW.roam)
 OR EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE id=NEW.id AND stopped_for IS NOT NULL)
 THEN RETURN NULL; END IF;
 SELECT * INTO old_pair FROM public.trail_closed_pairs
 WHERE version=NEW.version AND generation=NEW.generation AND stop=NEW.stop ORDER BY closed_at DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.previous IS DISTINCT FROM old_pair.previous THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.rab_owner_operations a
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
 JOIN public.roam_core_jobs j ON j.operation=NEW.roam
 JOIN public.roam_delegations d ON d.link=j.link AND d.principal=j.principal AND d.review=j.review
 JOIN public.roam_trip_links l ON l.id=j.link
 JOIN public.trip_plan_items i ON i.id=l.stop_id AND i.trip_id=NEW.trip
 JOIN public.roam_trip_coordinators c ON c.trip=NEW.trip AND c.principal=j.principal
 JOIN public.rab_source_contracts sc ON sc.kind='coordinator' AND sc.subject=NEW.organizer AND sc.principal=NEW.principal
 WHERE a.id=NEW.rab AND a.booking_id=old_pair.booking AND a.state='held' AND a.receipt IS NULL
   AND a.pair_created_at>old_pair.closed_at AND a.issuer=NEW.principal AND a.payer=NEW.organizer
   AND b.status='requested' AND b.trip_id=NEW.trip AND b.traveler_id=NEW.organizer
   AND b.payment_status::text='not_required' AND sc.enabled AND sc.market=b.city AND b.category=ANY(sc.services)
   AND j.link=old_pair.link AND j.principal=NEW.principal AND j.state='queued' AND j.lease IS NULL AND j.receipt IS NULL
   AND j.enqueued_at>old_pair.closed_at AND j.enqueued_at+interval '15 minutes'>clock_timestamp()
   AND a.valid_until>clock_timestamp() AND c.expires_at>clock_timestamp() AND d.approved_until>clock_timestamp()
   AND l.booker=NEW.organizer AND l.receipt IS NULL AND l.retired_by_request IS NULL
   AND l.people<@l.consented
   AND NOT EXISTS(SELECT FROM public.roam_parties WHERE request_id=l.id)
   AND NOT EXISTS(SELECT FROM public.roam_coord_operations WHERE operation=NEW.roam OR (link=l.id AND (state<>'fenced' OR receipt IS NOT NULL)))
   AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id)
 FOR UPDATE OF a,b,j,d,l,i,c,sc NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN NEW;
END $fresh$;
REVOKE ALL ON FUNCTION public.trail_require_fresh_pair() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trail_require_fresh_pair BEFORE INSERT ON public.trail_mixed_recoveries
 FOR EACH ROW EXECUTE FUNCTION public.trail_require_fresh_pair();
