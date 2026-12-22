-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a
-- disposable bookingOwnerWorld by bookingMaterialChangePolicy.db.test.ts.
--
-- What it is: the booking side of the owner's decisions of 2026-12-22 on changed terms of a confirmed
-- Buddy booking. It records a material change, who is answerable for it, the price before and after,
-- one deadline that later changes never move, the traveller's answer or the expiry, and the cause when
-- the booking is cancelled because of it. It stands on its own and changes no installed function or
-- table. It adds two triggers to rent_buddy_bookings. One only writes this file's own records when a
-- booking is cancelled. The other refuses the start of a service while an answer or a payment that
-- these records ask for is still open; it refuses nothing for a booking without such a record.
--
-- What it is not: it writes no payment, refund, journal or report row and calls no provider. The
-- payment owners read public.rab_material_change_refund_basis and decide the money. It does not change
-- the price of a booking in place either: a reviewed offer cannot change in place, and how an accepted
-- price reaches the booking is the Buddy owner's.
--
-- The rules, each from the owner's decisions:
--   * A change imposed by the Buddy or the platform that the traveller declines, or does not answer in
--     time, cancels the booking with a stored cause. Expiry is treated as declining. Refund basis: full.
--     The booking's status is cancelled_by_traveler in every such case; the record says who imposed
--     the change, so the payment owners must read the cause and not the status alone.
--   * A traveller who cancels the ordinary way while an imposed change is open has declined it: the
--     window ends at that moment with the same cause and a full basis (owner, 2026-12-22). If it was
--     the traveller's own request that was open, the window ends as restored, on the original policy.
--   * The basis is "full" only when this record's closing cancelled the booking, or the traveller
--     cancelled it while the imposed change was open. If the booking had started, or was ended any
--     other way, while the window was open, nothing is cancelled and the record says needs_review
--     with basis "review": a person decides, nothing is automatic.
--   * A change the traveller asked for and then declines, or lets run out, leaves the original booking
--     as it is. Cancelling it afterwards follows its original policy. If the Buddy or the platform
--     imposes a change while that request is open, the window becomes an imposed one.
--   * A change the traveller asked for is recorded only with the Buddy's agreement to it (the Buddy's
--     user is named and stored). A traveller cannot change terms, or lower the price, alone. A lower
--     price from the platform needs the Buddy's agreement too: whether the platform may lower a
--     Buddy's price alone is not decided, so the draft does not allow it.
--   * A lower price with no other change is recorded at once. Nothing is released and nothing waits for
--     an answer. Refund basis: the difference, with the reason price_decreased.
--   * Prices follow on from each other. The price a change is measured from is the price in force: the
--     last one applied or accepted here, and the booking's reviewed total before any. That total is
--     the price of the service: no tip, no tax and no payer fee are in it or in the differences.
--   * A higher price is collected only after the traveller accepted it. This file records the
--     acceptance and collects nothing.
--   * The agreed price and its payment are kept apart (owner, 2026-12-22). Every accepted or applied
--     price has its own payment status, written as a history that is only ever added to. A price that
--     was agreed and not paid is never counted as collected: each new price is measured from the last
--     price this record holds no open payment for (measured_from_minor), which is the price first
--     agreed until the payment owners report otherwise. Above it: payment pending. Equal to it after
--     an unpaid higher price: nothing more is asked once Finance confirms. Below it: a refund is due.
--     No amount outstanding is worked out here. That is Finance's, and taking the money is the
--     capture owner's; both report through rab_material_change_payment.
--   * A new price ends what an earlier one still asked for: that earlier status becomes superseded,
--     and so does everything open when the booking is cancelled. A report that money was taken for a
--     superseded price is kept as it came and changes no status: it is for Finance to reconcile.
--   * A lower price that is still above the measured price asks for a payment the traveller agreed to
--     only through an earlier, higher price. The record names that acceptance (consent_change_id). It
--     is consent to a price. It is not an authorisation to charge: the reduction gives none.
--   * An acceptance names the step the traveller saw. If the terms moved since, it is refused.
--   * A service cannot start while a change waits for its answer or a price waits for its payment.
--   * The deadline is set when the window opens, capped by the start of the service. Later changes in
--     the same window never move it later, whoever makes them. The start is the booking's own instant
--     where it has one. An ordinary booking stores a local date and time without a zone: the caller
--     gives the instant, and without it the earliest instant that local time can be anywhere is used.
--     No window is opened once the start is reached.
--   * A cancellation by expiry is timed at the deadline, when the window ran out, not at the later
--     moment the sweep found it.
--   * Every step can be sent again: a key is stored once, a decided window answers with its outcome,
--     and a booking is cancelled once.

