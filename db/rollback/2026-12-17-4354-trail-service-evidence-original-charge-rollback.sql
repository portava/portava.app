-- Roll back 4354 (trail_service_evidence keeps the original Buddy charge).
-- Restores the 4283 reader exactly (prosrc 7f4ea140). That reader raises 22P02 for
-- every trip with a mixed recovery, so every funding read, permit and claim on such
-- a trip fails closed again. It is a recovery step, never an operating configuration.
-- Before running it: stop the mixed recovery workers and Trail funding claims and
-- keep them stopped until 4354 (or its replacement) is back. This script changes
-- only the function and the 4354 ledger row. It never rewrites pending recoveries,
-- leases, reservations, bookings, payments, refunds, receipts or other ledger rows.
-- It refuses to replace a definition other than 4354's own result.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE f oid := 'public.trail_service_evidence(uuid,uuid,uuid,bigint,text)'::regprocedure;
  inflight bigint; reserved bigint; held bigint;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=f)
     IS DISTINCT FROM 'e3e8caec4c128f0097418731ff11da614f1ba964232d90d0d1fbb298a4fba5d1' THEN
    RAISE EXCEPTION 'Cannot roll back 4354 over a different trail_service_evidence';
  END IF;
  -- Report what stays pending. Nothing here is changed by the rollback.
  SELECT count(*) INTO inflight FROM public.trail_mixed_recoveries WHERE lease IS NOT NULL;
  SELECT count(*) INTO reserved FROM public.trail_party_funding f2
   WHERE f2.closed_at IS NULL AND EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.trip=f2.trip);
  SELECT count(DISTINCT b.id) INTO held FROM public.trail_mixed_recoveries m
    JOIN public.rab_owner_operations a ON a.id=m.rab JOIN public.rent_buddy_bookings b ON b.id=a.booking_id AND b.trip_id=m.trip
   WHERE b.payment_status::text<>'not_required' AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id);
  RAISE NOTICE '4354 rollback: % leased mixed recoveries, % open Trail reservations on mixed trips, % original bookings without payment detail stay as they are and fail closed (22P02) until 4354 returns', inflight, reserved, held;
END $guard$;
CREATE OR REPLACE FUNCTION public.trail_service_evidence(actor uuid, target uuid, version_id uuid, generation_id bigint, c text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE totals jsonb;
BEGIN
 IF c<>'USD' OR NOT EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE trip=target) THEN RETURN '{"known":"0","selected":"0"}';END IF;
 WITH commitments AS (
 SELECT b.id,a.amount_minor AS price,
 greatest(CASE WHEN a.state IN ('held','executing','confirmed') AND b.status NOT IN ('cancelled','cancelled_by_traveler','cancelled_by_buddy','declined','expired')
   THEN a.amount_minor ELSE 0 END,
 coalesce((SELECT sum(CASE WHEN p.state IN ('creating','awaiting_payment','processing','disputed') THEN p.amount_minor
 ELSE greatest(0,p.amount_captured_minor-p.amount_refunded_minor) END) FROM public.rent_buddy_booking_payments p
 WHERE p.booking_id=b.id AND p.currency=c),CASE WHEN b.payment_status IN ('paid','succeeded','partially_refunded','authorized','pending')
 THEN a.amount_minor ELSE 0 END)) AS owed,
 CASE WHEN m.version=version_id AND m.generation=generation_id AND v.current AND public.trail_mixed_matches(m,jsonb_build_object('binding',r.binding,'attendees',r.attendees),public.trail_mixed_native(m))
 THEN coalesce((v.allocations->(stop.ord::int-1)->>actor::text)::bigint,0) ELSE 0 END AS selected
 FROM public.trail_mixed_recoveries m JOIN public.rab_owner_operations a ON a.id=m.rab AND a.payer=actor
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id AND b.trip_id=m.trip
 JOIN public.trail_itinerary_requests r ON r.id=m.request
 LEFT JOIN public.trail_itinerary_versions v ON v.id=m.version
 LEFT JOIN LATERAL jsonb_array_elements(r.binding->'stops') WITH ORDINALITY stop(s,ord) ON stop.s->>'stop'=m.stop::text
 WHERE m.trip=target), by_booking AS (
 SELECT id,max(owed) owed,max(least(owed,price,selected)) selected FROM commitments GROUP BY id)
 SELECT jsonb_build_object('known',coalesce(sum(owed),0)::text,'selected',coalesce(sum(selected),0)::text) INTO totals FROM by_booking;
 RETURN totals;
END;$function$

;
DO $check$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
       WHERE oid='public.trail_service_evidence(uuid,uuid,uuid,bigint,text)'::regprocedure)
     IS DISTINCT FROM '7f4ea140bd5b266e482fbf8747b556efaf7e141a6a7bfb365ad6e0f678c94f18' THEN
    RAISE EXCEPTION 'Unexpected trail_service_evidence after 4354 rollback';
  END IF;
END $check$;
DELETE FROM public.schema_migration_ledger WHERE filename='4354_trail_service_evidence_original_charge.sql';
COMMIT;
