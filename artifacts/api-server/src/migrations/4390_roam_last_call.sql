BEGIN;
-- A prior provider receipt still wins. Only a new send requires an open
-- delivery window. A delivered offer can still be opened until its own expiry.
DO $guard$
DECLARE f record; def text;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('public.roam_inbox_delivery(text,uuid,uuid)'::regprocedure,'96f272a79788393af9536151c250adaf',
   $a$IF NOT(peek?'error') AND NOT EXISTS$a$,
   $a$IF NOT(peek?'error') AND EXISTS(SELECT FROM public.roam_assistance_grants g WHERE g.id=x.grant_id AND clock_timestamp()<g.closes) AND NOT EXISTS$a$),
  ('public.roam_unscoped_delivery_step(text,uuid,uuid,text)'::regprocedure,'eeb33f8c22309e24e3f6cc6d56bab4f2',
   $a$'allowed',NOT(peek?'error')$a$,
   $a$'allowed',NOT(peek?'error') AND EXISTS(SELECT FROM public.roam_assisted_offers a JOIN public.roam_assistance_grants g ON g.id=a.grant_id WHERE a.token=offer AND clock_timestamp()<g.closes)$a$)
 ) AS changes(fn,prior,anchor,replacement)
 LOOP
   def:=pg_get_functiondef(f.fn);
   IF md5(def)<>f.prior OR position(f.anchor IN def)=0 THEN RAISE EXCEPTION 'Expected 4350 owner %',f.fn; END IF;
   EXECUTE replace(def,f.anchor,f.replacement);
 END LOOP;
END $guard$;

CREATE INDEX roam_last_call_open ON public.roam_assistance_grants(closes,outing_id)
 WHERE lane='last' AND active AND release_result IS NULL;
CREATE INDEX roam_capacity_denials ON public.roam_admission_receipts(outing_id,recorded_at,action_key)
 WHERE command->>'action'='approve' AND outcome->>'outcome'='full';

-- Service-only. A null target polls all open host releases. Distinct workers
-- and the manual panel serialize on the same traveler lock as 4236.
CREATE FUNCTION public.roam_issue_last_call(target_outing uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE recipient record; selected record; ticket uuid; created uuid; issued jsonb:='[]'; t timestamptz:=clock_timestamp();
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled)
    OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_assisted_offers_enabled' AND enabled)
 THEN RETURN '{"issued":[]}'; END IF;
 FOR recipient IN
   SELECT d.outing_id AS src,d.action_key AS denial,p.booker_id AS viewer,g.id AS grant_key,o.venue,o.id AS destination
   FROM public.roam_assistance_grants g
   JOIN public.roam_occurrences o ON o.id=g.outing_id AND o.checkpoint=g.checkpoint
   JOIN public.roam_occurrences s ON s.venue=o.venue AND s.id<>o.id AND s.published
     AND (NOT s.active OR s.ends_at<=t) AND (s.starts_at AT TIME ZONE s.zone)::date=(o.starts_at AT TIME ZONE o.zone)::date
   JOIN public.roam_admission_receipts d ON d.outing_id=s.id AND d.command->>'action'='approve' AND d.outcome->>'outcome'='full'
   JOIN public.roam_parties p ON p.outing_id=s.id AND p.booker_id=(d.outcome->>'bookerId')::uuid AND p.request_id=(d.outcome->>'requestId')::uuid
   JOIN public.roam_assistance_consent c ON c.viewer=p.booker_id AND c.lane='last' AND c.enabled
   WHERE (target_outing IS NULL OR o.id=target_outing) AND o.active AND o.published AND o.admissions_open
     AND g.active AND g.lane='last' AND g.release_result IS NULL AND g.opens<=t AND t<g.closes
     AND NOT EXISTS(SELECT FROM public.roam_delivery_jobs j WHERE j.viewer=p.booker_id AND j.source=s.id AND j.denial=d.action_key)
     AND EXISTS(SELECT FROM public.roam_recovery_candidates(p.booker_id,s.id,d.action_key,o.venue,'last',t) r WHERE r.grant_id=g.id)
   ORDER BY g.closes,d.recorded_at,d.action_key,g.id LIMIT 64
 LOOP
   IF NOT pg_try_advisory_xact_lock(hashtextextended(recipient.viewer::text,4059)) THEN CONTINUE; END IF;
   IF EXISTS(SELECT FROM public.roam_delivery_jobs j WHERE j.viewer=recipient.viewer AND j.source=recipient.src AND j.denial=recipient.denial)
   THEN CONTINUE; END IF;
   -- Skip a host change in flight and reconsider on the next tick. Admission
   -- takes the outing lock before the traveler lock, so never wait here.
   PERFORM 1 FROM public.roam_occurrences WHERE id=recipient.destination FOR SHARE SKIP LOCKED;
   IF NOT FOUND THEN CONTINUE; END IF;
   PERFORM 1 FROM public.roam_assistance_grants WHERE id=recipient.grant_key FOR SHARE SKIP LOCKED;
   IF NOT FOUND THEN CONTINUE; END IF;
   t:=clock_timestamp();
   SELECT r.party,r.city,r.target,g.offer_seconds,g.release_at INTO selected
   FROM public.roam_recovery_candidates(recipient.viewer,recipient.src,recipient.denial,recipient.venue,'last',t) r
   JOIN public.roam_assistance_grants g ON g.id=r.grant_id
   WHERE g.id=recipient.grant_key AND g.opens<=t AND t<g.closes;
   IF NOT FOUND THEN CONTINUE; END IF;
   INSERT INTO public.roam_assisted_offers(viewer,source,denial,grant_id,party,venue,expires,lane)
   VALUES(recipient.viewer,recipient.src,recipient.denial,recipient.grant_key,selected.party,recipient.venue,
     least(t+make_interval(secs=>selected.offer_seconds),selected.release_at),'last')
   ON CONFLICT DO NOTHING RETURNING token INTO ticket;
   IF ticket IS NULL THEN CONTINUE; END IF;
   INSERT INTO public.roam_delivery_jobs(token,viewer,source,denial,city)
   VALUES(ticket,recipient.viewer,recipient.src,recipient.denial,selected.city)
   ON CONFLICT DO NOTHING RETURNING token INTO created;
   IF created IS NULL THEN
     DELETE FROM public.roam_assisted_offers WHERE token=ticket;
   ELSE
     issued:=issued||jsonb_build_array(recipient.viewer);
   END IF;
 END LOOP;
 RETURN jsonb_build_object('issued',issued);
END $$;
REVOKE ALL ON FUNCTION public.roam_issue_last_call(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_issue_last_call(uuid) TO service_role;
COMMIT;
