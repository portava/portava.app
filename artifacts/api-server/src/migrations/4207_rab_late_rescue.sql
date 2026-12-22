BEGIN;

-- Operations publishes the cutoff by market and service. Each reported delay
-- freezes the applicable deadline, capped by the original appointment finish.
CREATE TABLE public.rab_rescue_policies (
  market text NOT NULL, service text NOT NULL, version bigint NOT NULL CHECK(version>0),
  wait_seconds integer NOT NULL CHECK(wait_seconds>0), effective_from timestamptz NOT NULL,
  effective_to timestamptz CHECK(effective_to>effective_from), approval_reference text NOT NULL CHECK(btrim(approval_reference)<>''),
  PRIMARY KEY(market,service,version),
  EXCLUDE USING gist (market WITH =,service WITH =,tstzrange(effective_from,effective_to,'[)') WITH &&)
);
CREATE FUNCTION public.rab_rescue_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$ SELECT clock_timestamp() $$;
CREATE FUNCTION public.rab_rescue_policy_at(p_market text,p_service text,p_at timestamptz)
RETURNS TABLE(version bigint,wait_seconds integer,approval_reference text) LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT p.version,p.wait_seconds,p.approval_reference FROM public.rab_rescue_policies p WHERE (p.market,p.service)=(p_market,p_service)
    AND tstzrange(p.effective_from,p.effective_to,'[)') @> p_at
$$;
REVOKE ALL ON FUNCTION public.rab_rescue_now(), public.rab_rescue_policy_at(text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_rescue_now(), public.rab_rescue_policy_at(text,text,timestamptz) TO service_role;
CREATE TABLE public.rab_late_rescues (
  offer_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id),
  revision integer NOT NULL DEFAULT 1, generation integer NOT NULL,
  reported_at timestamptz NOT NULL, eta timestamptz, cutoff timestamptz NOT NULL,
  policy_version bigint NOT NULL, policy_reference text, hard_return_at timestamptz NOT NULL,
  withdrawn boolean NOT NULL DEFAULT false,
  close_reason text CHECK(close_reason IN ('cutoff_elapsed','traveler_closed','replacement_confirmed')),
  outcome text NOT NULL DEFAULT 'waiting' CHECK(outcome IN ('waiting','closed','replaced','met')),
  successor uuid REFERENCES public.rent_buddy_bookings(id), closed_at timestamptz,
  finance_state text CHECK(finance_state IN ('released','reconcile','requested','refunded','payment_review','cash_review')),
  retry_at timestamptz
);
CREATE INDEX rab_rescue_due ON public.rab_late_rescues(cutoff) WHERE outcome='waiting';
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_rescue_of uuid REFERENCES public.rent_buddy_bookings(id),
  ADD COLUMN rab_rescue_revision integer;
ALTER TABLE public.rab_late_rescues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_rescue_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_late_rescues,public.rab_rescue_policies FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_late_rescues,public.rab_rescue_policies TO service_role;

-- The authenticated Buddy's reported ETA is advisory. Editing it invalidates
-- outstanding proposals. The deadline is fixed when the case opens.
CREATE FUNCTION public.rab_report_delay(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer,p_eta timestamptz)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz; deadline timestamptz; policy record;
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND p.user_id=p_actor FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  stamp:=public.rab_rescue_now();
  IF b.rab_generation IS DISTINCT FROM p_generation OR b.rab_request_id IS NULL OR b.started_at IS NOT NULL
    OR b.status NOT IN ('scheduled','confirmed') OR stamp<b.rab_starts_at THEN RAISE EXCEPTION 'rescue_changed'; END IF;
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

-- Cash evidence and card attempts can coexist. Card settlement follows the
-- payment owner's actual attempts and refunds, including a cancellation owed
-- after a locally failed attempt. Cash acknowledgments never settle a card.
CREATE FUNCTION public.rab_rescue_finance_state(b public.rent_buddy_bookings)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state IN ('disputed','reversed')) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id
      WHERE p.booking_id=b.id AND p.state<>'refunded' AND r.state IN ('requested','pending','succeeded')) THEN 'requested'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND
      (provider_cancel_owed OR state NOT IN ('canceled','failed','refunded'))) THEN 'reconcile'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state='refunded') THEN 'refunded'
    WHEN b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler THEN 'cash_review'
    ELSE 'released' END
