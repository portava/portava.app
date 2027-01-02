-- 4354. Keep the original Buddy charge in the payer's Trail funding during a
-- replacement. (PROVISIONAL NUMBER: Codex owns numbering. Payments owner.)
--
-- trail_service_evidence (4281, redefined by 4283) counts each payer's original
-- Buddy bookings in a mixed recovery. The 4283 body compares the enum column
-- rent_buddy_bookings.payment_status with 'paid','succeeded','partially_refunded',
-- which are not labels of rent_buddy_payment_status, so it raises 22P02 for any
-- trip with a mixed recovery. Casting the label to text (the lab-only proposal)
-- removes the error but then reads a captured or partially refunded charge with
-- no payment row as owing nothing once the Buddy cancels: the original charge
-- disappears from the payer's exposure and a replacement can be funded twice.
--
-- What writes the facts (traced at bee745ba6):
--   * rent_buddy_booking_payments is written first: checkout inserts the
--     'creating' row before it calls the provider (checkout.ts insertPayment,
--     then createPaymentIntent); the webhook writes captured/refunded amounts
--     from the provider's snapshot; a refund only reduces the row when the
--     provider confirms it.
--   * payment_status is a projection of those rows written afterwards
--     (checkout 'pending'/'failed', webhook bookingStatusFor, refunds 'failed').
--     It can lag the row; it never leads it, and no writer sets 'authorized'.
--     Only 'full_in_app' bookings are charged in the app; every other booking
--     keeps the default 'not_required' and has no payment row.
--   * booking payments are USD only (total_usd); a mixed recovery is USD only
--     (trail_mixed_native, rab_owner_reserve).
--
-- Rules applied, per original booking of this payer on this trip, counted once:
--   1. The payment rows are the record of money. The label never supplies an
--      amount.
--   2. Settled rows count exactly: captured less confirmed refunds.
--   3. Unsettled rows count their full amount, as before: an open checkout
--      (creating/awaiting_payment/processing), an open dispute, or an intent
--      whose cancellation is still owed (provider_cancel_owed).
--   4. A booking still held or confirmed by its operation and not cancelled
--      counts its reviewed price as before. The larger of service and money
--      counts, so one charge for one active service is counted once.
--   5. A service cancellation releases no money. Only payment rows can.
--   6. When the amount cannot be established the booking is not counted as
--      released: it is listed under "reconcile" and funding stays blocked.
--      That is a label other than 'not_required' with no payment row
--      (payment_detail_missing), a payment row in another currency
--      (payment_currency_differs), or, once 4344 is installed, a dispute held
--      for a person (dispute_held). Only its established service part (rule 4)
--      is in "known"; nothing is inferred from the label.
--
-- Output. Unchanged {"known","selected"} whenever every booking is established,
-- so the 4281/4305 claim's stale comparison and existing callers see the same
-- value. Otherwise a third key "reconcile": [{booking, reason}] sorted by booking.
-- A Payments service that predates this file parses only known/selected, so its
-- claim then differs from the installed evidence and trail_claim_funded_fare
-- answers "stale": blocked. The matching service change refuses before the claim
-- and marks the funding snapshot incomplete ('service_unreconciled').
--
-- Unchanged: signature, owner, ACL (service_role only), SECURITY DEFINER,
-- STABLE, search_path, the payer (a.payer = actor) and currency (USD) scope,
-- the selected-credit rule, and every row it reads. It writes nothing.
-- Apply after 4353 (it calls trail_mixed_native for the selected credit).
-- Rollback (drained): scripts/rollback/4354_trail_service_evidence_original_charge.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $pre$
DECLARE installed text;
BEGIN
  SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') INTO installed FROM pg_proc
   WHERE oid=to_regprocedure('public.trail_service_evidence(uuid,uuid,uuid,bigint,text)');
  -- 7f4ea140: the 4283 end state (unchanged through 4352).
  -- c20fcee8: the lab-only text-cast proposal; it was never shipped.
  -- e3e8caec: this file's own result, so a second apply is a no-op.
  IF installed IS NULL OR installed NOT IN (
      '7f4ea140bd5b266e482fbf8747b556efaf7e141a6a7bfb365ad6e0f678c94f18',
      'c20fcee80788b67c86f256fda9b27e1e96878772cddfac0616b283709e95e53c',
      'e3e8caec4c128f0097418731ff11da614f1ba964232d90d0d1fbb298a4fba5d1') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4354): trail_service_evidence is not a definition this file replaces (prosrc sha256 %); regenerate it from the installed body', coalesce(installed,'missing');
  END IF;
