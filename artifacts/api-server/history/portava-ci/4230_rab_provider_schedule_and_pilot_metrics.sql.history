BEGIN;
CREATE FUNCTION public.rab_schedule_gaps(p_buddy uuid) RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH slots AS (
 SELECT DISTINCT a.date,s.block,r.zone,(a.date+s.begins) AT TIME ZONE r.zone begins,
  (a.date+s.ends+CASE WHEN s.ends<s.begins THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE r.zone ends
 FROM public.rent_buddy_availability a JOIN public.rab_radar_preferences r ON r.buddy_id=a.buddy_id
 CROSS JOIN (VALUES('morning',time '06:00',time '12:00'),('afternoon',time '12:00',time '18:00'),('evening',time '18:00',time '22:00'),('latenight',time '22:00',time '02:00')) s(block,begins,ends)
 WHERE a.buddy_id=p_buddy AND a.is_available AND s.block=ANY(a.time_slots) AND a.date BETWEEN (public.rab_rescue_now() AT TIME ZONE r.zone)::date AND (public.rab_rescue_now() AT TIME ZONE r.zone)::date+30)
 SELECT jsonb_build_object('date',date,'block',block,'zone',zone) FROM slots s WHERE s.begins>public.rab_rescue_now() AND NOT EXISTS(
  SELECT FROM public.rent_buddy_bookings b WHERE b.buddy_id=p_buddy AND b.status IN ('scheduled','confirmed','in_progress') AND
   (b.rab_starts_at IS NULL AND b.booking_date=s.date OR b.rab_starts_at<s.ends AND b.rab_starts_at+b.duration_h*interval '1 hour'>s.begins))
 ORDER BY begins LIMIT 30;
$$;
CREATE FUNCTION public.rab_trial_operations() RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH requests AS (
 SELECT participant,request_id FROM public.rab_pilot_enrollments WHERE request_id IS NOT NULL UNION
 SELECT e.participant,c.request_id FROM public.rab_gap_recovery_consents c JOIN public.rab_pilot_enrollments e ON e.id=c.enrollment),
 units AS (SELECT DISTINCT m.id AS market_id,m.market,m.service,p.experiment,p.arm FROM public.rab_trial_participants p JOIN public.rab_pilot_markets m ON m.id=p.market_id)
 SELECT jsonb_build_object('market',u.market,'service',u.service,'experiment',u.experiment,'arm',u.arm,
 'submittedEffortSeconds',eff.submitted,'abandonedEffortSeconds',eff.abandoned,'effortResponses',eff.samples,'expiredOffers',offers.expired,
 'declinedOffers',offers.declined,'medianFirstOfferMinutes',offers.delay,'withConfirmedRefund',ob.refunds,'deliveredAfterRescue',ob.rescued,
 'knownPayouts',ob.known,'paidUsdMinorPerDeliveredHour',ob.rate)
 FROM units u CROSS JOIN LATERAL (
 SELECT sum(seconds) FILTER(WHERE outcome='submitted') submitted,sum(seconds) FILTER(WHERE outcome='abandoned') abandoned,count(*) samples
 FROM public.rab_proposal_effort f JOIN requests r ON r.request_id=f.request_id JOIN public.rab_trial_participants p ON p.id=r.participant
 WHERE (p.market_id,p.experiment,p.arm)=(u.market_id,u.experiment,u.arm)) eff
 CROSS JOIN LATERAL (SELECT coalesce(sum(g.expired),0) expired,coalesce(sum(g.declined),0) declined,percentile_cont(.5) WITHIN GROUP(ORDER BY g.delay) delay FROM
  (SELECT q.id,count(*) FILTER(WHERE o.status='expired' OR o.status='pending' AND o.expires_at<=public.rab_rescue_now()) expired,count(*) FILTER(WHERE o.status='declined') declined,
   extract(epoch FROM min(o.created_at)-q.created_at)/60.0 delay FROM requests r JOIN public.rab_trial_participants p ON p.id=r.participant
   JOIN public.rent_buddy_requests q ON q.id=r.request_id JOIN public.rent_buddy_offers o ON o.request_id=q.id
   WHERE (p.market_id,p.experiment,p.arm)=(u.market_id,u.experiment,u.arm) GROUP BY q.id) g) offers
 CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE EXISTS(SELECT FROM public.rent_buddy_booking_payments paid WHERE paid.booking_id=o.booking_id AND amount_refunded_minor>0)) refunds,
  count(*) FILTER(WHERE o.delivered AND EXISTS(SELECT FROM public.rab_gap_recovery_consents c JOIN public.rent_buddy_bookings bk ON bk.request_id=c.request_id WHERE bk.id=o.booking_id)) rescued,
  count(*) FILTER(WHERE o.delivered AND o.paid_minor IS NOT NULL) known,
  round(sum(o.paid_minor) FILTER(WHERE o.delivered)/nullif(sum(o.hours) FILTER(WHERE o.delivered AND o.paid_minor IS NOT NULL),0)) rate
  FROM public.rab_trial_booking_outcomes o JOIN public.rab_trial_participants p ON p.id=o.participant
  WHERE (p.market_id,p.experiment,p.arm)=(u.market_id,u.experiment,u.arm)) ob;
$$;
REVOKE ALL ON FUNCTION public.rab_schedule_gaps(uuid),public.rab_trial_operations() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_schedule_gaps(uuid),public.rab_trial_operations() TO service_role;
COMMIT;