$$;
REVOKE ALL ON FUNCTION public.rab_rescue_finance_state(public.rent_buddy_bookings) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_rescue_finance_state(public.rent_buddy_bookings) TO service_role;

-- Called with the booking and case locked. No Trust or no-show event is
-- created. Finance reconciles actual attempts. A cash claim requires review.
CREATE FUNCTION public.rab_end_unserved(b public.rent_buddy_bookings,p_outcome text,p_successor uuid,p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE stamp timestamptz:=public.rab_rescue_now(); money text;
BEGIN
  IF b.started_at IS NOT NULL OR (b.status NOT IN ('confirmed','scheduled') AND NOT
    (b.status IN ('cancelled','cancelled_by_buddy') AND EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=b.id AND withdrawn)))
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  money:=public.rab_rescue_finance_state(b);
  IF p_outcome='replaced' AND (money NOT IN ('released','refunded') OR b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler) THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
  UPDATE public.rab_late_rescues SET outcome=p_outcome,close_reason=p_reason,closed_at=stamp,successor=p_successor,
    finance_state=money,retry_at=stamp WHERE offer_id=b.id AND outcome='waiting';
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  UPDATE public.message_thread_members SET left_at=stamp WHERE thread_id=b.telegraph_thread_id AND left_at IS NULL
    AND user_id=(SELECT user_id FROM public.rent_buddy_profiles WHERE id=b.buddy_id);
  UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=stamp,rab_quote_retired=true,
    rab_generation=b.rab_generation+1 WHERE id=b.id;
  -- An earlier withdrawal already made the plan tentative. Clear the old plan
  -- on final closure, but never overwrite a newer confirmed assignment.
  UPDATE public.rab_trip_projections SET generation=b.rab_generation+1,active=false,pending=true,retry_at=stamp
    WHERE request_id=b.rab_request_id AND offer_id=b.id AND generation<=b.rab_generation+1;
END $$;

