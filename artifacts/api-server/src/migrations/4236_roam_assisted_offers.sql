BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_assisted_offers_enabled',false) ON CONFLICT(flag) DO NOTHING;
-- Explicit host windows. No market or transport is enabled by this migration.
CREATE TABLE public.roam_assistance_grants(
 id uuid PRIMARY KEY,outing_id uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE, host_id uuid NOT NULL,
 checkpoint integer NOT NULL,lane text NOT NULL CHECK(lane IN ('early','last')), opens timestamptz NOT NULL,
 closes timestamptz NOT NULL,release_at timestamptz NOT NULL, cutoff timestamptz NOT NULL,
 delay_seconds integer NOT NULL CHECK(delay_seconds>=0), entry_seconds integer NOT NULL CHECK(entry_seconds>=0),
 release_until timestamptz NOT NULL,public_close timestamptz NOT NULL, margin_until timestamptz NOT NULL, pending_seconds integer NOT NULL CHECK(pending_seconds>0),
 offer_seconds integer NOT NULL CHECK(offer_seconds>0), active boolean NOT NULL DEFAULT true,release_result jsonb,
 CHECK(opens<closes AND closes<=release_at AND release_at<release_until AND release_until<=cutoff AND release_at<=margin_until AND margin_until<=public_close AND public_close<=cutoff));
CREATE UNIQUE INDEX roam_current_grant ON public.roam_assistance_grants(outing_id,checkpoint,lane) WHERE active;
CREATE TABLE public.roam_assistance_consent(viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,lane text NOT NULL CHECK(lane IN ('early','last')),enabled boolean NOT NULL,PRIMARY KEY(viewer,lane));
CREATE TABLE public.roam_assisted_offers(
 token uuid PRIMARY KEY DEFAULT gen_random_uuid(),viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,source uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 denial uuid NOT NULL,grant_id uuid NOT NULL REFERENCES public.roam_assistance_grants ON DELETE CASCADE,party integer NOT NULL CHECK(party>0),
 venue uuid NOT NULL, expires timestamptz NOT NULL, lane text NOT NULL, state text NOT NULL DEFAULT 'shown',
 filed_at timestamptz,file_result jsonb, seq bigint GENERATED ALWAYS AS IDENTITY, UNIQUE(viewer,source,denial,grant_id));
CREATE UNIQUE INDEX roam_one_filed_early ON public.roam_assisted_offers(viewer) WHERE lane='early' AND state='filed';
CREATE UNIQUE INDEX roam_one_recovery_per_denial ON public.roam_assisted_offers(viewer,source,denial,lane) WHERE state IN ('filed','approved','requested','declined','superseded');
CREATE TABLE public.roam_delivery_jobs(token uuid PRIMARY KEY REFERENCES public.roam_assisted_offers ON DELETE CASCADE, viewer uuid NOT NULL,
 source uuid NOT NULL,denial uuid NOT NULL,city text NOT NULL, state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','accepted','suppressed')),
 claim uuid,lease_until timestamptz,provider_receipt text, UNIQUE(viewer,source,denial,city));
-- Imported only by an authorized venue owner integration. No client-facing writer.
CREATE TABLE public.roam_entry_bulletins(venue uuid NOT NULL,city text NOT NULL,published_at timestamptz NOT NULL,
 binding_end timestamptz NOT NULL,all_routes boolean NOT NULL,min_seconds integer NOT NULL CHECK(min_seconds>=0),
 PRIMARY KEY(venue,city,published_at));
DO $$ DECLARE tb text; BEGIN FOREACH tb IN ARRAY ARRAY['roam_assistance_grants','roam_assistance_consent','roam_assisted_offers','roam_delivery_jobs','roam_entry_bulletins'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tb);
 EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',tb);
 END LOOP;END $$;

CREATE TABLE public.roam_final_applications (
 outing_id uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE, viewer uuid NOT NULL, request_key uuid NOT NULL,grant_id uuid NOT NULL REFERENCES public.roam_assistance_grants ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('priority','walkup','assisted')), filed_at timestamptz NOT NULL,PRIMARY KEY(outing_id,viewer,request_key));
