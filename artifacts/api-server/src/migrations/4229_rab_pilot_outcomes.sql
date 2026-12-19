BEGIN;
ALTER TABLE public.rab_pilot_enrollments ADD COLUMN window_start timestamptz, ADD COLUMN window_end timestamptz;
CREATE TABLE public.rab_intro_trials (
 participant uuid NOT NULL REFERENCES public.rab_trial_participants, booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings,
 market text NOT NULL, service text NOT NULL, PRIMARY KEY(participant,booking_id,market,service)
);
CREATE TABLE public.rab_intro_contact_reports (
 intro uuid NOT NULL REFERENCES public.rab_introductions, reporter uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(intro,reporter)
);
ALTER TABLE public.rab_intro_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_intro_contact_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_intro_trials,public.rab_intro_contact_reports FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.rab_intro_trials,public.rab_intro_contact_reports TO service_role;

CREATE VIEW public.rab_trial_booking_outcomes WITH (security_invoker=true) AS
 SELECT DISTINCT e.participant,b.id AS booking_id,b.buddy_id,b.status AS booking_status,b.traveler_id,
   s.ended_at>s.began_at AS delivered,extract(epoch FROM s.ended_at-s.began_at)/3600.0 AS hours,
   f.goals,f.on_time,(SELECT min(po.amount_minor) FROM public.rent_buddy_booking_payments pay JOIN public.rent_buddy_monthly_payouts po ON po.id=pay.payout_id
      WHERE pay.booking_id=b.id AND po.state='paid' AND po.currency='USD' AND cardinality(po.booking_payment_ids)=1
      AND po.booking_payment_ids[1]=pay.id AND pay.state='succeeded') AS paid_minor
 FROM public.rab_pilot_enrollments e JOIN public.rab_trial_participants p ON p.id=e.participant JOIN public.rab_pilot_markets m ON m.id=p.market_id
 JOIN public.rent_buddy_bookings b ON b.traveler_id=e.traveler AND lower(b.city)=lower(m.market) AND b.category=m.service AND b.created_at>=p.assigned_at
   AND (((b.trip_id=e.trip_id OR b.trip_id IS NULL) AND b.rab_starts_at>=e.window_start AND b.rab_starts_at+b.duration_h*interval '1 hour'<=e.window_end) OR b.request_id=e.request_id OR EXISTS(
     SELECT FROM public.rab_gap_recovery_consents c WHERE c.enrollment=e.id AND c.request_id=b.request_id))
 LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_gap_feedback f ON f.booking_id=b.id;
REVOKE ALL ON public.rab_trial_booking_outcomes FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.rab_trial_booking_outcomes TO service_role;
CREATE FUNCTION public.rab_trial_report() RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('market',m.market,'service',m.service,'experiment',p.experiment,'arm',p.arm,'assigned',count(*),
 'withRequest',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_pilot_enrollments e WHERE e.participant=p.id AND e.request_id IS NOT NULL)),
 'withOffer',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_pilot_enrollments e JOIN public.rent_buddy_offers o ON o.request_id=e.request_id WHERE e.participant=p.id)),
 'confirmedOrServed',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND (o.delivered OR o.booking_status IN ('scheduled','confirmed')))),
 'canceled',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND o.booking_status::text LIKE 'cancel%')),
 'verifiedDelivery',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND o.delivered)),
 'metGoalsAndReturn',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND o.delivered AND o.goals='yes' AND o.on_time='yes')),
 'lateReturnReported',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND o.on_time='no')),
 'feedbackSubmitted',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_trial_booking_outcomes o WHERE o.participant=p.id AND o.goals IS NOT NULL)),
 'approvedIntroduction',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_intro_trials t JOIN public.rab_introductions i ON i.booking_id=t.booking_id AND i.market=t.market AND i.service=t.service WHERE t.participant=p.id AND i.state IN ('requested','introduced'))),
 'mutualIntroduction',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_intro_trials t JOIN public.rab_introductions i ON i.booking_id=t.booking_id AND i.market=t.market AND i.service=t.service WHERE t.participant=p.id AND i.state='introduced')),
 'completedSeparateOuting',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_intro_trials t JOIN public.rent_buddy_bookings b ON b.traveler_id=p.traveler AND b.id<>t.booking_id AND lower(b.city)=lower(t.market) AND b.category=t.service AND b.created_at>=p.assigned_at JOIN public.rab_served_segments s ON s.booking_id=b.id AND s.ended_at>s.began_at WHERE t.participant=p.id AND b.status='completed')),
 'unwantedContact',count(*) FILTER(WHERE EXISTS(SELECT FROM public.rab_intro_trials t JOIN public.rab_introductions i ON i.booking_id=t.booking_id AND i.market=t.market AND i.service=t.service JOIN public.rab_intro_contact_reports r ON r.intro=i.id WHERE t.participant=p.id)))
 FROM public.rab_trial_participants p JOIN public.rab_pilot_markets m ON m.id=p.market_id GROUP BY m.id,m.market,m.service,p.experiment,p.arm;
$$;
REVOKE ALL ON FUNCTION public.rab_trial_report() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_trial_report() TO service_role;
COMMIT;