CREATE TABLE public.rab_material_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 initiator text NOT NULL CHECK (initiator IN ('buddy','platform','traveller')),
 original_minor bigint NOT NULL CHECK (original_minor>=0),
 revised_minor bigint NOT NULL CHECK (revised_minor>=0),
 currency text NOT NULL CHECK (currency='USD'),
 opened_at timestamptz NOT NULL,
 -- The start of the service as far as it was known when the record was made: the cap of the deadline.
 starts_at timestamptz,
 deadline timestamptz,
 outcome text NOT NULL DEFAULT 'open' CHECK (outcome IN ('open','accepted','declined','expired','restored','applied','needs_review')),
 decided_at timestamptz,
 decided_by uuid,
 cause text CHECK (cause IN ('material_change_declined','reconfirmation_expired')),
 refund_scope text CHECK (refund_scope IN ('full','difference','original_policy','none','review')),
 refund_reason text CHECK (refund_reason IN ('provider_cancelled','service_unavailable','price_decreased')),
 booking_status_after text,
 -- Whether the service had begun when this was decided, as far as the booking side can tell.
 delivery text CHECK (delivery IN ('not_started','started','unknown')),
 -- The price this one is measured from: the last price with no open payment in this record. Set when
 -- a price is accepted or applied, never afterwards. It says nothing about money collected.
 measured_from_minor bigint CHECK (measured_from_minor>=0),
 -- The traveller's acceptance that covers this price: this record itself when it was accepted, and
 -- for a lower price that still asks for a payment the earlier acceptance of a higher one.
 consent_change_id uuid REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 CHECK ((measured_from_minor IS NOT NULL)=(outcome IN ('accepted','applied'))),
 CHECK (consent_change_id IS NULL OR outcome IN ('accepted','applied')),
 CHECK (outcome<>'accepted' OR consent_change_id=id),
 CHECK ((outcome='open')=(decided_at IS NULL)),
 CHECK ((outcome='open')=(delivery IS NULL)),
 CHECK ((outcome='open')=(refund_scope IS NULL)),
 CHECK (outcome='applied' OR deadline IS NOT NULL),
 CHECK ((cause IS NOT NULL)=(outcome IN ('declined','expired','needs_review'))),
 -- A full refund basis exists only where the booking was cancelled with this record: by its own
 -- closing, or by the traveller's ordinary cancellation while it was open.
 CHECK ((coalesce(refund_scope,'')='full')=(outcome IN ('declined','expired'))),
 CHECK (outcome NOT IN ('declined','expired') OR booking_status_after='cancelled_by_traveler'),
 CHECK ((coalesce(refund_scope,'')='review')=(outcome='needs_review')),
 -- A difference to give back exists only below the measured price, never below a price that was not paid.
 CHECK (outcome NOT IN ('accepted','applied') OR (coalesce(refund_scope,'')='difference')=(revised_minor<measured_from_minor)),
 CHECK (outcome NOT IN ('accepted','applied') OR refund_scope IN ('difference','none')),
 CHECK ((refund_reason IS NOT NULL)=(cause IS NOT NULL OR coalesce(refund_scope,'')='difference')),
 CHECK ((coalesce(refund_reason,'')='price_decreased')=(coalesce(refund_scope,'')='difference'))
);
CREATE UNIQUE INDEX rab_one_open_material_change ON public.rab_material_changes(booking_id) WHERE outcome='open';
CREATE INDEX rab_material_changes_due ON public.rab_material_changes(deadline) WHERE outcome='open';

CREATE TABLE public.rab_material_change_steps (
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 step_no integer NOT NULL CHECK (step_no>=1),
 initiator text NOT NULL CHECK (initiator IN ('buddy','platform','traveller')),
 revised_minor bigint NOT NULL CHECK (revised_minor>=0),
 other_terms boolean NOT NULL,
 reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
 idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),
 recorded_at timestamptz NOT NULL,
 -- The Buddy's user who agreed to a change the traveller asked for. Empty for an imposed change.
 agreed_by uuid,
 CHECK (initiator<>'traveller' OR agreed_by IS NOT NULL),
 CHECK (initiator<>'buddy' OR agreed_by IS NULL),
 PRIMARY KEY (change_id,step_no)
);

-- The payment status of an accepted or applied price, as a history. Rows are only ever added. The
-- status in force is the last row with applied=true. A row with applied=false is a report that came
-- for a price already superseded: it is kept as evidence and changes nothing.
--   pending           an additional payment is asked for and nothing is reported taken
--   processing        the capture owner reports an attempt under way
--   paid              the capture owner reports it captured
--   awaiting_finance  the price is back at the measured price after an unpaid higher one: nothing more
--                     is asked once Finance confirms
--   not_required      Finance confirms that nothing more is owed for this price
--   refund_due        the price is below the measured price
--   superseded        a later price, or the end of the booking, replaced what this one asked for
CREATE TABLE public.rab_material_change_payments (
 change_id uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 event_no integer NOT NULL CHECK (event_no>=1),
 status text NOT NULL CHECK (status IN ('pending','processing','paid','awaiting_finance','not_required','refund_due','superseded')),
 source text NOT NULL CHECK (source IN ('booking','payments','finance')),
 -- The reporter's own reference: a payment, an attempt, a Finance record. Not interpreted here.
 reference text CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
 idempotency_key text UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),
 recorded_at timestamptz NOT NULL,
 applied boolean NOT NULL DEFAULT true,
 from_status text,
 -- For superseded: the record that replaced it. Empty when the booking was cancelled with no change.
 superseded_by uuid REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 CHECK ((source='booking')=(idempotency_key IS NULL)),
 CHECK (source='booking' OR reference IS NOT NULL),
 CHECK (status<>'superseded' OR source='booking'),
 CHECK (applied OR status='paid'),
 PRIMARY KEY (change_id,event_no)
);

ALTER TABLE public.rab_material_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_material_change_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_material_change_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_material_changes,public.rab_material_change_steps,public.rab_material_change_payments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_changes,public.rab_material_change_steps,public.rab_material_change_payments TO service_role;

-- A decided window is a record: the refund is worked out from it. An open one keeps what it was opened
-- with, and its deadline only ever moves earlier.
CREATE FUNCTION public.rab_material_change_fixed() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $fixed$
BEGIN
 IF TG_TABLE_NAME<>'rab_material_changes' OR TG_OP='DELETE' THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF OLD.outcome<>'open' THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF NEW.id<>OLD.id OR NEW.booking_id<>OLD.booking_id OR NEW.original_minor<>OLD.original_minor OR NEW.currency<>OLD.currency
    OR NEW.opened_at<>OLD.opened_at OR NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF NEW.deadline IS NULL OR NEW.deadline>OLD.deadline THEN RAISE EXCEPTION 'reconfirmation_deadline_fixed'; END IF;
 IF OLD.initiator<>'traveller' AND NEW.initiator='traveller' THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 RETURN NEW;