CREATE FUNCTION public.rab_close_late_rescue(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_offer AND traveler_id=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  IF NOT FOUND OR (c.generation,c.revision) IS DISTINCT FROM (p_generation,p_revision) THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF c.outcome='closed' THEN RETURN 'closed'; END IF;
  IF b.rab_generation<>c.generation THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  PERFORM public.rab_end_unserved(b,'closed',NULL,
    CASE WHEN public.rab_rescue_now()>=c.cutoff THEN 'cutoff_elapsed' ELSE 'traveler_closed' END);
  RETURN 'closed';
END $$;

CREATE FUNCTION public.rab_expire_late_rescues() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; changed integer:=0;
BEGIN
  FOR b IN SELECT bk.* FROM public.rab_late_rescues c JOIN public.rent_buddy_bookings bk ON bk.id=c.offer_id
    WHERE c.outcome='waiting' AND c.cutoff<=public.rab_rescue_now() AND (bk.status IN ('scheduled','confirmed') OR c.withdrawn AND bk.status IN ('cancelled','cancelled_by_buddy'))
      AND bk.started_at IS NULL AND bk.rab_generation=c.generation
    ORDER BY c.cutoff,c.offer_id LIMIT 50 FOR UPDATE OF bk SKIP LOCKED LOOP
    PERFORM public.rab_end_unserved(b,'closed',NULL,'cutoff_elapsed'); changed:=changed+1;
  END LOOP;
  UPDATE public.rent_buddy_bookings proposal SET status='expired',rab_quote_retired=true,rab_accepted_version=NULL
    WHERE proposal.id IN (SELECT pending.id FROM public.rent_buddy_bookings pending
      JOIN public.rab_late_rescues c ON c.offer_id=pending.rab_rescue_of
      WHERE pending.status='requested' AND (pending.expires_at<=public.rab_rescue_now() OR c.outcome<>'waiting' OR pending.rab_rescue_revision<>c.revision OR c.cutoff<=public.rab_rescue_now())
      ORDER BY pending.id LIMIT 100 FOR UPDATE OF pending SKIP LOCKED);
  RETURN changed;
END $$;

-- The existing pre-start release remains authoritative. If a market has a
-- configured cutoff, its unserved occurrence stays recoverable after start.
CREATE FUNCTION public.rab_record_released_rescue() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE deadline timestamptz; policy record;
BEGIN
  IF NEW.rab_request_id IS NULL THEN RETURN NULL; END IF;
  IF OLD.status IN ('scheduled','confirmed') AND NEW.status='cancelled_by_buddy' AND OLD.started_at IS NULL THEN
    SELECT * INTO policy FROM public.rab_rescue_policy_at(NEW.city,NEW.category,NEW.rab_starts_at);
    IF FOUND THEN
      deadline:=least(NEW.rab_starts_at+make_interval(secs=>policy.wait_seconds),NEW.rab_starts_at+NEW.duration_h*interval '1 hour');
      INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,withdrawn,hard_return_at,policy_version,policy_reference)
      VALUES(NEW.id,NEW.rab_generation,public.rab_rescue_now(),deadline,true,NEW.rab_starts_at+NEW.duration_h*interval '1 hour',policy.version,policy.approval_reference) ON CONFLICT DO NOTHING; END IF;
  ELSIF NEW.status IN ('scheduled','confirmed') AND OLD.status='requested' AND NEW.rab_supersedes IS NOT NULL THEN
    UPDATE public.rab_late_rescues c SET outcome='replaced',close_reason='replacement_confirmed',successor=NEW.id,closed_at=public.rab_rescue_now()
      FROM public.rent_buddy_bookings original WHERE c.offer_id=original.id AND original.rab_request_id=NEW.rab_request_id
      AND c.withdrawn AND c.outcome='waiting';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER rab_record_released_rescue AFTER UPDATE OF status ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.rab_record_released_rescue();