ALTER TABLE public.roam_final_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_final_applications FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_final_room(o public.roam_occurrences,g public.roam_assistance_grants,t timestamptz,kind text,viewer uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT greatest(0,o.capacity-public.roam_seats_used(o.id,t)-(CASE WHEN kind='assisted' AND t<g.margin_until THEN 1 ELSE 0 END)-
 coalesce((SELECT sum(p.party) FROM public.roam_parties p LEFT JOIN public.roam_final_applications f ON f.outing_id=o.id AND f.viewer=p.booker_id AND f.request_key=p.request_id
 WHERE p.outing_id=o.id AND p.booker_id IS DISTINCT FROM viewer AND p.state='pending' AND p.checkpoint=o.checkpoint AND p.deadline>t
 AND (f.kind IS NULL OR (kind IN ('walkup','assisted') AND f.kind='priority'))),0))
$$;
CREATE OR REPLACE FUNCTION public.roam_panel_window(o public.roam_occurrences,t timestamptz)
RETURNS TABLE(grant_id uuid,request_until timestamptz,meet_until timestamptz,remaining bigint)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE g public.roam_assistance_grants;
BEGIN
 SELECT * INTO g FROM public.roam_assistance_grants gr WHERE gr.outing_id=o.id AND gr.host_id=o.host_id AND gr.checkpoint=o.checkpoint AND gr.lane='last' AND gr.active
 AND gr.opens<=t AND t<gr.cutoff AND EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_assisted_offers_enabled' AND enabled);
 IF FOUND THEN RETURN QUERY SELECT g.id,g.public_close,g.cutoff,public.roam_final_room(o,g,t,CASE WHEN t<g.release_at THEN 'priority' ELSE 'walkup' END,NULL);
 ELSE RETURN QUERY SELECT NULL::uuid,o.request_until,o.meet_until,o.capacity-public.roam_seats_used(o.id,t); END IF;
END $$;
CREATE OR REPLACE FUNCTION public.roam_personal_window(o public.roam_occurrences,viewer uuid,request_key uuid)
RETURNS public.roam_occurrences LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE g public.roam_assistance_grants;
BEGIN
 SELECT gr.* INTO g FROM public.roam_assistance_grants gr WHERE gr.outing_id=o.id AND gr.checkpoint=o.checkpoint AND gr.lane='last'
 AND (EXISTS(SELECT FROM public.roam_final_applications f JOIN public.roam_parties p ON p.outing_id=f.outing_id AND p.request_id=f.request_key AND p.booker_id=f.viewer
 WHERE f.grant_id=gr.id AND f.viewer=roam_personal_window.viewer) OR EXISTS(SELECT FROM public.roam_reviewed_cards c WHERE c.grant_id=gr.id AND c.viewer=roam_personal_window.viewer AND c.used_key=roam_personal_window.request_key AND gr.active));
 IF FOUND THEN o.request_until:=g.public_close;o.decision_until:=g.cutoff;o.meet_until:=g.cutoff; END IF;RETURN o;
END $$;

CREATE FUNCTION public.roam_bind_final_party() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=clock_timestamp();g public.roam_assistance_grants;route text;
BEGIN
 IF NEW.state<>'pending' OR (TG_OP='UPDATE' AND NEW.request_id=OLD.request_id) THEN RETURN NEW;END IF;
 SELECT c.lane INTO route FROM public.roam_reviewed_cards c WHERE c.outing_id=NEW.outing_id AND c.viewer=NEW.booker_id AND c.used_key=NEW.request_id AND c.lane IN ('final','assisted');
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT gr.* INTO STRICT g FROM public.roam_reviewed_cards c JOIN public.roam_assistance_grants gr ON gr.id=c.grant_id WHERE c.outing_id=NEW.outing_id AND c.viewer=NEW.booker_id AND c.used_key=NEW.request_id;
 NEW.deadline:=least(g.cutoff,greatest(t+make_interval(secs=>g.pending_seconds),CASE WHEN route='assisted' THEN g.release_at+interval '1 second' ELSE t END));
 INSERT INTO public.roam_final_applications VALUES(NEW.outing_id,NEW.booker_id,NEW.request_id,g.id,CASE WHEN route='assisted' THEN 'assisted' WHEN t<g.release_at THEN 'priority' ELSE 'walkup' END,t) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER roam_final_party BEFORE INSERT OR UPDATE OF request_id ON public.roam_parties FOR EACH ROW EXECUTE FUNCTION public.roam_bind_final_party();
REVOKE ALL ON FUNCTION public.roam_final_room(public.roam_occurrences,public.roam_assistance_grants,timestamptz,text,uuid),public.roam_bind_final_party() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_recovery_room(target uuid,rev integer,t timestamptz,margin integer) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT greatest(0,o.capacity-public.roam_seats_used(o.id,t)-margin-
 coalesce((SELECT sum(p.party) FROM public.roam_parties p WHERE p.outing_id=o.id AND p.checkpoint=rev AND p.state='pending' AND p.deadline>t AND NOT EXISTS(SELECT FROM public.roam_assisted_offers ticket WHERE ticket.token=p.request_id AND ticket.viewer=p.booker_id AND ticket.lane='last')),0))
 FROM public.roam_occurrences o WHERE o.id=target
$$;

CREATE FUNCTION public.roam_recovery_candidates(actor uuid,src uuid,denied uuid,selected_place uuid,channel text,t timestamptz,preferred jsonb DEFAULT NULL)
RETURNS TABLE(grant_id uuid,target uuid,party integer,room bigint,affinity boolean,filed_load bigint,venue uuid,city text,meeting text,rev integer,activity jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT g.id,o.id,p.party,r.free,coalesce(o.activity=preferred,false),
 coalesce((SELECT sum(x.party) FROM public.roam_assisted_offers x WHERE x.grant_id=g.id AND (channel='last' AND EXISTS(SELECT FROM public.roam_delivery_jobs j WHERE j.token=x.token) OR channel='early' AND x.state='filed')),0),o.venue,v.city,o.meeting,o.checkpoint,o.activity
 FROM public.roam_occurrences original JOIN public.places home ON home.id=original.venue
 JOIN public.roam_admission_receipts d ON d.outing_id=original.id AND d.action_key=denied AND d.command->>'action'='approve' AND d.outcome->>'outcome'='full'
 JOIN public.roam_parties p ON p.outing_id=original.id AND p.booker_id=actor AND p.request_id=(d.outcome->>'requestId')::uuid AND p.party=(d.outcome->>'party')::int
 JOIN public.roam_assistance_consent c ON c.viewer=actor AND c.lane=channel AND c.enabled
 JOIN public.roam_assistance_grants g ON g.lane=channel AND g.active AND g.release_result IS NULL
 JOIN public.roam_occurrences o ON o.id=g.outing_id AND o.checkpoint=g.checkpoint AND o.host_id=g.host_id
 JOIN public.places v ON v.id=o.venue AND v.city=home.city
 CROSS JOIN LATERAL (SELECT CASE WHEN channel='early' THEN public.roam_recovery_room(o.id,o.checkpoint,t,2) ELSE public.roam_final_room(o,g,t,'assisted',actor) END AS free) r
 WHERE original.id=src AND d.outcome->>'bookerId'=actor::text AND original.published AND NOT(original.active AND t<original.ends_at)
 AND NOT EXISTS (SELECT FROM public.roam_admission_receipts prior WHERE prior.outing_id=src AND prior.outcome->>'requestId'=p.request_id::text
  AND prior.outcome->>'outcome'='full' AND prior.command->>'action'='approve' AND (prior.recorded_at,prior.action_key)<(d.recorded_at,d.action_key))
 AND NOT EXISTS (SELECT FROM public.roam_admission_receipts later WHERE later.outing_id=src AND later.outcome->>'requestId'=p.request_id::text
  AND later.outcome->>'outcome' IN ('approved','checked_in') AND later.recorded_at>=d.recorded_at)
 AND public.roam_can_view(original,actor) AND o.id<>original.id AND o.venue=selected_place AND o.published AND o.active AND o.admissions_open
 AND (channel<>'early' OR g.release_at<least(o.request_until,o.decision_until,o.meet_until,o.ends_at))
 AND (NOT o.started OR o.allow_late) AND public.roam_can_view(o,actor) AND actor<>o.host_id AND NOT actor=ANY(o.cohosts)
 AND (original.starts_at AT TIME ZONE original.zone)::date=(o.starts_at AT TIME ZONE o.zone)::date
 AND t<least(g.cutoff,o.ends_at) AND p.party<=r.free
 AND NOT EXISTS(SELECT FROM public.roam_trip_links l JOIN public.roam_parties linked ON linked.request_id=l.id AND linked.outing_id=l.outing_id
 JOIN public.roam_occurrences event ON event.id=l.outing_id WHERE actor=ANY(l.people) AND l.booker<>actor AND event.active AND t<event.ends_at AND event.starts_at<o.ends_at AND o.starts_at<event.ends_at
 AND (linked.state IN ('approved','checked_in') OR (linked.state IN ('pending','waitlisted','held','reconfirm') AND linked.deadline>t)))
 AND NOT EXISTS(SELECT FROM public.roam_parties other JOIN public.roam_occurrences event ON event.id=other.outing_id
 WHERE other.booker_id=actor AND event.active AND t<event.ends_at AND event.starts_at<o.ends_at AND o.starts_at<event.ends_at
 AND NOT EXISTS(SELECT FROM public.roam_assisted_offers mine WHERE mine.grant_id=g.id AND mine.viewer=actor AND mine.token=other.request_id AND mine.state='requested' AND other.state='pending' AND other.outing_id=o.id)
 AND (other.state IN ('approved','checked_in') OR (other.state IN ('pending','waitlisted','held','reconfirm') AND other.deadline>t)))
 AND (channel='early' OR greatest(t,coalesce((SELECT a.filed_at FROM public.roam_assisted_offers a WHERE a.viewer=actor AND a.grant_id=g.id AND a.denial=denied AND a.source=src),t)+make_interval(secs=>g.delay_seconds),g.release_at)+make_interval(secs=>greatest(g.entry_seconds,coalesce(
 (SELECT max(b.min_seconds) FROM public.roam_entry_bulletins b WHERE b.venue=o.venue AND b.city=v.city AND b.all_routes AND b.published_at<=t AND b.binding_end>=g.cutoff),0)))<g.cutoff)
$$;
CREATE FUNCTION public.roam_recovery_action(actor uuid,op text,args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE channel text:=args->>'lane'; t timestamptz; g public.roam_assistance_grants; o public.roam_occurrences;
 x public.roam_assisted_offers; candidate record; cards jsonb:='[]'; result jsonb; selected uuid; declared jsonb:=args->'accepted';
 src uuid:=(args->>'source')::uuid; denied uuid:=(args->>'denial')::uuid; venue_key uuid:=(args->>'venue')::uuid;
 decision text; native_card uuid; job_token uuid; own_request uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_assisted_offers_enabled' AND enabled) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op IN ('grants','grant','revoke_grant','release','queue') THEN
  SELECT * INTO o FROM public.roam_occurrences WHERE id=(args->>'outing')::uuid FOR UPDATE;
  IF NOT FOUND OR o.moment_id IS NOT NULL OR o.host_id<>actor OR NOT public.roam_can_view(o,actor) THEN RETURN '{"error":"not_found"}'; END IF;
  IF o.checkpoint IS DISTINCT FROM (args->>'checkpoint')::int THEN RETURN '{"error":"review_selection_again"}'; END IF;
  IF op='grants' THEN RETURN jsonb_build_object('grants',coalesce((SELECT jsonb_agg(jsonb_build_object('id',gr.id,'lane',gr.lane,'opens',gr.opens,'closes',gr.closes,'releaseAt',gr.release_at,'cutoff',gr.cutoff,'released',gr.release_result IS NOT NULL))
   FROM public.roam_assistance_grants gr WHERE gr.outing_id=o.id AND gr.checkpoint=o.checkpoint AND gr.active),'[]')); END IF;
  IF op='grant' THEN
   IF NOT o.active OR (args->>'cutoff')::timestamptz>o.ends_at OR (channel='early' AND ((args->>'cutoff')::timestamptz>o.meet_until OR (args->>'releaseAt')::timestamptz>=o.decision_until)) THEN RETURN '{"error":"invalid_window"}'; END IF;
   INSERT INTO public.roam_assistance_grants(id,outing_id,host_id,checkpoint,lane,opens,closes,release_at,cutoff,delay_seconds,entry_seconds,offer_seconds,public_close,margin_until,pending_seconds,release_until)
   VALUES((args->>'id')::uuid,o.id,actor,o.checkpoint,channel,(args->>'opens')::timestamptz,(args->>'closes')::timestamptz,(args->>'releaseAt')::timestamptz,
   (args->>'cutoff')::timestamptz,(args->>'delaySeconds')::int,(args->>'entrySeconds')::int,(args->>'offerSeconds')::int,(args->>'publicClose')::timestamptz,(args->>'marginUntil')::timestamptz,(args->>'pendingSeconds')::int,(args->>'releaseUntil')::timestamptz)
   ON CONFLICT DO NOTHING;
   SELECT * INTO g FROM public.roam_assistance_grants WHERE id=(args->>'id')::uuid AND outing_id=o.id AND host_id=actor AND checkpoint=o.checkpoint AND active;
   IF NOT FOUND OR (g.lane,g.opens,g.closes,g.release_at,g.cutoff,g.delay_seconds,g.entry_seconds,g.offer_seconds,g.public_close,g.margin_until,g.pending_seconds,g.release_until) IS DISTINCT FROM
    (channel,(args->>'opens')::timestamptz,(args->>'closes')::timestamptz,(args->>'releaseAt')::timestamptz,(args->>'cutoff')::timestamptz,
    (args->>'delaySeconds')::int,(args->>'entrySeconds')::int,(args->>'offerSeconds')::int,(args->>'publicClose')::timestamptz,(args->>'marginUntil')::timestamptz,(args->>'pendingSeconds')::int,(args->>'releaseUntil')::timestamptz) THEN RETURN '{"error":"identity_conflict"}'; END IF;
   RETURN jsonb_build_object('grant',g.id);
  END IF;
  SELECT * INTO g FROM public.roam_assistance_grants WHERE id=(args->>'grant')::uuid AND outing_id=o.id AND checkpoint=o.checkpoint AND active FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  IF op='revoke_grant' THEN UPDATE public.roam_assistance_grants SET active=false WHERE id=g.id;RETURN '{"outcome":"revoked"}'; END IF;
  IF g.lane<>'early' THEN RETURN '{"error":"invalid_lane"}'; END IF;
  IF op='queue' THEN RETURN jsonb_build_object('tickets',coalesce((SELECT jsonb_agg(jsonb_build_object('token',q.token,'party',q.party,'state',q.state) ORDER BY q.filed_at,q.seq) FROM public.roam_assisted_offers q WHERE q.grant_id=g.id AND q.filed_at IS NOT NULL),'[]')); END IF;
  IF g.release_result IS NOT NULL THEN RETURN g.release_result; END IF;
  IF clock_timestamp()<g.release_at OR clock_timestamp()>=least(g.release_until,o.decision_until) THEN RETURN '{"error":"outside_release"}'; END IF;
  IF EXISTS(SELECT FROM public.roam_assisted_offers q WHERE q.grant_id=g.id AND q.state='filed' AND NOT ((args->'reviewed') ? q.token::text))
   OR EXISTS(SELECT FROM jsonb_array_elements_text(args->'reviewed') AS seen WHERE NOT EXISTS(SELECT FROM public.roam_assisted_offers q WHERE q.grant_id=g.id AND q.state='filed' AND q.token::text=seen))
   OR NOT (declared <@ (args->'reviewed')) THEN RETURN '{"error":"queue_changed"}'; END IF;
  -- Each ticket is considered once, in filing order. The selected set is the host's explicit decision.
  FOR x IN SELECT * FROM public.roam_assisted_offers q WHERE q.grant_id=g.id AND q.state='filed' ORDER BY filed_at,seq LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended(x.viewer::text,4059)); t:=clock_timestamp();
   IF NOT (declared ? x.token::text) THEN decision:='declined';
   ELSIF t>=least(g.release_until,o.decision_until) OR NOT EXISTS(SELECT FROM public.roam_recovery_candidates(x.viewer,x.source,x.denial,x.venue,'early',t) c WHERE c.grant_id=g.id)
    OR NOT EXISTS(SELECT FROM public.roam_assisted_offers WHERE token=x.token AND state='filed') THEN decision:='unavailable';
   ELSE
    INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES(o.id,x.viewer,x.token,x.party,'approved',o.checkpoint,least(o.meet_until,g.cutoff))
    ON CONFLICT(outing_id,booker_id) DO UPDATE SET request_id=excluded.request_id,party=excluded.party,state=excluded.state,checkpoint=excluded.checkpoint,deadline=excluded.deadline;
    decision:='approved';
   END IF;
   UPDATE public.roam_assisted_offers SET state=decision WHERE token=x.token AND state='filed';
   cards:=cards||jsonb_build_array(jsonb_build_object('token',x.token,'outcome',decision));
  END LOOP;
  result:=jsonb_build_object('release',cards);UPDATE public.roam_assistance_grants SET release_result=result WHERE id=g.id;RETURN result;
 END IF;
 IF op IN ('inspect','file') THEN
   PERFORM 1 FROM public.roam_occurrences event JOIN public.roam_assistance_grants gr ON gr.outing_id=event.id
   JOIN public.roam_assisted_offers ticket ON ticket.grant_id=gr.id WHERE ticket.token=(args->>'token')::uuid AND ticket.viewer=actor FOR UPDATE OF event;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,4059));
 IF op='consent' THEN
  INSERT INTO public.roam_assistance_consent VALUES(actor,channel,(args->>'enabled')::boolean) ON CONFLICT(viewer,lane) DO UPDATE SET enabled=excluded.enabled;
  IF NOT (args->>'enabled')::boolean THEN UPDATE public.roam_assisted_offers SET state='revoked' WHERE viewer=actor AND lane=channel AND (state IN ('shown','filed') OR (state='requested' AND EXISTS(SELECT FROM public.roam_parties p WHERE p.request_id=roam_assisted_offers.token AND p.booker_id=actor AND p.state='pending'))); END IF;
  RETURN jsonb_build_object('enabled',(args->>'enabled')::boolean);
 END IF;
 IF op='preferences' THEN RETURN jsonb_build_object('early',EXISTS(SELECT FROM public.roam_assistance_consent WHERE viewer=actor AND lane='early' AND enabled),'last',EXISTS(SELECT FROM public.roam_assistance_consent WHERE viewer=actor AND lane='last' AND enabled));END IF;
 IF op='denials' THEN
  RETURN jsonb_build_object('denials',coalesce((SELECT jsonb_agg(jsonb_build_object('source',d.outing_id,'denial',d.action_key,'venue',original.venue,'party',p.party,'meeting',original.meeting))
  FROM public.roam_admission_receipts d JOIN public.roam_occurrences original ON original.id=d.outing_id AND original.published JOIN public.roam_parties p ON p.outing_id=original.id
  AND p.booker_id=actor AND p.request_id=(d.outcome->>'requestId')::uuid WHERE public.roam_can_view(original,actor) AND NOT(original.active AND clock_timestamp()<original.ends_at)
  AND d.command->>'action'='approve' AND d.outcome->>'outcome'='full' AND d.outcome->>'bookerId'=actor::text),'[]'));
 END IF;
 IF op='open' THEN
  t:=clock_timestamp();
  FOR candidate IN SELECT c.* FROM public.roam_recovery_candidates(actor,src,denied,venue_key,channel,t,args->'activity') c JOIN public.roam_assistance_grants g2 ON g2.id=c.grant_id
   WHERE g2.opens<=t AND t<g2.closes ORDER BY c.affinity DESC,(c.room-c.filed_load) DESC,c.target LIMIT (CASE WHEN channel='early' THEN NULL ELSE 1 END) LOOP
   SELECT * INTO g FROM public.roam_assistance_grants WHERE id=candidate.grant_id;
   INSERT INTO public.roam_assisted_offers(viewer,source,denial,grant_id,party,venue,expires,lane)
    VALUES(actor,src,denied,g.id,candidate.party,venue_key,CASE channel WHEN 'early' THEN g.closes ELSE least(t+make_interval(secs=>g.offer_seconds),g.release_at) END,channel)
    ON CONFLICT DO NOTHING;
   SELECT * INTO x FROM public.roam_assisted_offers q WHERE q.viewer=actor AND q.source=src AND q.denial=denied AND q.grant_id=g.id;
   IF x.state<>'shown' OR t>=x.expires THEN CONTINUE; END IF;
   IF channel='last' THEN
    INSERT INTO public.roam_delivery_jobs(token,viewer,source,denial,city) VALUES(x.token,actor,src,denied,candidate.city) ON CONFLICT DO NOTHING;
    SELECT j.token INTO job_token FROM public.roam_delivery_jobs j WHERE j.viewer=actor AND j.source=src AND j.denial=denied AND j.city=candidate.city;
    IF job_token<>x.token THEN CONTINUE;END IF;
   END IF;
   cards:=cards||jsonb_build_array(jsonb_build_object('token',x.token,'outing',candidate.target,'meeting',candidate.meeting,'venue',x.venue,'party',x.party,'checkpoint',candidate.rev,'expires',x.expires,'activity',candidate.activity));
  END LOOP;
  RETURN jsonb_build_object('cards',cards);
 END IF;
 SELECT * INTO x FROM public.roam_assisted_offers WHERE token=(args->>'token')::uuid AND viewer=actor;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO g FROM public.roam_assistance_grants WHERE id=x.grant_id;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=g.outing_id FOR UPDATE;
 t:=clock_timestamp();
 IF NOT public.roam_can_view(o,actor) OR NOT EXISTS(SELECT FROM public.roam_occurrences original WHERE original.id=x.source AND public.roam_can_view(original,actor)) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='file' AND x.file_result IS NOT NULL THEN
  RETURN x.file_result || jsonb_build_object('current',x.state); END IF;
 IF x.state<>'shown' OR t>=x.expires OR NOT EXISTS(SELECT FROM public.roam_recovery_candidates(actor,x.source,x.denial,x.venue,x.lane,t) c WHERE c.grant_id=g.id) THEN RETURN '{"error":"offer_unavailable"}';END IF;
 IF op='inspect' THEN RETURN jsonb_build_object('token',x.token,'meeting',o.meeting,'party',x.party,'checkpoint',o.checkpoint,'expires',x.expires);END IF;
 IF op<>'file' THEN RETURN '{"error":"invalid_action"}'; END IF;
 IF x.lane='early' THEN
  -- Expired or invalidated tickets must not indefinitely prevent a new filing.
  UPDATE public.roam_assisted_offers q SET state='expired' FROM public.roam_assistance_grants prior JOIN public.roam_occurrences event ON event.id=prior.outing_id
   WHERE q.viewer=actor AND q.grant_id=prior.id AND q.state='filed' AND (prior.release_until<=t OR NOT prior.active OR NOT event.active OR event.checkpoint<>prior.checkpoint);
  IF EXISTS(SELECT FROM public.roam_assisted_offers q WHERE q.viewer=actor AND (q.state='filed' OR (q.source=x.source AND q.denial=x.denial AND q.lane='early' AND q.filed_at IS NOT NULL))) THEN RETURN '{"error":"already_bound"}';END IF;
  decision:='filed';
 ELSE
  INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane,grant_id) SELECT o.id,actor,x.party,o.checkpoint,x.venue,v.city,x.expires,'assisted',g.id FROM public.places v WHERE v.id=x.venue RETURNING token INTO native_card;
  result:=public.roam_admission_command(o.id,actor,x.token,jsonb_build_object('action','request','party',x.party,'checkpoint',o.checkpoint,'card',native_card));
  IF result->>'outcome' IS DISTINCT FROM 'pending' OR result->>'requestId' IS DISTINCT FROM x.token::text THEN RETURN coalesce(result,'{"error":"offer_unavailable"}'); END IF;
  decision:='requested';
 END IF;
 result:=jsonb_build_object('outcome',decision,'party',x.party);
 UPDATE public.roam_assisted_offers SET state=decision,filed_at=t,file_result=result WHERE token=x.token;
 RETURN result || jsonb_build_object('current',decision);