END $pre$;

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
 -- One row per recovery of this payer on this trip. Several can name one booking.
 SELECT b.id,b.payment_status::text AS label,a.amount_minor AS price,
 CASE WHEN a.state IN ('held','executing','confirmed') AND b.status::text NOT IN ('cancelled','cancelled_by_traveler','cancelled_by_buddy','declined','expired')
   THEN a.amount_minor ELSE 0 END AS service,
 CASE WHEN m.version=version_id AND m.generation=generation_id AND v.current AND public.trail_mixed_matches(m,jsonb_build_object('binding',r.binding,'attendees',r.attendees),public.trail_mixed_native(m))
 THEN coalesce((v.allocations->(stop.ord::int-1)->>actor::text)::bigint,0) ELSE 0 END AS selected
 FROM public.trail_mixed_recoveries m JOIN public.rab_owner_operations a ON a.id=m.rab AND a.payer=actor
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id AND b.trip_id=m.trip
 JOIN public.trail_itinerary_requests r ON r.id=m.request
 LEFT JOIN public.trail_itinerary_versions v ON v.id=m.version
 LEFT JOIN LATERAL jsonb_array_elements(r.binding->'stops') WITH ORDINALITY stop(s,ord) ON stop.s->>'stop'=m.stop::text
 WHERE m.trip=target), money AS (
 -- Every payment attempt of each booking, once. The label is not money.
 SELECT k.id,count(p.id) AS attempts,count(p.id) FILTER (WHERE p.currency<>c) AS other_currency,
 coalesce(sum(CASE WHEN p.currency<>c THEN 0
   WHEN p.state IN ('creating','awaiting_payment','processing','disputed') OR p.provider_cancel_owed THEN p.amount_minor
   ELSE greatest(0,p.amount_captured_minor-p.amount_refunded_minor) END),0) AS held,
 -- 4344 adds rent_buddy_booking_payments.disputes; read it by name only if present.
 coalesce(bool_or(EXISTS(SELECT FROM jsonb_each(CASE WHEN jsonb_typeof(to_jsonb(p)->'disputes')='object'
   THEN to_jsonb(p)->'disputes' ELSE '{}'::jsonb END) d(ref,e) WHERE jsonb_typeof(e->'reconcile')='object')),false) AS dispute_held
 FROM (SELECT DISTINCT id,label FROM commitments) k LEFT JOIN public.rent_buddy_booking_payments p ON p.booking_id=k.id
 GROUP BY k.id,k.label), judged AS (
 SELECT y.id,y.held,CASE WHEN y.attempts=0 AND k.label<>'not_required' THEN 'payment_detail_missing'
   WHEN y.other_currency>0 THEN 'payment_currency_differs' WHEN y.dispute_held THEN 'dispute_held' END AS reason
 FROM money y JOIN (SELECT DISTINCT id,label FROM commitments) k ON k.id=y.id), by_booking AS (
 SELECT x.id,j.reason,CASE WHEN j.reason IS NULL THEN greatest(max(x.service),j.held) ELSE max(x.service) END AS owed
 FROM commitments x JOIN judged j ON j.id=x.id GROUP BY x.id,j.reason,j.held), credited AS (
 SELECT o.id,o.reason,o.owed,max(least(o.owed,x.price,x.selected)) AS selected
 FROM by_booking o JOIN commitments x ON x.id=o.id GROUP BY o.id,o.reason,o.owed)
 SELECT jsonb_build_object('known',coalesce(sum(owed),0)::text,'selected',coalesce(sum(selected),0)::text)
   ||CASE WHEN bool_or(reason IS NOT NULL) THEN jsonb_build_object('reconcile',
     jsonb_agg(jsonb_build_object('booking',id,'reason',reason) ORDER BY id) FILTER (WHERE reason IS NOT NULL)) ELSE '{}'::jsonb END
 INTO totals FROM credited;
 RETURN totals;
END;$function$;

DO $post$
DECLARE f oid := to_regprocedure('public.trail_service_evidence(uuid,uuid,uuid,bigint,text)');
BEGIN
  IF f IS NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4354): trail_service_evidence is missing'; END IF;
  IF EXISTS (SELECT FROM pg_proc WHERE oid=f AND (prosrc ~ 'b\.payment_status\s+(NOT\s+)?IN\s*\(' OR prosrc ~ 'b\.status\s+(NOT\s+)?IN\s*\(')) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4354): trail_service_evidence compares a booking enum with literal labels';
  END IF;
  -- A text comparison with a label the enum lacks would never match: keep every literal real.
  IF EXISTS (SELECT FROM unnest(ARRAY['cancelled','cancelled_by_traveler','cancelled_by_buddy','declined','expired']) l
             WHERE l NOT IN (SELECT enumlabel FROM pg_enum WHERE enumtypid='public.rent_buddy_booking_status'::regtype))
     OR NOT EXISTS (SELECT FROM pg_enum WHERE enumtypid='public.rent_buddy_payment_status'::regtype AND enumlabel='not_required') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4354): a booking label read by trail_service_evidence is not an enum label';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=f AND prosecdef AND provolatile='s'
                 AND proconfig=ARRAY['search_path=pg_catalog, public']) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4354): trail_service_evidence lost SECURITY DEFINER, STABLE or its search_path';
  END IF;
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
     OR NOT has_function_privilege('service_role',f,'EXECUTE')
     OR EXISTS (SELECT FROM pg_proc, aclexplode(proacl) x WHERE oid=f AND x.grantee=0) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4354): trail_service_evidence grants changed';
  END IF;
END $post$;
COMMIT;
