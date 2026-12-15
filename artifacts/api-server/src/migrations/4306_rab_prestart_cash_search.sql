BEGIN;
-- A market explicitly opts its versioned Operations policy into pre-service cash search.
ALTER TABLE public.rab_rescue_policies ADD COLUMN prestart_cash boolean NOT NULL DEFAULT false;
ALTER TABLE public.rab_late_rescues ADD COLUMN arrival_by timestamptz, ADD COLUMN dispatch_at timestamptz;
CREATE INDEX rab_cash_dispatch ON public.rab_late_rescues(dispatch_at NULLS FIRST) WHERE outcome='waiting' AND arrival_by IS NOT NULL;
CREATE TABLE public.rab_rescue_responses(
 offer uuid NOT NULL REFERENCES public.rab_late_rescues(offer_id),revision integer NOT NULL,
 buddy uuid NOT NULL REFERENCES public.rent_buddy_profiles(id),digest text NOT NULL,proof text NOT NULL,
 expires timestamptz NOT NULL,starts timestamptz NOT NULL,price bigint NOT NULL,source_version bigint NOT NULL,provider_version bigint NOT NULL,responded boolean NOT NULL DEFAULT false,responded_by uuid,answered_at timestamptz,
 PRIMARY KEY(offer,revision,buddy,digest)
);
ALTER TABLE public.rab_rescue_responses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_rescue_responses FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX rab_rescue_response_inbox ON public.rab_rescue_responses(buddy,expires);
CREATE FUNCTION public.rab_prestart_cash_terms(b public.rent_buddy_bookings) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce(b.payment_mode='deposit_plus_cash' AND b.deposit_usd=0 AND b.cash_balance_usd=b.total_usd,false)
 AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id)
$$;
CREATE FUNCTION public.rab_prestart_cash_deadlines() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; policy public.rab_rescue_policies;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.offer_id;
 IF NEW.reported_at>=b.rab_starts_at OR NOT public.rab_prestart_cash_terms(b) THEN RETURN NEW; END IF;
 SELECT * INTO policy FROM public.rab_rescue_policies WHERE market=b.city AND service=b.category AND version=NEW.policy_version AND prestart_cash;
 IF FOUND THEN
  NEW.arrival_by:=least(NEW.reported_at+interval '1 hour',NEW.hard_return_at);
  NEW.cutoff:=least(NEW.reported_at+interval '30 minutes',NEW.reported_at+make_interval(secs=>policy.wait_seconds),NEW.arrival_by);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_prestart_cash_deadlines BEFORE INSERT ON public.rab_late_rescues FOR EACH ROW EXECUTE FUNCTION public.rab_prestart_cash_deadlines();
CREATE FUNCTION public.rab_prestart_wait(p_actor uuid,p_offer uuid,p_generation int,p_revision int,minutes int)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_offer AND traveler_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
 SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=p_offer FOR UPDATE;
 stamp:=public.rab_rescue_now();
 IF NOT FOUND OR c.arrival_by IS NULL OR c.revision<>p_revision OR b.rab_generation<>p_generation OR c.generation<>p_generation OR
 c.outcome<>'waiting' OR stamp>=c.cutoff OR minutes IS NULL OR minutes NOT BETWEEN 1 AND 1440 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 UPDATE public.rab_late_rescues SET arrival_by=least(stamp+make_interval(mins=>minutes),hard_return_at),
 cutoff=least(c.cutoff,stamp+make_interval(mins=>minutes)),revision=revision+1,dispatch_at=NULL WHERE offer_id=p_offer;