END $$;
CREATE OR REPLACE FUNCTION public.roam_transition_guard(o public.roam_occurrences,op text,subject uuid,cmd jsonb,action_key uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public AS $$
DECLARE x public.roam_assisted_offers;g public.roam_assistance_grants;t timestamptz; f public.roam_final_applications; card public.roam_reviewed_cards; kind text; existing public.roam_parties;
BEGIN
 IF op IN ('request','waitlist','approve','offer','take_offer','resize','checkin','accept_move') THEN
  t:=clock_timestamp();
  IF op IN ('request','waitlist','approve','offer','take_offer') AND EXISTS(SELECT FROM public.roam_trip_links l JOIN public.roam_parties p ON p.request_id=l.id AND p.outing_id=l.outing_id
   JOIN public.roam_occurrences other ON other.id=l.outing_id WHERE subject=ANY(l.people) AND l.booker<>subject AND other.active AND other.ends_at>t
   AND other.starts_at<o.ends_at AND o.starts_at<other.ends_at AND (p.state IN ('approved','checked_in') OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>t))) THEN RETURN '{"error":"other_commitment"}'; END IF;
  SELECT * INTO existing FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=subject;
  SELECT * INTO f FROM public.roam_final_applications a WHERE a.outing_id=o.id AND a.viewer=subject AND a.request_key=existing.request_id;
  IF op IN ('request','waitlist') AND NOT coalesce(existing.state IN ('approved','checked_in') OR (existing.state IN ('held','pending','waitlisted','reconfirm') AND existing.deadline>t),false) THEN
   SELECT * INTO g FROM public.roam_assistance_grants gr WHERE gr.outing_id=o.id AND gr.host_id=o.host_id AND gr.checkpoint=o.checkpoint AND gr.lane='last' AND gr.active AND gr.opens<=t AND t<gr.cutoff;
   SELECT * INTO card FROM public.roam_reviewed_cards WHERE token=(cmd->>'card')::uuid AND viewer=subject AND outing_id=o.id;
   IF g.id IS NOT NULL OR card.grant_id IS NOT NULL THEN
    IF g.id IS NULL OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_assisted_offers_enabled' AND enabled)
     OR card.grant_id IS DISTINCT FROM g.id OR op<>'request' OR t>=g.public_close THEN RETURN '{"error":"review_selection_again"}';END IF;
    kind:=CASE WHEN card.lane='assisted' THEN 'assisted' WHEN t<g.release_at THEN 'priority' ELSE 'walkup' END;
    IF (cmd->>'party')::int>public.roam_final_room(o,g,t,kind,subject) THEN RETURN '{"error":"offer_unavailable"}';END IF;
   END IF;
  ELSIF f.grant_id IS NOT NULL AND op IN ('approve','offer','resize','take_offer') THEN
   SELECT * INTO g FROM public.roam_assistance_grants WHERE id=f.grant_id;
   IF op<>'approve' OR NOT g.active OR g.checkpoint<>o.checkpoint OR t>=g.cutoff OR t<f.filed_at+make_interval(secs=>g.delay_seconds)
    OR (f.kind='assisted' AND t<g.release_at) OR existing.party>public.roam_final_room(o,g,t,f.kind,subject) THEN RETURN '{"error":"offer_unavailable"}';END IF;
  END IF;
  SELECT q.* INTO x FROM public.roam_parties p JOIN public.roam_assisted_offers q ON q.token=p.request_id AND q.viewer=p.booker_id
   JOIN public.roam_assistance_grants gr ON gr.id=q.grant_id AND gr.outing_id=p.outing_id WHERE p.outing_id=o.id AND p.booker_id=subject;
  IF FOUND AND op IN ('approve','offer','take_offer','resize','checkin') THEN
   SELECT * INTO g FROM public.roam_assistance_grants WHERE id=x.grant_id;
   IF op='resize' OR (op='checkin' AND t>=g.cutoff) THEN RETURN '{"error":"assistance_terms_changed"}'; END IF;
   IF op='approve' AND x.lane='last' AND (x.state<>'requested' OR t<greatest(g.release_at,x.filed_at+make_interval(secs=>g.delay_seconds))
    OR NOT EXISTS(SELECT FROM public.roam_recovery_candidates(subject,x.source,x.denial,x.venue,'last',t) c WHERE c.grant_id=g.id))
    THEN RETURN '{"error":"offer_unavailable"}';END IF;
  END IF;
  IF op IN ('request','waitlist','approve','offer','take_offer') AND EXISTS(
    SELECT FROM public.roam_parties p JOIN public.roam_assisted_offers q ON q.token=p.request_id AND q.viewer=subject
    JOIN public.roam_occurrences other ON other.id=p.outing_id WHERE p.booker_id=subject AND other.id<>o.id AND other.active AND t<other.ends_at
    AND o.starts_at<other.ends_at AND other.starts_at<o.ends_at AND (p.state IN ('approved','checked_in') OR (p.state='reconfirm' AND p.deadline>t)))
    THEN RETURN '{"error":"other_commitment"}'; END IF;
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.roam_supersede_filed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.state='pending' THEN
  UPDATE public.roam_assisted_offers SET state='superseded' WHERE viewer=NEW.booker_id AND lane='early' AND state='filed';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER roam_manual_supersedes_backup AFTER INSERT OR UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN (NEW.state='pending') EXECUTE FUNCTION public.roam_supersede_filed();