-- After the scheduled start, a Buddy may explicitly release unserved work
-- under a case. This is separate from the reference's pre-start release action.
CREATE FUNCTION public.rab_withdraw_unserved(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues;
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND p.user_id=p_actor FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  IF FOUND AND c.withdrawn AND c.revision=p_revision+1 AND b.rab_generation=p_generation+1 THEN RETURN; END IF;
  IF b.started_at IS NOT NULL OR b.status NOT IN ('scheduled','confirmed') OR b.rab_generation<>p_generation
    OR NOT FOUND OR c.revision<>p_revision OR c.outcome<>'waiting' OR public.rab_rescue_now()>=c.cutoff THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  UPDATE public.rab_late_rescues SET withdrawn=true,eta=NULL,revision=revision+1,generation=generation+1 WHERE offer_id=b.id;
  UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=public.rab_rescue_now(),rab_quote_retired=true,
    rab_generation=rab_generation+1 WHERE id=b.id;
  UPDATE public.message_thread_members SET left_at=public.rab_rescue_now() WHERE thread_id=b.telegraph_thread_id AND user_id=p_actor AND left_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.rab_withdraw_unserved(uuid,uuid,integer,integer),public.rab_record_released_rescue() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_withdraw_unserved(uuid,uuid,integer,integer) TO service_role;

-- A traveler can tighten their own return deadline. It can never extend an
-- operator cutoff or an already accepted finish.
CREATE FUNCTION public.rab_shorten_rescue(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer,p_return timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_offer AND traveler_id=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  UPDATE public.rab_late_rescues SET hard_return_at=p_return,cutoff=least(cutoff,p_return),revision=revision+1
    WHERE offer_id=b.id AND outcome='waiting' AND revision=p_revision AND generation=p_generation
    AND b.rab_generation=p_generation AND public.rab_rescue_now()<cutoff AND p_return>public.rab_rescue_now() AND p_return<hard_return_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.rab_shorten_rescue(uuid,uuid,integer,integer,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_shorten_rescue(uuid,uuid,integer,integer,timestamptz) TO service_role;

-- A rescue proposal is a separate reviewed offer for a future, full available
-- interval. It may shorten duration with both parties' consent. Nothing can
-- extend the original fixed finish or relax the original matching criteria.
CREATE FUNCTION public.rab_guard_late_rescue() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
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
      WHERE q.rab_request_id=NEW.rab_request_id AND previous.withdrawn AND (previous.outcome='closed' OR previous.outcome='waiting' AND previous.cutoff<=public.rab_rescue_now()))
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
    NEW.expires_at<=stamp OR stamp<b.rab_starts_at OR stamp>=c.cutoff OR NEW.rab_starts_at<=stamp OR NEW.rab_starts_at>c.cutoff OR
    NEW.rab_starts_at+NEW.duration_h*interval '1 hour'>c.hard_return_at OR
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
    NEW.rab_quote_version:=b.rab_quote_version+1;
  ELSIF NEW.status IN ('scheduled','confirmed') THEN
    PERFORM public.rab_end_unserved(b,'replaced',NEW.id,'replacement_confirmed');
  END IF;
  RETURN NEW;
END $$;
-- Runs after rab_apply_quote_guard and before the assignment is visible.
CREATE TRIGGER rab_guard_late_rescue BEFORE INSERT OR UPDATE ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.rab_guard_late_rescue();

CREATE FUNCTION public.rab_late_rescue_view(p_actor uuid,p_offer uuid)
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
      AND a.terms_digest<>o.terms_digest AND o.terms-'start'-'end'=a.terms-'start'-'end' AND a.issued_at<=extract(epoch FROM stamp)
      AND a.expires_at>extract(epoch FROM stamp) AND (a.terms->>'start')::bigint>extract(epoch FROM stamp)
      AND (a.terms->>'start')::bigint<=extract(epoch FROM c.cutoff)
      AND (a.terms->>'end')::bigint<=extract(epoch FROM c.hard_return_at);
  END IF;
  RETURN jsonb_build_object('outcome',CASE WHEN c.outcome='waiting' AND c.cutoff<=stamp THEN 'closing' ELSE c.outcome END,'withdrawn',c.withdrawn,'reason',c.close_reason,'revision',c.revision,'generation',c.generation,'reportedAt',c.reported_at,
    'cashReported',coalesce(b.cash_balance_confirmed_by_buddy,false) OR coalesce(b.cash_balance_confirmed_by_traveler,false),
    'eta',c.eta,'cutoff',c.cutoff,'finish',c.hard_return_at,'originalDurationH',b.duration_h,
    'asOf',stamp,'successor',CASE WHEN p_actor=b.traveler_id THEN c.successor END,'financeState',CASE WHEN c.finance_state IS NOT NULL THEN public.rab_rescue_finance_state(b) END,'zone',b.rab_zone,'meetingLabel',b.rab_meeting_label,
    'pools',coalesce(pools,'[]'::jsonb),'served',coalesce((SELECT jsonb_agg(DISTINCT r.buddy_id) FROM
      public.rent_buddy_bookings q JOIN public.rab_action_receipts r ON r.booking_id=q.id
      WHERE q.rab_request_id=b.rab_request_id AND r.action='confirm'),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.rab_end_unserved(public.rent_buddy_bookings,text,uuid,text), public.rab_guard_late_rescue(),
  public.rab_report_delay(uuid,uuid,integer,integer,timestamptz),public.rab_close_late_rescue(uuid,uuid,integer,integer),
  public.rab_expire_late_rescues(),public.rab_late_rescue_view(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_end_unserved(public.rent_buddy_bookings,text,uuid,text),
  public.rab_report_delay(uuid,uuid,integer,integer,timestamptz),public.rab_close_late_rescue(uuid,uuid,integer,integer),
  public.rab_expire_late_rescues(),public.rab_late_rescue_view(uuid,uuid) TO service_role;

-- Payment webhooks remain authoritative. A later capture or dispute reopens
-- reconciliation even if the original close found no collectible balance.
CREATE FUNCTION public.rab_rescue_payment_changed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.rab_late_rescues SET finance_state='reconcile',retry_at=public.rab_rescue_now()
    WHERE offer_id=NEW.booking_id AND outcome IN ('closed','replaced');
  RETURN NULL;
END $$;
CREATE TRIGGER rab_rescue_payment_changed AFTER INSERT OR UPDATE OF state,provider_cancel_owed ON public.rent_buddy_booking_payments
FOR EACH ROW EXECUTE FUNCTION public.rab_rescue_payment_changed();

CREATE FUNCTION public.rab_claim_rescue_finance() RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_late_rescues; b public.rent_buddy_bookings; next_state text;
BEGIN
  SELECT * INTO c FROM public.rab_late_rescues WHERE finance_state IN ('reconcile','requested') AND retry_at<=public.rab_rescue_now()
    ORDER BY retry_at,offer_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=c.offer_id;
  next_state:=public.rab_rescue_finance_state(b);
  UPDATE public.rab_late_rescues SET finance_state=next_state,retry_at=public.rab_rescue_now()+interval '2 minutes' WHERE offer_id=b.id;
  RETURN jsonb_build_object('offerId',b.id,'traveler',b.traveler_id,'state',next_state);
END $$;
REVOKE ALL ON FUNCTION public.rab_claim_rescue_finance(),public.rab_rescue_payment_changed() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_claim_rescue_finance() TO service_role;

-- Pending rescue proposals are visible to their parties through booking detail.
-- Historical recovery resolves only to the current assignment.
CREATE OR REPLACE FUNCTION public.rab_recovery_snapshot(p_viewer uuid, p_offer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE
  logical_request uuid;
  current_offer public.rent_buddy_bookings;
  inventory jsonb;
  candidates jsonb;
  mode text;
BEGIN
  SELECT rab_request_id INTO logical_request FROM public.rent_buddy_bookings
    WHERE id=p_offer AND traveler_id=p_viewer;
  IF logical_request IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT current_offer FROM public.rent_buddy_bookings
    WHERE rab_request_id=logical_request AND traveler_id=p_viewer
      AND (rab_rescue_of IS NULL OR confirmed_at IS NOT NULL)
    ORDER BY rab_quote_version DESC LIMIT 1;
  IF current_offer.id<>p_offer THEN RETURN jsonb_build_object('currentOfferId',current_offer.id); END IF;

  IF current_offer.rab_starts_at > statement_timestamp() THEN
    IF current_offer.status IN ('scheduled','confirmed') THEN mode:='preview';
    ELSIF current_offer.status IN ('requested','declined','expired','cancelled_by_buddy') THEN mode:='review';
    END IF;
  END IF;
  IF mode IS NULL THEN RETURN jsonb_build_object('currentOfferId',p_offer,'mode','closed'); END IF;

  inventory:=public.rab_read_inventory(p_viewer,current_offer.rab_terms_digest);
  IF inventory IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(c ORDER BY c->>'id'),'[]'::jsonb) INTO candidates
    FROM jsonb_array_elements(inventory->'candidates') c
    WHERE NOT EXISTS (
      SELECT FROM public.rent_buddy_bookings b JOIN public.rab_action_receipts r ON r.booking_id=b.id
      WHERE b.rab_request_id=logical_request AND r.action='confirm' AND r.buddy_id=(c->>'id')::uuid
    );
    inventory:=jsonb_set(inventory,'{candidates}',candidates);
  END IF;
  RETURN jsonb_build_object('currentOfferId',p_offer,'mode',mode,
    'termsDigest',current_offer.rab_terms_digest,'quoteVersion',current_offer.rab_quote_version,
    'generation',current_offer.rab_generation,'zone',current_offer.rab_zone,
    'meetingLabel',current_offer.rab_meeting_label,'inventory',inventory);
END;
$$;
COMMIT;