END $$;
CREATE FUNCTION public.rab_publish_rescue_signals(p_actor uuid,p_offer uuid,p_revision int,options jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_late_rescues; stamp timestamptz;
BEGIN
 PERFORM 1 FROM public.rent_buddy_bookings WHERE id=p_offer AND traveler_id=p_actor FOR SHARE;
 IF NOT FOUND THEN RETURN '[]'; END IF;
 SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=p_offer FOR UPDATE;
 stamp:=public.rab_rescue_now();
 IF NOT FOUND OR c.arrival_by IS NULL OR c.revision<>p_revision OR c.outcome<>'waiting' OR c.cutoff<=stamp THEN RETURN '[]'; END IF;
 DELETE FROM public.rab_rescue_responses r WHERE r.offer=p_offer AND (r.revision<>c.revision OR NOT EXISTS
  (SELECT FROM jsonb_array_elements(options) o WHERE (o->>'buddyId')::uuid=r.buddy AND o->>'termsDigest'=r.digest AND o->>'proof'=r.proof));
 INSERT INTO public.rab_rescue_responses(offer,revision,buddy,digest,proof,expires,starts,price,source_version,provider_version)
 SELECT p_offer,c.revision,p.id,o->>'termsDigest',o->>'proof',least(c.cutoff,to_timestamp((o->>'reviewBy')::bigint)),
 to_timestamp((o->>'start')::bigint),(o->>'totalMinor')::bigint,(o->>'sourceVersion')::bigint,(o->>'providerVersion')::bigint FROM jsonb_array_elements(options) o
 JOIN public.rent_buddy_profiles p ON p.id=(o->>'buddyId')::uuid
 WHERE to_timestamp((o->>'reviewBy')::bigint)>stamp AND to_timestamp((o->>'start')::bigint)<=c.arrival_by
 AND to_timestamp((o->>'end')::bigint)<=c.hard_return_at
 ON CONFLICT(offer,revision,buddy,digest) DO UPDATE SET expires=excluded.expires;
 UPDATE public.rab_late_rescues SET dispatch_at=stamp WHERE offer_id=p_offer;
 RETURN coalesce((SELECT jsonb_agg(r.proof) FROM public.rab_rescue_responses r WHERE r.offer=p_offer AND r.revision=c.revision AND r.responded AND r.expires>stamp),'[]');
END $$;
-- Re-read the same scoped inventory on inbox reads and replies. Blocks, occupancy,
-- a new provider revision or a stale ETA can withdraw a previously delivered alert.
CREATE FUNCTION public.rab_signal_current(r public.rab_rescue_responses,viewer uuid,stamp timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rab_read_inventory(viewer,r.digest) inv
 CROSS JOIN LATERAL jsonb_array_elements(inv->'candidates') c
 WHERE (inv->>'sourceVersion')::bigint=r.source_version AND (c->>'provider_version')::bigint=r.provider_version
 AND c->>'id'=r.buddy::text AND (c->>'eta_as_of')::bigint BETWEEN floor(extract(epoch FROM stamp))::bigint-900 AND floor(extract(epoch FROM stamp))::bigint
 AND (c->>'eta_s')::bigint>=0 AND stamp+make_interval(secs=>(c->>'eta_s')::int)<=r.starts);
$$;
REVOKE ALL ON FUNCTION public.rab_signal_current(public.rab_rescue_responses,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rab_rescue_inbox(p_actor uuid,p_offer uuid,p_proof text,accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_late_rescues; stamp timestamptz;
BEGIN
 IF p_offer IS NOT NULL THEN
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=p_offer FOR UPDATE;
  stamp:=public.rab_rescue_now();
  UPDATE public.rab_rescue_responses r SET responded=accept,responded_by=p_actor,answered_at=stamp FROM public.rent_buddy_profiles b WHERE r.offer=c.offer_id AND r.revision=c.revision
   AND c.outcome='waiting' AND c.cutoff>stamp AND r.expires>stamp AND r.proof=p_proof AND r.buddy=b.id AND b.user_id=p_actor AND public.rab_signal_current(r,(SELECT traveler_id FROM public.rent_buddy_bookings WHERE id=c.offer_id),stamp);
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('offer',r.offer,'proof',r.proof,'start',r.starts,'expires',r.expires,
  'price',r.price,'party',bk.group_size,'meeting',bk.rab_meeting_label,'end',to_timestamp((batch.terms->>'end')::bigint),'service',bk.category,'market',bk.city,'responded',r.responded) ORDER BY r.expires,r.offer,r.digest)
  FROM public.rab_rescue_responses r JOIN public.rent_buddy_profiles b ON b.id=r.buddy
  JOIN public.rab_late_rescues s ON s.offer_id=r.offer AND s.revision=r.revision JOIN public.rent_buddy_bookings bk ON bk.id=r.offer
  JOIN public.rab_inventory_batches batch ON batch.viewer_id=bk.traveler_id AND batch.terms_digest=r.digest
  WHERE b.user_id=p_actor AND public.rab_signal_current(r,bk.traveler_id,public.rab_rescue_now()) AND s.outcome='waiting' AND least(s.cutoff,r.expires)>public.rab_rescue_now()),'[]');