-- Trusted worker operations only. A provider must bind acceptance to current authorization.
CREATE FUNCTION public.roam_delivery_step(op text,offer uuid,worker uuid,proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j public.roam_delivery_jobs;x public.roam_assisted_offers;peek jsonb;t timestamptz;
BEGIN
 IF op='claim' THEN
  SELECT * INTO j FROM public.roam_delivery_jobs WHERE state='queued' OR (state='sending' AND lease_until<=clock_timestamp())
  ORDER BY lease_until NULLS FIRST,token LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN '{"job":null}';END IF;
  UPDATE public.roam_delivery_jobs SET state='sending',claim=worker,lease_until=clock_timestamp()+interval '30 seconds' WHERE token=j.token;
  RETURN jsonb_build_object('token',j.token,'recipient',j.viewer);
 END IF;
 SELECT * INTO j FROM public.roam_delivery_jobs WHERE token=offer FOR UPDATE;
 IF NOT FOUND OR j.state<>'sending' OR j.claim IS DISTINCT FROM worker OR j.lease_until<=clock_timestamp() THEN RETURN '{"error":"claim_lost"}';END IF;
 IF op='authorize' THEN
  peek:=public.roam_recovery_action(j.viewer,'inspect',jsonb_build_object('token',offer));
  RETURN jsonb_build_object('allowed',NOT(peek?'error'));
 ELSIF op='accepted' AND nullif(btrim(proof),'') IS NOT NULL THEN UPDATE public.roam_delivery_jobs SET state='accepted',provider_receipt=proof WHERE token=offer;
 ELSIF op='suppressed' THEN UPDATE public.roam_delivery_jobs SET state='suppressed' WHERE token=offer;
 ELSE RETURN '{"error":"invalid_resolution"}'; END IF;
 RETURN jsonb_build_object('state',op);
END $$;
REVOKE ALL ON FUNCTION public.roam_command_access(public.roam_occurrences,uuid,text,uuid),public.roam_supersede_filed(),public.roam_recovery_room(uuid,integer,timestamptz,integer),
 public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb),public.roam_recovery_action(uuid,text,jsonb),public.roam_delivery_step(text,uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_recovery_action(uuid,text,jsonb), public.roam_delivery_step(text,uuid,uuid,text) TO service_role;
COMMIT;