END $fixed$;
REVOKE ALL ON FUNCTION public.rab_material_change_fixed() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_material_change_fixed BEFORE UPDATE OR DELETE ON public.rab_material_changes
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();
CREATE TRIGGER rab_material_change_step_fixed BEFORE UPDATE OR DELETE ON public.rab_material_change_steps
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();
CREATE TRIGGER rab_material_change_payment_fixed BEFORE UPDATE OR DELETE ON public.rab_material_change_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();

-- Had the service begun? From the booking's status, and for a booking not yet marked as started from
-- the time. "unknown" where neither says so: the start is not known, or it was reached.
CREATE FUNCTION public.rab_material_change_delivery(p_status text,p_at timestamptz,p_starts timestamptz) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $delivery$
 SELECT CASE WHEN p_status IN ('in_progress','completed','completed_pending_traveler_confirmation','no_show_pending','disputed') THEN 'started'
   WHEN p_status IN ('confirmed','scheduled') AND p_starts IS NOT NULL AND p_at<p_starts THEN 'not_started' ELSE 'unknown' END
$delivery$;
REVOKE ALL ON FUNCTION public.rab_material_change_delivery(text,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- The payment status in force for a price: the last report that was applied.
CREATE FUNCTION public.rab_material_change_payment_status(p_change uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $status$
 SELECT e.status FROM public.rab_material_change_payments e WHERE e.change_id=p_change AND e.applied ORDER BY e.event_no DESC LIMIT 1
$status$;
REVOKE ALL ON FUNCTION public.rab_material_change_payment_status(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.rab_material_change_state(p_change uuid) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $state$
 SELECT jsonb_build_object('change',c.id,'state',c.outcome,'initiator',c.initiator,'deadline',c.deadline,
   'original_minor',c.original_minor,'revised_minor',c.revised_minor,'cause',c.cause,'refund_scope',c.refund_scope,
   'refund_reason',c.refund_reason,'booking_status',c.booking_status_after,'delivery',c.delivery,
   'steps',(SELECT count(*) FROM public.rab_material_change_steps s WHERE s.change_id=c.id),
   'measured_from_minor',c.measured_from_minor,'consent_change',c.consent_change_id,
   'payment_status',public.rab_material_change_payment_status(c.id))
 FROM public.rab_material_changes c WHERE c.id=p_change
$state$;
REVOKE ALL ON FUNCTION public.rab_material_change_state(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The price a new one is measured from: the last accepted or applied price whose payment is not
-- open (paid, confirmed as not required, or lowered with a refund due), and before any such the
-- price first agreed. A price that was agreed and not paid never counts.
CREATE FUNCTION public.rab_material_change_measured_from(p_booking uuid) RETURNS bigint
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $measured$
 SELECT coalesce(
  (SELECT m.revised_minor FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome IN ('accepted','applied')
     AND public.rab_material_change_payment_status(m.id) IN ('paid','not_required','refund_due') ORDER BY m.seq DESC LIMIT 1),
  (SELECT m.original_minor FROM public.rab_material_changes m WHERE m.booking_id=p_booking ORDER BY m.seq LIMIT 1),
  (SELECT b.reviewed_total_minor FROM public.rent_buddy_bookings b WHERE b.id=p_booking))
$measured$;
REVOKE ALL ON FUNCTION public.rab_material_change_measured_from(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Ends what earlier prices of the booking still ask for. The caller holds the booking's row lock.
CREATE FUNCTION public.rab_material_change_supersede(p_booking uuid,p_by uuid,p_at timestamptz) RETURNS integer
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $supersede$
DECLARE d record; n integer:=0;
BEGIN
 FOR d IN SELECT m.id,public.rab_material_change_payment_status(m.id) AS st FROM public.rab_material_changes m
   WHERE m.booking_id=p_booking AND m.outcome IN ('accepted','applied') AND m.id IS DISTINCT FROM p_by ORDER BY m.seq LOOP
  IF d.st IN ('pending','processing','awaiting_finance') THEN
   INSERT INTO public.rab_material_change_payments(change_id,event_no,status,source,recorded_at,from_status,superseded_by)
    VALUES (d.id,(SELECT count(*)+1 FROM public.rab_material_change_payments WHERE change_id=d.id),'superseded','booking',p_at,d.st,p_by);
   n:=n+1;
  END IF;
 END LOOP;
 RETURN n;
END $supersede$;
REVOKE ALL ON FUNCTION public.rab_material_change_supersede(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- A price was accepted or applied: what earlier prices still asked for ends, and this one gets its
-- first payment status. A price equal to the measured one asks for nothing; it is only stated, for
-- Finance to confirm, where an unpaid higher price went before it.
CREATE FUNCTION public.rab_material_change_price_decided(p_change uuid,p_at timestamptz) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $decided$
DECLARE c public.rab_material_changes; n integer; first text;
BEGIN
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change;
 n:=public.rab_material_change_supersede(c.booking_id,c.id,p_at);
 first:=CASE WHEN c.revised_minor>c.measured_from_minor THEN 'pending' WHEN c.revised_minor<c.measured_from_minor THEN 'refund_due'
             WHEN n>0 THEN 'awaiting_finance' END;
 IF first IS NOT NULL THEN
  INSERT INTO public.rab_material_change_payments(change_id,event_no,status,source,recorded_at) VALUES (c.id,1,first,'booking',p_at);
 END IF;
END $decided$;
REVOKE ALL ON FUNCTION public.rab_material_change_price_decided(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Ends an open window as declined or expired. The caller holds the booking's row lock.
-- "Full" is stored only when this call cancelled the booking. A booking that had started, or was
-- cancelled another way while the window was open, is not touched and the record goes to a person.
CREATE FUNCTION public.rab_material_change_close(p_change uuid,p_how text,p_actor uuid) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $close$
DECLARE c public.rab_material_changes; t timestamptz:=clock_timestamp(); after_status text; at_time timestamptz;
BEGIN
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change AND outcome='open' FOR UPDATE;
 IF NOT FOUND THEN RETURN public.rab_material_change_state(p_change); END IF;
 IF c.initiator='traveller' THEN
  -- The traveller's own request. The original booking stands, on its original policy.
  SELECT status::text INTO after_status FROM public.rab_material_changes m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id WHERE m.id=c.id;
  UPDATE public.rab_material_changes SET outcome='restored',decided_at=t,decided_by=p_actor,refund_scope='original_policy',
    booking_status_after=after_status,delivery=public.rab_material_change_delivery(after_status,t,c.starts_at) WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 -- Imposed terms were not accepted. The booking is cancelled once, in the same transaction as its cause.
 -- Always as the traveller's cancellation: the installed guard (rab_apply_quote_guard) accepts
 -- cancelled_by_buddy only on the Buddy's own recorded release, and this must not stand in for one.
 -- Who is answerable is in the record, and the refund reason follows from that, not from the status.
 -- The caller holds the booking's row lock, so the status read here is the one the update will find.
 SELECT status::text INTO after_status FROM public.rent_buddy_bookings WHERE id=c.booking_id;
 IF after_status NOT IN ('confirmed','scheduled') THEN
  UPDATE public.rab_material_changes SET outcome='needs_review',decided_at=t,decided_by=p_actor,
    cause=CASE p_how WHEN 'declined' THEN 'material_change_declined' ELSE 'reconfirmation_expired' END,
    refund_scope='review',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
    booking_status_after=after_status,delivery=public.rab_material_change_delivery(after_status,t,c.starts_at) WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 -- An expiry took effect when the window ran out, however much later it is found.
 at_time:=CASE WHEN p_how='expired' THEN least(t,c.deadline) ELSE t END;
 -- The record first: the cancellation below then finds no open window to end a second time.
 UPDATE public.rab_material_changes SET outcome=p_how,decided_at=t,decided_by=p_actor,
   cause=CASE p_how WHEN 'declined' THEN 'material_change_declined' ELSE 'reconfirmation_expired' END,
   refund_scope='full',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
   booking_status_after='cancelled_by_traveler',delivery=public.rab_material_change_delivery('scheduled',at_time,c.starts_at) WHERE id=c.id;
 UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=at_time,updated_at=t
  WHERE id=c.booking_id AND status::text IN ('confirmed','scheduled');
 IF NOT FOUND THEN RAISE EXCEPTION 'material_change_cancellation_lost'; END IF;
 RETURN public.rab_material_change_state(c.id);
END $close$;
REVOKE ALL ON FUNCTION public.rab_material_change_close(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A confirmed or scheduled booking is cancelled. Two things follow, both in this file's records only;
-- the booking is never changed and the cancellation is never refused.
--   1. The traveller's ordinary cancellation while a change is open. By the owner's decision it counts
--      as declining an imposed change: the window ends here, in the cancellation's own transaction, as
--      a full basis, and nobody has to wait for the deadline. A request of the traveller's own ends as
--      restored. A cancellation by anybody else leaves the window for its answer or its deadline.
--   2. Whoever cancelled: a price that still waited for its payment asks for nothing any more.
CREATE FUNCTION public.rab_material_change_on_cancel() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $cancel$
DECLARE c public.rab_material_changes; t timestamptz:=clock_timestamp(); ran_out boolean;
BEGIN
 IF NEW.status::text='cancelled_by_traveler' THEN
  SELECT * INTO c FROM public.rab_material_changes WHERE booking_id=NEW.id AND outcome='open' FOR UPDATE;
  IF FOUND AND c.initiator='traveller' THEN
   UPDATE public.rab_material_changes SET outcome='restored',decided_at=t,decided_by=NEW.traveler_id,refund_scope='original_policy',
     booking_status_after=NEW.status::text,delivery=public.rab_material_change_delivery(OLD.status::text,coalesce(NEW.cancelled_at,t),c.starts_at) WHERE id=c.id;
  ELSIF FOUND THEN
   -- A window that had already run out when the traveller cancelled is an expiry that was not found yet.
   ran_out:=t>=c.deadline;
   UPDATE public.rab_material_changes SET outcome=CASE WHEN ran_out THEN 'expired' ELSE 'declined' END,decided_at=t,
     decided_by=CASE WHEN ran_out THEN NULL ELSE NEW.traveler_id END,
     cause=CASE WHEN ran_out THEN 'reconfirmation_expired' ELSE 'material_change_declined' END,
     refund_scope='full',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
     booking_status_after=NEW.status::text,
     delivery=public.rab_material_change_delivery(OLD.status::text,CASE WHEN ran_out THEN c.deadline ELSE coalesce(NEW.cancelled_at,t) END,c.starts_at) WHERE id=c.id;
  END IF;
 END IF;
 -- The record that cancelled it, where there is one: a booking is cancelled once.
 PERFORM public.rab_material_change_supersede(NEW.id,
   (SELECT m.id FROM public.rab_material_changes m WHERE m.booking_id=NEW.id AND m.outcome IN ('declined','expired') ORDER BY m.seq DESC LIMIT 1),t);
 RETURN NULL;
END $cancel$;
REVOKE ALL ON FUNCTION public.rab_material_change_on_cancel() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_on_cancel AFTER UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (OLD.status IN ('confirmed','scheduled') AND NEW.status::text LIKE 'cancelled%')
 EXECUTE FUNCTION public.rab_material_change_on_cancel();

-- The service cannot start while a change waits for the traveller's answer, or a price waits for its
-- payment or for Finance's word that nothing is owed. It reads this file's records only, so a
-- booking without any is never refused. A no-show is not a start and is not refused here.
CREATE FUNCTION public.rab_material_change_start_block(p_booking uuid) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $block$
 SELECT CASE WHEN EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='open') THEN 'reconfirmation_open'
   WHEN EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome IN ('accepted','applied')
     AND public.rab_material_change_payment_status(m.id) IN ('pending','processing','awaiting_finance')) THEN 'payment_unresolved' END
$block$;
REVOKE ALL ON FUNCTION public.rab_material_change_start_block(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.rab_material_change_start_gate() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $gate$
DECLARE why text:=public.rab_material_change_start_block(NEW.id);
BEGIN
 IF why IS NOT NULL THEN RAISE EXCEPTION 'booking_start_blocked' USING DETAIL=why; END IF;
 RETURN NEW;
END $gate$;
REVOKE ALL ON FUNCTION public.rab_material_change_start_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_start_gate BEFORE UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (OLD.status IN ('confirmed','scheduled') AND NEW.status::text IN ('in_progress','completed','completed_pending_traveler_confirmation'))
 EXECUTE FUNCTION public.rab_material_change_start_gate();

-- Records a change of terms. p_window_seconds is the reconfirmation length the caller's policy gives; it
-- only matters for the change that opens a window. p_agreed_by is the Buddy's user who agreed: required
-- for a change the traveller asked for and for a lower price from the platform, ignored otherwise.
-- p_starts_at is the start of an ordinary booking, which stores no instant of its own; it has to lie
-- within what the booking's local date and time can be anywhere, and is ignored where the booking
-- has its own instant.
CREATE FUNCTION public.rab_material_change_open(p_booking uuid,p_initiator text,p_revised_minor bigint,p_other_terms boolean,
  p_window_seconds integer,p_reference text,p_key text,p_agreed_by uuid DEFAULT NULL,p_starts_at timestamptz DEFAULT NULL) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $open$
DECLARE b public.rent_buddy_bookings; c public.rab_material_changes; t timestamptz; known uuid; n integer; base bigint; agreed uuid;
  starts timestamptz; earliest timestamptz; latest timestamptz; measured bigint; consent uuid;
BEGIN
 IF p_booking IS NULL OR p_initiator IS NULL OR p_initiator NOT IN ('buddy','platform','traveller') OR p_revised_minor IS NULL OR p_revised_minor<0
    OR p_other_terms IS NULL OR p_window_seconds IS NULL OR p_window_seconds<=0 OR p_reference IS NULL OR length(btrim(p_reference))=0
    OR p_key IS NULL OR length(p_key)=0 THEN RETURN '{"error":"invalid_change"}'; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"no_such_booking"}'; END IF;
 SELECT s.change_id INTO known FROM public.rab_material_change_steps s JOIN public.rab_material_changes m ON m.id=s.change_id
  WHERE s.idempotency_key=p_key AND m.booking_id=p_booking;
 IF known IS NOT NULL THEN RETURN public.rab_material_change_state(known)||'{"replayed":true}'; END IF;
 IF EXISTS (SELECT FROM public.rab_material_change_steps WHERE idempotency_key=p_key) THEN RETURN '{"error":"key_used_elsewhere"}'; END IF;
 t:=clock_timestamp();
 SELECT * INTO c FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome='open' FOR UPDATE;
 IF FOUND AND t>=c.deadline THEN
  PERFORM public.rab_material_change_close(c.id,'expired',NULL);
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
  c:=NULL;
 END IF;
 IF b.status::text NOT IN ('confirmed','scheduled') THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status); END IF;
 IF b.reviewed_total_minor IS NULL THEN RETURN '{"error":"reviewed_total_required"}'; END IF;
 -- The price in force: the last one applied or accepted here, and the reviewed total before any.
 SELECT m.revised_minor INTO base FROM public.rab_material_changes m
  WHERE m.booking_id=p_booking AND m.outcome IN ('applied','accepted') ORDER BY m.seq DESC LIMIT 1;
 base:=coalesce(base,b.reviewed_total_minor);
 IF p_initiator='traveller' OR (p_initiator='platform' AND p_revised_minor<base) THEN
  IF p_agreed_by IS NULL OR NOT EXISTS (SELECT FROM public.rent_buddy_profiles bp WHERE bp.id=b.buddy_id AND bp.user_id=p_agreed_by)
  THEN RETURN '{"error":"buddy_agreement_required"}'; END IF;
  agreed:=p_agreed_by;
 END IF;
 IF c.id IS NOT NULL THEN
  -- A further change in an open window. The deadline stays. An imposed change takes over a request of the traveller's.
  SELECT count(*)+1 INTO n FROM public.rab_material_change_steps WHERE change_id=c.id;
  INSERT INTO public.rab_material_change_steps VALUES (c.id,n,p_initiator,p_revised_minor,p_other_terms,p_reference,p_key,t,agreed);
  UPDATE public.rab_material_changes SET revised_minor=p_revised_minor,
    initiator=CASE WHEN c.initiator='traveller' THEN p_initiator ELSE c.initiator END WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 IF NOT p_other_terms AND p_revised_minor=base THEN RETURN '{"error":"nothing_changed"}'; END IF;
 -- The start. An ordinary booking has a local date and time and no zone.
 starts:=b.rab_starts_at;
 IF starts IS NULL AND b.booking_date IS NOT NULL THEN
  earliest:=(b.booking_date+coalesce(b.start_time::time,'00:00'::time)) AT TIME ZONE 'Etc/GMT-14';
  latest:=CASE WHEN b.start_time IS NULL THEN (b.booking_date+1)::timestamp ELSE b.booking_date+b.start_time::time END AT TIME ZONE 'Etc/GMT+12';
  IF p_starts_at IS NOT NULL AND (p_starts_at<earliest OR p_starts_at>latest) THEN RETURN '{"error":"invalid_change"}'; END IF;
  starts:=coalesce(p_starts_at,earliest);
 END IF;
 IF NOT p_other_terms AND p_revised_minor<base THEN
  -- Only the price went down, by the Buddy, the platform, or the traveller with the Buddy's agreement.
  -- Nothing waits and nothing is put at risk. Money goes back only for what lies below the measured
  -- price. Above it the lower price still asks for a payment: the traveller's consent to that is the
  -- earlier acceptance of a higher price, which the price in force carries.
  measured:=public.rab_material_change_measured_from(p_booking);
  IF p_revised_minor>measured THEN
   SELECT m.consent_change_id INTO consent FROM public.rab_material_changes m
    WHERE m.booking_id=p_booking AND m.outcome IN ('accepted','applied') ORDER BY m.seq DESC LIMIT 1;
  END IF;
  INSERT INTO public.rab_material_changes(booking_id,initiator,original_minor,revised_minor,currency,opened_at,starts_at,outcome,decided_at,refund_scope,refund_reason,booking_status_after,delivery,measured_from_minor,consent_change_id)
   VALUES (p_booking,p_initiator,base,p_revised_minor,'USD',t,starts,'applied',t,
     CASE WHEN p_revised_minor<measured THEN 'difference' ELSE 'none' END,CASE WHEN p_revised_minor<measured THEN 'price_decreased' END,b.status::text,
     public.rab_material_change_delivery(b.status::text,t,starts),measured,consent) RETURNING * INTO c;
  INSERT INTO public.rab_material_change_steps VALUES (c.id,1,p_initiator,p_revised_minor,p_other_terms,p_reference,p_key,t,agreed);
  PERFORM public.rab_material_change_price_decided(c.id,t);
  RETURN public.rab_material_change_state(c.id);
 ELSE
  -- A change to answer needs time to answer it in. At or after the start none is left.
  IF starts IS NOT NULL AND t>=starts THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status,'reason','start_reached'); END IF;
  INSERT INTO public.rab_material_changes(booking_id,initiator,original_minor,revised_minor,currency,opened_at,starts_at,deadline)
   VALUES (p_booking,p_initiator,base,p_revised_minor,'USD',t,starts,
     least(t+make_interval(secs=>p_window_seconds),coalesce(starts,'infinity'))) RETURNING * INTO c;
 END IF;
 INSERT INTO public.rab_material_change_steps VALUES (c.id,1,p_initiator,p_revised_minor,p_other_terms,p_reference,p_key,t,agreed);
 RETURN public.rab_material_change_state(c.id);
END $open$;

-- The traveller's answer. At or after the deadline it is too late, whatever it says. An acceptance
-- names the step the traveller saw (the count of steps in the window): terms that moved since were
-- not accepted. A decline needs no step: the traveller refuses the change, whatever it has become.
CREATE FUNCTION public.rab_material_change_answer(p_booking uuid,p_actor uuid,p_answer text,p_seen_step integer DEFAULT NULL) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $answer$
DECLARE b public.rent_buddy_bookings; c public.rab_material_changes; t timestamptz; last uuid; steps integer; measured bigint;
BEGIN
 IF p_answer IS NULL OR p_answer NOT IN ('accept','decline') THEN RETURN '{"error":"invalid_answer"}'; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"no_such_booking"}'; END IF;
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM b.traveler_id THEN RETURN '{"error":"not_the_traveller"}'; END IF;
 SELECT * INTO c FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome='open' FOR UPDATE;
 IF NOT FOUND THEN
  -- Answered already, or run out. The stored outcome is the answer, however often it is asked.
  SELECT id INTO last FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome<>'applied' ORDER BY seq DESC LIMIT 1;
  IF last IS NULL THEN RETURN '{"error":"no_open_change"}'; END IF;
  RETURN public.rab_material_change_state(last)||'{"replayed":true}';
 END IF;
 t:=clock_timestamp();
 IF t>=c.deadline THEN RETURN public.rab_material_change_close(c.id,'expired',NULL); END IF;
 IF p_answer='decline' THEN RETURN public.rab_material_change_close(c.id,'declined',p_actor); END IF;
 -- Terms cannot be accepted for a booking that has started or ended. The window stays and runs out.
 IF b.status::text NOT IN ('confirmed','scheduled') THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status); END IF;
 SELECT count(*) INTO steps FROM public.rab_material_change_steps WHERE change_id=c.id;
 IF p_seen_step IS NULL THEN RETURN '{"error":"seen_step_required"}'; END IF;
 IF p_seen_step<>steps THEN RETURN public.rab_material_change_state(c.id)||'{"error":"terms_changed"}'; END IF;
 measured:=public.rab_material_change_measured_from(p_booking);
 UPDATE public.rab_material_changes SET outcome='accepted',decided_at=t,decided_by=p_actor,
   refund_scope=CASE WHEN c.revised_minor<measured THEN 'difference' ELSE 'none' END,
   refund_reason=CASE WHEN c.revised_minor<measured THEN 'price_decreased' END,booking_status_after=b.status::text,
   delivery=public.rab_material_change_delivery(b.status::text,t,c.starts_at),measured_from_minor=measured,consent_change_id=c.id WHERE id=c.id;
 PERFORM public.rab_material_change_price_decided(c.id,t);
 RETURN public.rab_material_change_state(c.id);
END $answer$;

-- The sweep. Each window that has run out is closed under its booking's lock; one that is being
-- answered right now is left for the next pass.
CREATE FUNCTION public.rab_material_change_expire_due() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $due$
DECLARE d record; n integer:=0;
BEGIN
 FOR d IN SELECT id,booking_id FROM public.rab_material_changes WHERE outcome='open' AND deadline<=clock_timestamp() ORDER BY deadline LOOP
  PERFORM FROM public.rent_buddy_bookings WHERE id=d.booking_id FOR UPDATE;
  IF EXISTS (SELECT FROM public.rab_material_changes WHERE id=d.id AND outcome='open' AND deadline<=clock_timestamp()) THEN
   PERFORM public.rab_material_change_close(d.id,'expired',NULL);
   n:=n+1;
  END IF;
 END LOOP;
 RETURN n;
END $due$;

-- The payment owners report on a price. p_source says who: 'payments' (the capture owner) may report
-- an attempt under way, its failure back to pending, and the capture; 'finance' may confirm that
-- nothing is owed, or say that a price thought to be even is owed after all or gives money back.
-- Nothing here works out an amount. Each report is stored once under its key.
-- A report for a superseded price activates nothing. "paid" is kept as it came, because money that
-- moved must stay visible; anything else is refused and names the price now in force.
CREATE FUNCTION public.rab_material_change_payment(p_change uuid,p_source text,p_status text,p_reference text,p_key text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $payment$
DECLARE c public.rab_material_changes; e public.rab_material_change_payments; cur text; n integer; t timestamptz; ok boolean;
BEGIN
 IF p_change IS NULL OR p_source IS NULL OR p_source NOT IN ('payments','finance') OR p_status IS NULL
    OR p_reference IS NULL OR length(btrim(p_reference))=0 OR p_key IS NULL OR length(p_key)=0 THEN RETURN '{"error":"invalid_report"}'; END IF;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change;
 IF NOT FOUND THEN RETURN '{"error":"no_such_change"}'; END IF;
 PERFORM FROM public.rent_buddy_bookings WHERE id=c.booking_id FOR UPDATE;
 SELECT * INTO e FROM public.rab_material_change_payments WHERE idempotency_key=p_key;
 IF FOUND THEN
  IF e.change_id<>p_change OR e.status<>p_status OR e.source<>p_source THEN RETURN '{"error":"key_used_elsewhere"}'; END IF;
  RETURN jsonb_build_object('change',p_change,'payment_status',public.rab_material_change_payment_status(p_change),'recorded',e.applied OR e.status='paid','replayed',true)
    ||CASE WHEN e.applied THEN '{}'::jsonb ELSE '{"error":"revision_superseded"}'::jsonb END;
 END IF;
 cur:=public.rab_material_change_payment_status(p_change);
 IF cur IS NULL THEN RETURN '{"error":"no_payment_asked"}'; END IF;
 t:=clock_timestamp();
 SELECT count(*)+1 INTO n FROM public.rab_material_change_payments WHERE change_id=p_change;
 IF cur='superseded' THEN
  IF p_source='payments' AND p_status='paid' THEN
   INSERT INTO public.rab_material_change_payments(change_id,event_no,status,source,reference,idempotency_key,recorded_at,applied,from_status)
    VALUES (p_change,n,'paid','payments',p_reference,p_key,t,false,cur);
  END IF;
  RETURN jsonb_build_object('error','revision_superseded','change',p_change,'payment_status',cur,'recorded',p_source='payments' AND p_status='paid',
    'in_force',(SELECT m.id FROM public.rab_material_changes m WHERE m.booking_id=c.booking_id AND m.outcome IN ('accepted','applied') ORDER BY m.seq DESC LIMIT 1));
 END IF;
 ok:=CASE p_source
   WHEN 'payments' THEN (cur='pending' AND p_status IN ('processing','paid')) OR (cur='processing' AND p_status IN ('pending','paid'))
   ELSE (cur='awaiting_finance' AND p_status IN ('not_required','pending','refund_due')) OR (cur='pending' AND p_status='not_required') END;
 IF NOT ok THEN RETURN jsonb_build_object('error','invalid_payment_step','change',p_change,'payment_status',cur); END IF;
 INSERT INTO public.rab_material_change_payments(change_id,event_no,status,source,reference,idempotency_key,recorded_at,from_status)
  VALUES (p_change,n,p_status,p_source,p_reference,p_key,t,cur);
 RETURN jsonb_build_object('change',p_change,'payment_status',p_status,'recorded',true);
END $payment$;

REVOKE ALL ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz),
  public.rab_material_change_answer(uuid,uuid,text,integer),public.rab_material_change_expire_due(),
  public.rab_material_change_payment(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz),
  public.rab_material_change_answer(uuid,uuid,text,integer),public.rab_material_change_expire_due(),
  public.rab_material_change_payment(uuid,text,text,text,text) TO service_role;

-- What the payment owners read. Facts only: nothing says how much money was taken or is owed.
-- One row per decided change, so change_id can key one refund or one further charge.
--   original_minor         the price in force before this change (the latest agreed one, paid or not)
--   booking_original_minor the price first agreed for the booking
--   measured_from_minor    the last price with no open payment in this record; an unpaid price never counts
--   decrease_minor, increase_minor  the two differences of the service price, measured from that
--                          price for an accepted or applied one. No tip, tax or payer fee is in them
--   kind                   cancelled; price_reduced (below the measured price); price_increased (above
--                          it, also for a price that was lowered and still lies above it)
--   price_role             latest_accepted or superseded, for an accepted or applied price
--   payment_status ...     the status in force and its last report; superseded_by and from_status
--                          say what replaced it and what it was then
--   late_paid_reference    a capture reported for this price after it was superseded
--   consent_*              the traveller's acceptance that covers this price, with its own price
--   decided_by             the traveller who answered; agreed_by the Buddy's user who agreed
--   change_reference       the caller's reference of the last step
-- seq rises with every record and orders a booking's decisions. Scope "review" is for a person.
CREATE VIEW public.rab_material_change_refund_basis WITH (security_invoker=true) AS
 SELECT c.id AS change_id,c.seq,c.booking_id,
   CASE WHEN c.outcome IN ('declined','expired') THEN 'cancelled' WHEN c.refund_scope='difference' THEN 'price_reduced'
        WHEN c.outcome IN ('accepted','applied') AND c.revised_minor>c.measured_from_minor THEN 'price_increased' END AS kind,
   c.outcome,c.initiator,c.cause,c.refund_scope,c.refund_reason,c.currency,
   c.original_minor,c.revised_minor,greatest(coalesce(c.measured_from_minor,c.original_minor)-c.revised_minor,0) AS decrease_minor,
   greatest(c.revised_minor-coalesce(c.measured_from_minor,c.original_minor),0) AS increase_minor,c.decided_at,c.decided_by,c.booking_status_after,c.delivery,
   st.agreed_by,st.reference AS change_reference,
   (SELECT f.original_minor FROM public.rab_material_changes f WHERE f.booking_id=c.booking_id ORDER BY f.seq LIMIT 1) AS booking_original_minor,
   c.measured_from_minor,
   CASE WHEN c.outcome IN ('accepted','applied') THEN CASE WHEN nx.id IS NULL THEN 'latest_accepted' ELSE 'superseded' END END AS price_role,
   nx.id AS replaced_by,
   pay.status AS payment_status,pay.source AS payment_source,pay.reference AS payment_reference,pay.recorded_at AS payment_recorded_at,
   pay.from_status AS payment_from_status,pay.superseded_by,
   (SELECT l.reference FROM public.rab_material_change_payments l WHERE l.change_id=c.id AND NOT l.applied ORDER BY l.event_no DESC LIMIT 1) AS late_paid_reference,
   c.consent_change_id,k.revised_minor AS consent_minor,k.decided_by AS consent_by,k.decided_at AS consent_at
 FROM public.rab_material_changes c
 LEFT JOIN LATERAL (SELECT s.agreed_by,s.reference FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1) st ON true
 LEFT JOIN LATERAL (SELECT e.* FROM public.rab_material_change_payments e WHERE e.change_id=c.id AND e.applied ORDER BY e.event_no DESC LIMIT 1) pay ON true
 LEFT JOIN LATERAL (SELECT m.id FROM public.rab_material_changes m WHERE m.booking_id=c.booking_id AND m.outcome IN ('accepted','applied')
    AND m.seq>c.seq ORDER BY m.seq LIMIT 1) nx ON c.outcome IN ('accepted','applied')
 LEFT JOIN public.rab_material_changes k ON k.id=c.consent_change_id
 WHERE c.outcome<>'open';
REVOKE ALL ON public.rab_material_change_refund_basis FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_refund_basis TO service_role;

-- The price of a booking at a glance, for every booking with a record here. The agreed prices and
-- the payment status stand side by side and are never mixed:
--   original_agreed_minor   the price first agreed
--   latest_accepted_minor   the price in force: the last accepted or applied one, else the first
--   payment_status          of that latest price; empty where it asks for nothing
--   proposed_minor ...      a price that waits for the traveller's answer, with its step and deadline
--   superseded_prices       how many earlier accepted or applied prices it replaced
--   start_blocked           why the service cannot start, or empty
CREATE VIEW public.rab_material_change_price_state WITH (security_invoker=true) AS
 SELECT f.booking_id,f.original_minor AS original_agreed_minor,coalesce(la.revised_minor,f.original_minor) AS latest_accepted_minor,
   la.id AS latest_accepted_change_id,pay.status AS payment_status,la.measured_from_minor,
   op.id AS proposed_change_id,op.revised_minor AS proposed_minor,op.deadline AS proposed_deadline,
   CASE WHEN op.id IS NOT NULL THEN (SELECT count(*)::int FROM public.rab_material_change_steps s WHERE s.change_id=op.id) END AS proposed_step,
   (SELECT greatest(count(*)::int-1,0) FROM public.rab_material_changes m WHERE m.booking_id=f.booking_id AND m.outcome IN ('accepted','applied')) AS superseded_prices,
   CASE WHEN op.id IS NOT NULL THEN 'reconfirmation_open' WHEN pay.status IN ('pending','processing','awaiting_finance') THEN 'payment_unresolved' END AS start_blocked
 FROM (SELECT DISTINCT ON (booking_id) booking_id,original_minor FROM public.rab_material_changes ORDER BY booking_id,seq) f
 LEFT JOIN LATERAL (SELECT m.* FROM public.rab_material_changes m WHERE m.booking_id=f.booking_id AND m.outcome IN ('accepted','applied') ORDER BY m.seq DESC LIMIT 1) la ON true
 LEFT JOIN LATERAL (SELECT e.status FROM public.rab_material_change_payments e WHERE e.change_id=la.id AND e.applied ORDER BY e.event_no DESC LIMIT 1) pay ON true
 LEFT JOIN public.rab_material_changes op ON op.booking_id=f.booking_id AND op.outcome='open';
REVOKE ALL ON public.rab_material_change_price_state FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_price_state TO service_role;