END $$;
CREATE FUNCTION public.rab_cash_search_queue() RETURNS TABLE(offer uuid,traveler uuid) LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT c.offer_id,b.traveler_id FROM public.rab_late_rescues c JOIN public.rent_buddy_bookings b ON b.id=c.offer_id
 WHERE c.arrival_by IS NOT NULL AND c.outcome='waiting' AND c.cutoff>public.rab_rescue_now()
 ORDER BY c.dispatch_at NULLS FIRST,c.cutoff,c.offer_id LIMIT 100
$$;
REVOKE ALL ON FUNCTION public.rab_prestart_cash_terms(public.rent_buddy_bookings),public.rab_prestart_cash_deadlines(),public.rab_prestart_wait(uuid,uuid,int,int,int),
 public.rab_publish_rescue_signals(uuid,uuid,int,jsonb),public.rab_rescue_inbox(uuid,uuid,text,boolean),public.rab_cash_search_queue() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_prestart_cash_terms(public.rent_buddy_bookings),public.rab_prestart_wait(uuid,uuid,int,int,int),
 public.rab_publish_rescue_signals(uuid,uuid,int,jsonb),public.rab_rescue_inbox(uuid,uuid,text,boolean),public.rab_cash_search_queue() TO service_role;
CREATE OR REPLACE FUNCTION public.rab_report_delay(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer,p_eta timestamptz)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz; deadline timestamptz; policy record;
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND p.user_id=p_actor FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  stamp:=public.rab_rescue_now();
  IF b.rab_generation IS DISTINCT FROM p_generation OR b.rab_request_id IS NULL OR b.started_at IS NOT NULL
    OR b.status NOT IN ('scheduled','confirmed') OR (stamp<b.rab_starts_at AND (p_eta IS NULL OR p_eta<=b.rab_starts_at OR NOT public.rab_prestart_cash_terms(b))) THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF stamp<b.rab_starts_at AND NOT EXISTS(SELECT FROM public.rab_rescue_policies p WHERE p.market=b.city AND p.service=b.category
    AND p.prestart_cash AND tstzrange(p.effective_from,p.effective_to,'[)') @> b.rab_starts_at) THEN RAISE EXCEPTION 'rescue_policy_unavailable'; END IF;
  IF p_eta IS NOT NULL AND (NOT isfinite(p_eta) OR p_eta<stamp) THEN RAISE EXCEPTION 'invalid_eta'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  IF FOUND THEN
    IF c.revision<>p_revision OR c.outcome<>'waiting' OR stamp>=c.cutoff THEN RAISE EXCEPTION 'rescue_changed'; END IF;
    UPDATE public.rab_late_rescues SET eta=p_eta,reported_at=stamp,revision=revision+1 WHERE offer_id=b.id RETURNING revision INTO p_revision;
  ELSE
    IF p_revision<>0 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
    SELECT * INTO policy FROM public.rab_rescue_policy_at(b.city,b.category,b.rab_starts_at);
    IF FOUND THEN deadline:=least(b.rab_starts_at+make_interval(secs=>policy.wait_seconds),b.rab_starts_at+b.duration_h*interval '1 hour'); END IF;
    IF deadline IS NULL THEN RAISE EXCEPTION 'rescue_policy_unavailable'; END IF;
    INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,eta,cutoff,hard_return_at,policy_version,policy_reference)
      VALUES(b.id,b.rab_generation,stamp,p_eta,deadline,b.rab_starts_at+b.duration_h*interval '1 hour',policy.version,policy.approval_reference);
    p_revision:=1;
  END IF;
  RETURN p_revision;
END $$;
CREATE OR REPLACE FUNCTION public.rab_guard_late_rescue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz;
BEGIN
  IF NEW.rab_quote_version IS NULL AND NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.rab_rescue_of,NEW.rab_rescue_revision) IS DISTINCT FROM
    (OLD.rab_rescue_of,OLD.rab_rescue_revision) THEN RAISE EXCEPTION 'immutable_appointment_terms'; END IF;
  IF TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('scheduled','confirmed') AND NEW.status NOT IN ('disputed') AND
     EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=OLD.id AND outcome='waiting' AND NOT withdrawn) THEN
    -- Only the rescue transaction can end the delayed assignment. Service was
    -- never verified, and a one-sided start cannot attest to a meetup.
    RAISE EXCEPTION 'rescue_review_required';
  END IF;
  IF TG_OP='INSERT' AND NEW.rab_supersedes IS NOT NULL AND EXISTS(
    SELECT FROM public.rent_buddy_bookings WHERE id=NEW.rab_supersedes AND rab_rescue_of IS NOT NULL AND confirmed_at IS NULL)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='UPDATE' AND OLD.status='requested' AND NEW.status IN ('scheduled','confirmed') AND
    NEW.rab_supersedes IS NOT NULL AND EXISTS(SELECT FROM public.rab_late_rescues previous JOIN public.rent_buddy_bookings q ON q.id=previous.offer_id
      WHERE q.rab_request_id=NEW.rab_request_id AND previous.withdrawn AND (previous.arrival_by IS NOT NULL OR previous.outcome='closed' OR previous.outcome='waiting' AND previous.cutoff<=public.rab_rescue_now()))
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NOT (OLD.status='requested' AND
    (NEW.status IN ('scheduled','confirmed') OR NEW.rab_accepted_version IS DISTINCT FROM OLD.rab_accepted_version AND NEW.rab_accepted_version IS NOT NULL))
    THEN RETURN NEW; END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.rab_rescue_of AND traveler_id=NEW.traveler_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  stamp:=public.rab_rescue_now();
  IF NOT FOUND OR c.outcome<>'waiting' OR c.revision IS DISTINCT FROM NEW.rab_rescue_revision OR
    c.generation<>b.rab_generation OR b.started_at IS NOT NULL OR (b.status NOT IN ('scheduled','confirmed') AND NOT(c.withdrawn AND b.status IN ('cancelled','cancelled_by_buddy'))) OR
    NEW.expires_at<=stamp OR (stamp<b.rab_starts_at AND c.arrival_by IS NULL) OR stamp>=c.cutoff OR NEW.rab_starts_at<=stamp OR NEW.rab_starts_at>coalesce(c.arrival_by,c.cutoff) OR
    NEW.rab_starts_at+NEW.duration_h*interval '1 hour'>c.hard_return_at OR
    (c.arrival_by IS NOT NULL AND (NOT public.rab_prestart_cash_terms(NEW) OR NOT EXISTS(
      SELECT FROM public.rab_rescue_responses response WHERE response.offer=b.id AND response.revision=c.revision AND response.responded AND public.rab_signal_current(response,b.traveler_id,stamp)
      AND response.buddy=NEW.buddy_id AND response.digest=NEW.rab_terms_digest AND response.starts=NEW.rab_starts_at
      AND response.source_version=NEW.rab_source_version AND response.provider_version=NEW.rab_provider_version
      AND response.price=NEW.reviewed_total_minor AND response.expires>stamp))) OR
    NEW.duration_h>b.duration_h OR NEW.rab_terms_digest IS NULL OR NEW.rab_quote_version IS NULL OR
    NEW.rab_supersedes IS NOT NULL OR
    (NEW.trip_id,NEW.country_code,NEW.group_size,NEW.city,NEW.category,NEW.rab_meeting_label,NEW.rab_zone)
    IS DISTINCT FROM (b.trip_id,b.country_code,b.group_size,b.city,b.category,b.rab_meeting_label,b.rab_zone)
    OR NOT EXISTS(SELECT FROM public.rab_inventory_batches orig JOIN public.rab_inventory_batches alt
      ON alt.viewer_id=orig.viewer_id WHERE orig.viewer_id=b.traveler_id AND orig.terms_digest=b.rab_terms_digest
      AND alt.terms_digest=NEW.rab_terms_digest AND orig.terms-'start'-'end'=alt.terms-'start'-'end')
    OR EXISTS(SELECT FROM public.rent_buddy_bookings q JOIN public.rab_action_receipts r ON r.booking_id=q.id
      WHERE q.rab_request_id=b.rab_request_id AND q.id<>NEW.id AND r.action='confirm' AND r.buddy_id=NEW.buddy_id)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='INSERT' THEN
    NEW.expires_at:=least(NEW.expires_at,NEW.rab_starts_at,to_timestamp(NEW.rab_proof_expires));
    NEW.rab_request_id:=b.rab_request_id; NEW.rab_generation:=b.rab_generation+1;
    NEW.rab_quote_version:=public.rab_next_quote_version(b.rab_request_id,NEW.buddy_id);
  ELSIF EXISTS (SELECT FROM public.rent_buddy_bookings newer
      WHERE newer.rab_request_id=NEW.rab_request_id AND newer.buddy_id=NEW.buddy_id
        AND newer.rab_quote_version>NEW.rab_quote_version) THEN
    RAISE EXCEPTION 'rescue_changed';
  ELSIF NEW.status IN ('scheduled','confirmed') THEN
    PERFORM public.rab_end_unserved(b,'replaced',NEW.id,'replacement_confirmed');
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.rab_late_rescue_view(p_actor uuid,p_offer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; pools jsonb; stamp timestamptz:=public.rab_rescue_now();
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND (bk.traveler_id=p_actor OR p.user_id=p_actor) AND bk.rab_request_id IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unreported','revision',0,'generation',b.rab_generation); END IF;
  IF c.outcome='waiting' AND (b.status IN ('scheduled','confirmed') OR c.withdrawn AND b.status IN ('cancelled','cancelled_by_buddy')) AND c.cutoff>stamp AND b.traveler_id=p_actor THEN
    SELECT jsonb_agg(public.rab_read_inventory(p_actor,a.terms_digest) ORDER BY a.terms_digest) INTO pools
      FROM public.rab_inventory_batches o JOIN public.rab_inventory_batches a ON a.viewer_id=o.viewer_id
      WHERE o.viewer_id=p_actor AND o.terms_digest=b.rab_terms_digest
      AND (c.arrival_by IS NOT NULL OR a.terms_digest<>o.terms_digest) AND o.terms-'start'-'end'=a.terms-'start'-'end' AND a.issued_at<=extract(epoch FROM stamp)
      AND a.expires_at>extract(epoch FROM stamp) AND (a.terms->>'start')::bigint>extract(epoch FROM stamp)
      AND (a.terms->>'start')::bigint<=extract(epoch FROM coalesce(c.arrival_by,c.cutoff))
      AND (a.terms->>'end')::bigint<=extract(epoch FROM c.hard_return_at);
  END IF;
  RETURN jsonb_build_object('outcome',CASE WHEN c.outcome='waiting' AND c.cutoff<=stamp THEN 'closing' ELSE c.outcome END,'withdrawn',c.withdrawn,'reason',c.close_reason,'revision',c.revision,'generation',c.generation,'reportedAt',c.reported_at,
    'travelerView',p_actor=b.traveler_id,'arrivalBy',c.arrival_by,'cashReported',coalesce(b.cash_balance_confirmed_by_buddy,false) OR coalesce(b.cash_balance_confirmed_by_traveler,false),
    'eta',c.eta,'cutoff',c.cutoff,'finish',c.hard_return_at,'originalDurationH',b.duration_h,
    'asOf',stamp,'successor',CASE WHEN p_actor=b.traveler_id THEN c.successor END,'financeState',CASE WHEN c.finance_state IS NOT NULL THEN public.rab_rescue_finance_state(b) END,'zone',b.rab_zone,'meetingLabel',b.rab_meeting_label,
    'pools',coalesce(pools,'[]'::jsonb),'served',coalesce((SELECT jsonb_agg(DISTINCT r.buddy_id) FROM
      public.rent_buddy_bookings q JOIN public.rab_action_receipts r ON r.booking_id=q.id
      WHERE q.rab_request_id=b.rab_request_id AND r.action='confirm'),'[]'::jsonb));
END $$;
-- Reuse the quoted booking owner's consent receipt only when the traveler's checkout
-- is the exact, ordinary service the responding Buddy already agreed to perform.
CREATE FUNCTION public.rab_apply_cash_response() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE response public.rab_rescue_responses;
BEGIN
 IF NEW.rab_rescue_of IS NULL OR NEW.package_id IS NOT NULL OR nullif(trim(NEW.notes),'') IS NOT NULL THEN RETURN NULL; END IF;
 SELECT r.* INTO response FROM public.rab_rescue_responses r JOIN public.rent_buddy_profiles buddy ON buddy.id=r.buddy
 WHERE r.offer=NEW.rab_rescue_of AND r.revision=NEW.rab_rescue_revision AND r.responded AND r.responded_by=buddy.user_id
 AND r.buddy=NEW.buddy_id AND r.digest=NEW.rab_terms_digest AND r.price=NEW.reviewed_total_minor AND r.expires>public.rab_rescue_now();
 IF FOUND THEN
  PERFORM public.rab_quote_action(response.responded_by,NEW.id,NEW.buddy_id,NEW.rab_quote_version,NEW.rab_generation,'accept',
    'cash-rescue:'||NEW.id,response.source_version,floor(extract(epoch FROM response.expires))::bigint,
    response.provider_version,NEW.rab_party_fence);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.rab_apply_cash_response() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_apply_cash_response AFTER INSERT ON public.rent_buddy_bookings FOR EACH ROW
 WHEN (NEW.rab_rescue_of IS NOT NULL) EXECUTE FUNCTION public.rab_apply_cash_response();
COMMIT;
