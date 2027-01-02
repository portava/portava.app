-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a
-- disposable bookingOwnerWorld by bookingMaterialChangePolicy.db.test.ts.
--
-- What it is: the booking side of the owner's decisions of 2026-12-22 on changed terms of a confirmed
-- Buddy booking. It records a material change, who is answerable for it, the price before and after,
-- one deadline that later changes cannot extend, the traveller's answer or the expiry, and the cause when
-- the booking is cancelled because of it. It stands on its own and changes no installed function or
-- table. It adds five triggers to rent_buddy_bookings, one to rent_buddy_booking_addons and one to
-- rent_buddy_safety_events. One only
-- writes this file's own records when a booking is cancelled. One refuses the start of a service
-- while a change still waits for its answer; it refuses nothing for a booking without an open change.
-- One refuses a no-show report in that state. One refuses a price written onto an agreed booking in
-- place, past these records, as the older change-request route does, and the one on the add-ons
-- refuses a priced add-on on such a booking before it is stored. One refuses a change of date, time,
-- length or service by another way while a change is open, and one on rent_buddy_safety_events
-- refuses the no-show report that the routes store before they move the booking.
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
--   * If they take the imposed terms back, the window is the traveller's request again and silence
--     restores the booking. The traveller keeps the full refund all the same (owner, 2026-12-22):
--     their ordinary cancellation still counts as declining what was imposed, with a full basis, until
--     the service starts. That outlasts the window: it holds after the window ran out, after the
--     traveller dropped their request, and after the Buddy went back to the price in force. It ends
--     when the traveller accepts terms afterwards. A cancellation after the window has ended gets a
--     record of its own, which names the window it comes from.
--   * A change the traveller asked for is recorded only with the Buddy's agreement to it (the Buddy's
--     user is named and stored). A traveller cannot change terms, or lower the price, alone. A lower
--     price from the platform needs the Buddy's agreement too: whether the platform may lower a
--     Buddy's price alone is not decided, so the draft does not allow it.
--   * A lower price with no other change is recorded at once. Nothing is released and nothing waits for
--     an answer. Refund basis: the difference, with the reason price_decreased.
--   * Prices follow on from each other. The price a change is measured from is the price in force: the
--     last one applied or accepted here, and the booking's reviewed total before any. That total is
--     the price of the service: no tip, no tax and no payer fee are in it or in the differences.
--   * A coordinated booking (4218, 4232) is not given a price above the amount its payer attested, and
--     a booking that is a stop of a Trail (4283) is given no other price at all. Both are refused when
--     the change is recorded, and again at the acceptance. Whether the traveller's acceptance can
--     stand for a new attestation, and what a Trail does with a changed price, are not decided.
--   * A higher price is collected only after the traveller accepted it. This file records the
--     acceptance and the additional amount, and collects nothing.
--   * The agreed price is kept apart from its payment (owner, 2026-12-22). This file holds the agreed
--     prices only: the first one, each decision, which decision set the price last and which ones it
--     replaced. It stores no payment status and works out nothing that is outstanding: that is
--     Finance's answer, and bookingMaterialChangeFinanceLinkProposal.sql reads it. The two price
--     differences are differences of agreed prices. An agreed higher price may not have been paid,
--     so a difference is not money to give back until Finance says so.
--   * An acceptance names the step the traveller saw. If the terms moved since, it is refused.
--   * A service cannot start while a change waits for its answer.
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
 -- Set while a window that should cancel its booking could not: another installed rule refused the
 -- cancellation. The window stays open and the next pass tries again. Kept afterwards as a trace.
 cancellation_refused text,
 cancellation_refused_at timestamptz,
 -- The traveller declined, and the cancellation was refused. The decline stands: the window ends as
 -- declined, with this traveller as the one who decided, whenever and by whomever the booking ends.
 decline_pending_by uuid,
 decline_pending_at timestamptz,
 -- The step at which the window last changed hands: from the traveller's own request to imposed
 -- terms, or back. An answer means something else on each side of it (see the answer function).
 effect_changed_at_step integer CHECK (effect_changed_at_step>=2),
 -- The price the traveller asked for last while the window was their own request. Set by the first
 -- step if it is the traveller's, and after that only by a traveller's step in a window that was the
 -- traveller's before that step. Empty for a window that began with imposed terms.
 traveller_ask_minor bigint CHECK (traveller_ask_minor>=0),
 -- The party whose imposed terms were taken back when the window was last handed back to the traveller.
 handed_back_from text CHECK (handed_back_from IN ('buddy','platform')),
 -- The step at which terms were first imposed in a window that began as the traveller's request.
 -- From that step on the traveller's cancellation has a full basis: while terms are imposed, and
 -- after they were taken back until the service starts (rab_material_change_kept_basis).
 imposed_from_step integer CHECK (imposed_from_step>=2),
 -- For a record written at a cancellation after the window had ended: the window whose imposed and
 -- taken-back terms keep the traveller's full refund until the service starts. Such a record has no
 -- steps; its prices are both the price in force.
 kept_from uuid REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 -- Whether starts_at is a known instant (the booking's own, or the one the caller gave) or the
 -- earliest instant the booking's local date and time can be anywhere. The estimate is cautious for
 -- a deadline. It is not the start: nothing that lasts until the start may end at it.
 start_given boolean NOT NULL DEFAULT false,
 -- The booking's local date and time this window was made from. An older route can move them after
 -- the window has ended; a start given for another date or time is not the start any more.
 made_from_date date,
 made_from_time text,
 CHECK ((outcome='open')=(decided_at IS NULL)),
 CHECK ((outcome='open')=(delivery IS NULL)),
 CHECK ((outcome='open')=(refund_scope IS NULL)),
 CHECK (outcome='applied' OR deadline IS NOT NULL),
 CHECK ((cause IS NOT NULL)=(outcome IN ('declined','expired','needs_review'))),
 -- A full refund basis exists only where the booking was cancelled with this record: by its own
 -- closing, by the traveller's ordinary cancellation while it was open, by anybody's cancellation
 -- after the window had already run out, or (a record with kept_from) by the traveller's
 -- cancellation while a full refund was kept from a window that had ended.
 CHECK ((coalesce(refund_scope,'')='full')=(outcome IN ('declined','expired'))),
 CHECK (outcome NOT IN ('declined','expired') OR booking_status_after IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler')),
 CHECK ((decline_pending_at IS NULL)=(decline_pending_by IS NULL)),
 CHECK ((coalesce(refund_scope,'')='review')=(outcome='needs_review')),
 CHECK (coalesce(refund_scope,'')<>'difference' OR revised_minor<original_minor),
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
 window_seconds integer NOT NULL CHECK (window_seconds>0),
 supplied_start timestamptz,
 effective_start timestamptz,
 reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
 idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),
 recorded_at timestamptz NOT NULL,
 -- The Buddy's user who agreed to this step: always for a change the traveller asked for, and for a
 -- step of the platform whenever an agreement was named, also where none was needed. Empty for the
 -- Buddy's own step.
 agreed_by uuid,
 CHECK (initiator<>'traveller' OR agreed_by IS NOT NULL),
 CHECK (initiator<>'buddy' OR agreed_by IS NULL),
 PRIMARY KEY (change_id,step_no)
);

ALTER TABLE public.rab_material_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_material_change_steps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_material_changes,public.rab_material_change_steps FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_changes,public.rab_material_change_steps TO service_role;

-- A decided window is a record: the refund is worked out from it. An open one keeps what it was opened
-- with, and its deadline only ever moves earlier.
CREATE FUNCTION public.rab_material_change_fixed() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $fixed$
BEGIN
 IF TG_TABLE_NAME IN ('rab_material_change_steps','rab_material_change_no_show_notes') OR TG_OP='DELETE' THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF OLD.outcome<>'open' THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF NEW.id<>OLD.id OR NEW.booking_id<>OLD.booking_id OR NEW.original_minor<>OLD.original_minor OR NEW.currency<>OLD.currency
    OR NEW.opened_at<>OLD.opened_at
    -- A start a caller gives later replaces the estimate once. It is never earlier than the estimate, and the deadline stays.
    OR (NEW.starts_at IS DISTINCT FROM OLD.starts_at AND NOT (NEW.start_given AND NOT OLD.start_given AND NEW.starts_at>=OLD.starts_at))
    OR (OLD.start_given AND NOT NEW.start_given)
    OR NEW.made_from_date IS DISTINCT FROM OLD.made_from_date OR NEW.made_from_time IS DISTINCT FROM OLD.made_from_time
    OR NEW.kept_from IS DISTINCT FROM OLD.kept_from THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 IF NEW.deadline IS NULL OR NEW.deadline>OLD.deadline THEN RAISE EXCEPTION 'reconfirmation_deadline_fixed'; END IF;
 -- Imposed terms never become the traveller's request, unless the window began as one and is handed back.
 IF OLD.initiator<>'traveller' AND NEW.initiator='traveller' AND NOT EXISTS (SELECT FROM public.rab_material_change_steps s
     WHERE s.change_id=OLD.id AND s.step_no=1 AND s.initiator='traveller') THEN RAISE EXCEPTION 'material_change_record_fixed'; END IF;
 RETURN NEW;
END $fixed$;
REVOKE ALL ON FUNCTION public.rab_material_change_fixed() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_material_change_fixed BEFORE UPDATE OR DELETE ON public.rab_material_changes
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();
CREATE TRIGGER rab_material_change_step_fixed BEFORE UPDATE OR DELETE ON public.rab_material_change_steps
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();

-- Had the service begun? From the booking's status, and for a booking not yet marked as started from
-- the time. "unknown" where neither says so: the start is not known, or it was reached.
CREATE FUNCTION public.rab_material_change_delivery(p_status text,p_at timestamptz,p_starts timestamptz) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $delivery$
 SELECT CASE WHEN p_status IN ('in_progress','completed','completed_pending_traveler_confirmation','no_show_pending','disputed') THEN 'started'
   WHEN p_status IN ('confirmed','scheduled') AND p_starts IS NOT NULL AND p_at<p_starts THEN 'not_started' ELSE 'unknown' END
$delivery$;
REVOKE ALL ON FUNCTION public.rab_material_change_delivery(text,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.rab_material_change_state(p_change uuid) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $state$
 SELECT jsonb_build_object('change',c.id,'state',c.outcome,'initiator',c.initiator,'deadline',c.deadline,
   'original_minor',c.original_minor,'revised_minor',c.revised_minor,'cause',c.cause,'refund_scope',c.refund_scope,
   'refund_reason',c.refund_reason,'booking_status',c.booking_status_after,'delivery',c.delivery,
   'steps',(SELECT count(*) FROM public.rab_material_change_steps s WHERE s.change_id=c.id))
   ||CASE WHEN c.outcome='open' AND c.cancellation_refused IS NOT NULL THEN jsonb_build_object('cancellation_refused',c.cancellation_refused) ELSE '{}'::jsonb END
   ||CASE WHEN c.outcome='open' AND c.decline_pending_at IS NOT NULL THEN jsonb_build_object('decline_pending',true) ELSE '{}'::jsonb END
   -- For the screen: terms were imposed from this step, and whose imposed terms were taken back. The
   -- traveller's cancellation then has a full basis until the service starts, also after this window
   -- has ended; rab_material_change_kept_basis answers that for a booking.
   ||CASE WHEN c.outcome='open' AND c.imposed_from_step IS NOT NULL THEN jsonb_build_object('imposed_from_step',c.imposed_from_step) ELSE '{}'::jsonb END
   ||CASE WHEN c.outcome='open' AND c.handed_back_from IS NOT NULL THEN jsonb_build_object('handed_back_from',c.handed_back_from) ELSE '{}'::jsonb END
 FROM public.rab_material_changes c WHERE c.id=p_change
$state$;
REVOKE ALL ON FUNCTION public.rab_material_change_state(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Ends an open window as declined or expired. The caller holds the booking's row lock.
-- "Full" is stored only when this call cancelled the booking. A booking that had started, or was
-- cancelled another way while the window was open, is not touched and the record goes to a person.
CREATE FUNCTION public.rab_material_change_close(p_change uuid,p_how text,p_actor uuid) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $close$
DECLARE c public.rab_material_changes; t timestamptz:=clock_timestamp(); after_status text; at_time timestamptz; why text;
BEGIN
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change AND outcome='open' FOR UPDATE;
 IF NOT FOUND THEN RETURN public.rab_material_change_state(p_change); END IF;
 IF c.initiator='traveller' THEN
  -- The traveller's own request. The original booking stands, on its original policy.
  SELECT status::text INTO after_status FROM public.rab_material_changes m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id WHERE m.id=c.id;
  UPDATE public.rab_material_changes SET outcome='restored',decided_at=t,decided_by=p_actor,refund_scope='original_policy',
    booking_status_after=after_status,delivery=public.rab_material_change_delivery(after_status,t,
     (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 -- Imposed terms were not accepted. The booking is cancelled once, in the same transaction as its cause.
 -- Always as the traveller's cancellation: the installed guard (rab_apply_quote_guard) accepts
 -- cancelled_by_buddy only on the Buddy's own recorded release, and this must not stand in for one.
 -- Who is answerable is in the record, and the refund reason follows from that, not from the status.
 -- The caller holds the booking's row lock, so the status read here is the one the update will find.
 SELECT status::text INTO after_status FROM public.rent_buddy_bookings WHERE id=c.booking_id;
 -- A decline whose cancellation was refused is still a decline, whoever finds the window next.
 IF c.decline_pending_at IS NOT NULL THEN p_how:='declined'; p_actor:=c.decline_pending_by; END IF;
 IF after_status NOT IN ('confirmed','scheduled') THEN
  UPDATE public.rab_material_changes SET outcome='needs_review',decided_at=t,decided_by=p_actor,
    cause=CASE p_how WHEN 'declined' THEN 'material_change_declined' ELSE 'reconfirmation_expired' END,
    refund_scope='review',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
    booking_status_after=after_status,delivery=public.rab_material_change_delivery(after_status,t,
     (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 -- An expiry took effect when the window ran out, however much later it is found, and a decline that
 -- was kept when the traveller made it.
 at_time:=CASE WHEN p_how='expired' THEN least(t,c.deadline) ELSE coalesce(c.decline_pending_at,t) END;
 -- The record and the cancellation stand or fall together, in a block of their own. Another installed
 -- rule can refuse the cancellation (a reported delay that is still waiting, for one). Then neither is
 -- written, the window stays open with the refusal noted, and the caller goes on: one booking must not
 -- stop the sweep for the others. The next pass tries again, and a cancellation by whoever ends the
 -- booking later finds the window run out and stores the full basis (see the cancel trigger).
 BEGIN
  -- The record first: the cancellation below then finds no open window to end a second time.
  UPDATE public.rab_material_changes SET outcome=p_how,decided_at=t,decided_by=p_actor,
    cause=CASE p_how WHEN 'declined' THEN 'material_change_declined' ELSE 'reconfirmation_expired' END,
    refund_scope='full',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
    booking_status_after='cancelled_by_traveler',
    -- An expiry takes effect at the deadline, and the deadline is never later than the start: the
    -- booking, still confirmed or scheduled here, had not begun. Also when the two are the same instant.
    delivery=CASE WHEN p_how='expired' THEN 'not_started' ELSE public.rab_material_change_delivery('scheduled',at_time,
       (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) END WHERE id=c.id;
  UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=at_time,updated_at=t
   WHERE id=c.booking_id AND status::text IN ('confirmed','scheduled');
  IF NOT FOUND THEN RAISE EXCEPTION 'material_change_cancellation_lost'; END IF;
 EXCEPTION WHEN raise_exception THEN
  GET STACKED DIAGNOSTICS why=MESSAGE_TEXT;
  IF why='material_change_cancellation_lost' THEN RAISE; END IF;
  UPDATE public.rab_material_changes SET cancellation_refused=why,cancellation_refused_at=t,
    decline_pending_by=CASE WHEN p_how='declined' THEN coalesce(decline_pending_by,p_actor) ELSE decline_pending_by END,
    decline_pending_at=CASE WHEN p_how='declined' AND coalesce(decline_pending_by,p_actor) IS NOT NULL THEN coalesce(decline_pending_at,t) ELSE decline_pending_at END
   WHERE id=c.id;
  RETURN public.rab_material_change_state(c.id)||'{"error":"cancellation_refused"}';
 END;
 RETURN public.rab_material_change_state(c.id);
END $close$;
REVOKE ALL ON FUNCTION public.rab_material_change_close(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A no-show that was let through while nobody could say whether the service had begun (the span of
-- an estimated start, see rab_material_change_kept_basis below). The traveller's kept full refund
-- may still have applied at that moment, so the person who decides the no-show has to see it. It is
-- a record of its own, written when the booking moves to no_show_pending whichever route moves it,
-- and not a note on the report: a report is shown to the party who filed it. The service role reads
-- it, for the dispute and alert screens, and nobody else does.
CREATE TABLE public.rab_material_change_no_show_notes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE RESTRICT,
 kept_from uuid NOT NULL REFERENCES public.rab_material_changes(id) ON DELETE RESTRICT,
 noted_at timestamptz NOT NULL,
 -- What rab_material_change_kept_basis answered at that moment: basis, the earliest and the latest start.
 kept jsonb NOT NULL
);
CREATE INDEX rab_material_change_no_show_notes_booking ON public.rab_material_change_no_show_notes(booking_id);
ALTER TABLE public.rab_material_change_no_show_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_material_change_no_show_notes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_no_show_notes TO service_role;
CREATE TRIGGER rab_material_change_no_show_notes_fixed BEFORE UPDATE OR DELETE ON public.rab_material_change_no_show_notes
 FOR EACH ROW EXECUTE FUNCTION public.rab_material_change_fixed();

-- The full refund a traveller keeps (owner, 2026-12-22). Terms were imposed on the traveller's own
-- request and taken back. From then until the service starts, the traveller's cancellation has a
-- full basis, whether that window is still open or has ended without cancelling the booking. Empty
-- when nothing is kept: no such window, the traveller accepted terms after it, the booking was
-- cancelled with it already, or the start is reached.
-- The start is read from the booking as it is now, never from an estimate. A booking with an
-- instant of its own has that one. An ordinary booking has a local date and time and no zone: a
-- start a caller gave with a record of the booking is used while the booking still has the date and
-- time that record was made from; otherwise only the earliest and the latest instant that date and time can
-- be anywhere are known. basis is then full before the earliest, review between the two (a person
-- decides, since the service may or may not have begun), and nothing from the latest on. Every
-- booking has a date, so one of the two always holds. p_at is the moment asked about; without it,
-- now. It reads only, and it does not look at the booking's status.
CREATE FUNCTION public.rab_material_change_kept_basis(p_booking uuid,p_at timestamptz DEFAULT NULL) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $kept$
DECLARE k public.rab_material_changes; b public.rent_buddy_bookings; lo timestamptz; hi timestamptz; given timestamptz;
 at_time timestamptz:=coalesce(p_at,clock_timestamp()); basis text;
BEGIN
 SELECT * INTO k FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.imposed_from_step IS NOT NULL AND m.handed_back_from IS NOT NULL
   AND (m.outcome IN ('restored','applied') OR (m.outcome='open' AND m.initiator='traveller'))
   AND NOT EXISTS (SELECT FROM public.rab_material_changes a WHERE a.booking_id=m.booking_id AND a.seq>m.seq AND a.outcome IN ('accepted','declined','expired','needs_review'))
   ORDER BY m.seq DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
 IF b.rab_starts_at IS NOT NULL THEN lo:=b.rab_starts_at; hi:=lo;
 ELSE
  lo:=(b.booking_date+coalesce(b.start_time::time,'00:00'::time)) AT TIME ZONE 'Etc/GMT-14';
  hi:=CASE WHEN b.start_time IS NULL THEN (b.booking_date+1)::timestamp ELSE b.booking_date+b.start_time::time END AT TIME ZONE 'Etc/GMT+12';
  -- A start a caller gave, with any record of this booking, newest first, counts while the booking
  -- still has the date and time it was given for.
  SELECT last_step.effective_start INTO given FROM public.rab_material_changes g
  CROSS JOIN LATERAL (SELECT s.effective_start FROM public.rab_material_change_steps s
                       WHERE s.change_id=g.id ORDER BY s.step_no DESC LIMIT 1) last_step
  WHERE g.booking_id=p_booking AND g.start_given
    AND g.made_from_date=b.booking_date AND g.made_from_time IS NOT DISTINCT FROM b.start_time::text AND last_step.effective_start BETWEEN lo AND hi
    ORDER BY g.seq DESC LIMIT 1;
  IF given IS NOT NULL THEN lo:=given; hi:=lo; END IF;
 END IF;
 -- Inside the open window nothing is estimated: its deadline is never later than the earliest start.
 IF k.outcome='open' AND at_time<k.deadline THEN basis:='full';
 ELSIF at_time<lo THEN basis:='full';
 ELSIF at_time<hi THEN basis:='review';
 ELSE RETURN NULL; END IF;
 RETURN jsonb_build_object('source',k.id,'imposed_by',k.handed_back_from,'imposed_from_step',k.imposed_from_step,'basis',basis,
   'until',lo,'until_latest',hi,'start',CASE WHEN lo=hi THEN 'known' ELSE 'estimated' END);
END $kept$;

-- A cancellation while a change is open. The traveller's ordinary cancellation counts, by the owner's
-- decision, as declining an imposed change: the window ends here, in the cancellation's own
-- transaction, as a full basis, and nobody has to wait for the deadline. A request of the traveller's
-- own ends as restored. A cancellation by anybody else is taken up here only when the imposed window
-- had already run out: the expiry took effect at the deadline, so the basis is full whoever ended the
-- booking afterwards. The same holds for a decline whose cancellation had been refused: the traveller
-- declined, so the basis is full whoever ends the booking. Before the deadline, and without a decline,
-- such a cancellation is not decided by the owner; the window stays and ends as needs_review. It
-- writes this file's records only and never changes the booking or refuses the cancellation.
-- What it cannot know is what the traveller's screen showed. Inside an open window that matters in
-- one direction only (a screen from before terms were imposed), and it matters when the window has
-- ended meanwhile. rab_material_change_cancellation_check (below) is for the cancellation route to
-- ask first.
CREATE FUNCTION public.rab_material_change_on_cancel() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $cancel$
DECLARE c public.rab_material_changes; t timestamptz:=clock_timestamp(); ran_out boolean; pending boolean; kept jsonb; price bigint;
BEGIN
 SELECT * INTO c FROM public.rab_material_changes WHERE booking_id=NEW.id AND outcome='open' FOR UPDATE;
 IF FOUND THEN
  pending:=c.decline_pending_at IS NOT NULL;
  IF NEW.status<>'cancelled_by_traveler' AND (c.initiator='traveller' OR (t<c.deadline AND NOT pending)) THEN RETURN NULL; END IF;
  IF c.initiator<>'traveller' THEN
   -- A window that had already run out when the traveller cancelled is an expiry that was not found yet.
   ran_out:=t>=c.deadline AND NOT pending;
   UPDATE public.rab_material_changes SET outcome=CASE WHEN ran_out THEN 'expired' ELSE 'declined' END,decided_at=t,
     decided_by=CASE WHEN ran_out THEN NULL WHEN pending THEN c.decline_pending_by ELSE NEW.traveler_id END,
     cause=CASE WHEN ran_out THEN 'reconfirmation_expired' ELSE 'material_change_declined' END,
     refund_scope='full',refund_reason=CASE c.initiator WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
     booking_status_after=NEW.status::text,
     delivery=CASE WHEN ran_out THEN 'not_started' ELSE public.rab_material_change_delivery(OLD.status::text,
       CASE WHEN pending THEN c.decline_pending_at ELSE coalesce(NEW.cancelled_at,t) END,
       (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) END WHERE id=c.id;
   RETURN NULL;
  END IF;
  kept:=public.rab_material_change_kept_basis(NEW.id,coalesce(NEW.cancelled_at,t));
  IF kept IS NOT NULL AND (kept->>'source')::uuid=c.id THEN
   -- The window was imposed for a while and has been handed back. The traveller keeps the full refund
   -- until the service starts: their cancellation counts as declining what was imposed, as it did
   -- while it was imposed, so it means the same whichever of the two their screen showed. The reason
   -- is the party that had imposed (not the one that took the terms back, which can be another).
   UPDATE public.rab_material_changes SET outcome=CASE kept->>'basis' WHEN 'full' THEN 'declined' ELSE 'needs_review' END,
     decided_at=t,decided_by=NEW.traveler_id,cause='material_change_declined',
     refund_scope=CASE kept->>'basis' WHEN 'full' THEN 'full' ELSE 'review' END,
     refund_reason=CASE c.handed_back_from WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,
     booking_status_after=NEW.status::text,
     delivery=public.rab_material_change_delivery(OLD.status::text,coalesce(NEW.cancelled_at,t),CASE kept->>'basis' WHEN 'full' THEN (kept->>'until')::timestamptz END) WHERE id=c.id;
   RETURN NULL;
  END IF;
  -- The traveller's own request ends with the booking. An earlier window may still keep the full refund (below).
  UPDATE public.rab_material_changes SET outcome='restored',decided_at=t,decided_by=NEW.traveler_id,refund_scope='original_policy',
    booking_status_after=NEW.status::text,delivery=public.rab_material_change_delivery(OLD.status::text,coalesce(NEW.cancelled_at,t),
       (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) WHERE id=c.id;
 END IF;
 -- No window is open, or only the traveller's own request was. If a window that has ended keeps the
 -- traveller's full refund, this cancellation uses it: it gets a record of its own, since a decided
 -- window is never written over. Its prices are both the price in force, and it has no steps.
 IF NEW.status<>'cancelled_by_traveler' THEN RETURN NULL; END IF;
 kept:=public.rab_material_change_kept_basis(NEW.id,coalesce(NEW.cancelled_at,t));
 IF kept IS NULL THEN RETURN NULL; END IF;
 price:=coalesce(public.rab_material_change_price_in_force(NEW.id),(SELECT m.original_minor FROM public.rab_material_changes m WHERE m.id=(kept->>'source')::uuid));
 INSERT INTO public.rab_material_changes(booking_id,initiator,original_minor,revised_minor,currency,opened_at,starts_at,deadline,outcome,decided_at,decided_by,
   cause,refund_scope,refund_reason,booking_status_after,delivery,kept_from)
  VALUES (NEW.id,kept->>'imposed_by',price,price,'USD',t,(kept->>'until')::timestamptz,t,
   CASE kept->>'basis' WHEN 'full' THEN 'declined' ELSE 'needs_review' END,t,NEW.traveler_id,'material_change_declined',
   CASE kept->>'basis' WHEN 'full' THEN 'full' ELSE 'review' END,
   CASE kept->>'imposed_by' WHEN 'buddy' THEN 'provider_cancelled' ELSE 'service_unavailable' END,NEW.status::text,
   public.rab_material_change_delivery(OLD.status::text,coalesce(NEW.cancelled_at,t),CASE kept->>'basis' WHEN 'full' THEN (kept->>'until')::timestamptz END),
   (kept->>'source')::uuid);
 RETURN NULL;
END $cancel$;
REVOKE ALL ON FUNCTION public.rab_material_change_on_cancel() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_on_cancel AFTER UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (NEW.status IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler') AND OLD.status IN ('confirmed','scheduled'))
 EXECUTE FUNCTION public.rab_material_change_on_cancel();

-- For the cancellation route, before it cancels: does a cancellation still mean what the traveller's
-- screen said it means? The route passes the change and the step the screen showed (nothing, if it
-- showed no change), and whether the screen said that a person decides. Empty: yes. With no change
-- named the answer is empty too, unless a person decides now and the screen did not say so.
-- What a cancellation gives now: a full basis while imposed terms are open (that is judged first,
-- whatever an earlier window keeps), and while a full refund is kept
-- (rab_material_change_kept_basis); a person's decision inside the span of an estimated start; else
-- nothing beyond the original policy. What the screen showed: a full basis if terms were imposed at
-- the step it showed; a person's decision if the route says so.
-- terms_changed: the two differ, or the named window has ended and nothing is kept from it.
-- review_required: a person decides now and the screen did not say so. The route shows that, and
-- the traveller's next try, sent with p_showed_review, goes through: the cancellation is then
-- stored for a person and never as a full basis.
-- It reads only, and it is not one transaction with the cancellation: a step can still land between
-- the two. The cancel trigger above keeps the record honest for that case; it cannot keep the booking.
CREATE FUNCTION public.rab_material_change_cancellation_check(p_booking uuid,p_change uuid,p_seen_step integer,p_showed_review boolean DEFAULT false) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $check$
DECLARE m public.rab_material_changes; showed text; gives text;
BEGIN
 IF p_change IS NULL THEN
  -- The screen showed no change. That is not checked against what a cancellation gives, with one
  -- exception: where a person decides now, the traveller is told before the cancellation is held.
  IF NOT coalesce(p_showed_review,false)
     AND NOT EXISTS (SELECT FROM public.rab_material_changes o WHERE o.booking_id=p_booking AND o.outcome='open' AND o.initiator<>'traveller')
     AND public.rab_material_change_kept_basis(p_booking)->>'basis'='review' THEN RETURN 'review_required'; END IF;
  RETURN NULL;
 END IF;
 SELECT * INTO m FROM public.rab_material_changes WHERE id=p_change AND booking_id=p_booking;
 IF NOT FOUND THEN RETURN 'no_such_change'; END IF;
 IF m.outcome IN ('declined','expired') THEN RETURN NULL; END IF;
 showed:=CASE WHEN coalesce(p_showed_review,false) THEN 'review'
   WHEN CASE WHEN m.imposed_from_step IS NOT NULL THEN coalesce(p_seen_step,0)>=m.imposed_from_step ELSE m.initiator<>'traveller' END THEN 'full'
   ELSE 'none' END;
 -- The booking is judged, not only the named window. An open imposed window gives a full basis
 -- whatever an earlier window keeps, also once it has run out. Otherwise a full refund kept from an
 -- earlier window is written at the cancellation whichever window the screen named; a screen that
 -- shows the kept refund names its source and the step it showed.
 IF EXISTS (SELECT FROM public.rab_material_changes o WHERE o.booking_id=p_booking AND o.outcome='open' AND o.initiator<>'traveller') THEN gives:='full';
 ELSE gives:=coalesce(public.rab_material_change_kept_basis(p_booking)->>'basis','none'); END IF;
 IF gives='review' AND showed<>'review' THEN RETURN 'review_required'; END IF;
 IF showed<>gives THEN RETURN 'terms_changed'; END IF;
 -- A named window that has ended without cancelling the booking, with nothing kept: the screen showed a change that is no longer there.
 IF m.outcome<>'open' AND gives='none' THEN RETURN 'terms_changed'; END IF;
 RETURN NULL;
END $check$;

-- Only the traveler's own booking exposes the cancellation terms. Do not
-- return the booking, the decision record, or the Buddy's private details.
CREATE FUNCTION public.rab_material_change_cancel_preview(p_booking uuid,p_traveler uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $preview$
DECLARE source_id uuid; seen integer; basis text; kept jsonb;
BEGIN
 IF NOT EXISTS (SELECT FROM public.rent_buddy_bookings WHERE id=p_booking AND traveler_id=p_traveler) THEN RETURN NULL; END IF;
 SELECT id INTO source_id FROM public.rab_material_changes
  WHERE booking_id=p_booking AND outcome='open' AND initiator<>'traveller';
 IF FOUND THEN basis:='full';
 ELSE
   kept:=public.rab_material_change_kept_basis(p_booking);
   source_id:=(kept->>'source')::uuid;
   basis:=coalesce(kept->>'basis','none');
 END IF;
 IF source_id IS NOT NULL THEN
   SELECT max(step_no) INTO seen FROM public.rab_material_change_steps WHERE change_id=source_id;
   IF seen IS NULL THEN RAISE EXCEPTION 'booking_change_step_unavailable'; END IF;
 END IF;
 RETURN jsonb_build_object('changeId',source_id,'step',seen,'basis',basis);
END $preview$;
REVOKE ALL ON FUNCTION public.rab_material_change_cancel_preview(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_material_change_cancel_preview(uuid,uuid) TO service_role;

-- Only explicit, reviewed traveler cancellations enqueue here. They are not
-- discreet session endings. The event and work survive a lost HTTP reply.
CREATE TABLE public.rab_material_change_cancel_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 booking_id uuid UNIQUE NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE CASCADE,
 available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease uuid, attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX rab_cancel_due ON public.rab_material_change_cancel_notices(available_at,id);
ALTER TABLE public.rab_material_change_cancel_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_material_change_cancel_notices FROM PUBLIC,anon,authenticated,service_role;
-- A health probe sees the aggregate only. Include leased or delayed notices.
CREATE FUNCTION public.rab_material_change_stuck_cancel(p_minimum integer)
RETURNS integer LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)::integer FROM public.rab_material_change_cancel_notices WHERE attempts>=p_minimum
$$;
REVOKE ALL ON FUNCTION public.rab_material_change_stuck_cancel(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_material_change_stuck_cancel(integer) TO service_role;

CREATE FUNCTION public.rab_material_change_claim_cancel(p_booking uuid)
RETURNS TABLE(id uuid,booking_id uuid,lease uuid,attempts integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE public.rab_material_change_cancel_notices n
 SET lease=gen_random_uuid(), attempts=least(n.attempts+1,30000),
     available_at=statement_timestamp()+least(interval '2 minutes'*power(2,least(n.attempts,12)),interval '6 hours')
 FROM (SELECT due.id FROM public.rab_material_change_cancel_notices due
       WHERE due.available_at<=statement_timestamp() AND (p_booking IS NULL OR due.booking_id=p_booking)
       ORDER BY due.available_at,due.id LIMIT 20 FOR UPDATE SKIP LOCKED) page
 WHERE page.id=n.id RETURNING n.id,n.booking_id,n.lease,n.attempts
$$;
CREATE FUNCTION public.rab_material_change_finish_cancel(p_id uuid,p_lease uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH finished AS (DELETE FROM public.rab_material_change_cancel_notices WHERE id=p_id AND lease=p_lease RETURNING id)
 SELECT EXISTS(SELECT FROM finished)
$$;
REVOKE ALL ON FUNCTION public.rab_material_change_claim_cancel(uuid),public.rab_material_change_finish_cancel(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_material_change_claim_cancel(uuid),public.rab_material_change_finish_cancel(uuid,uuid) TO service_role;

-- The booking lock is also the first lock in change_open, answer and expiry.
-- The check and the UPDATE therefore see one order of concurrent decisions.
CREATE FUNCTION public.rab_material_change_cancel_booking(
 p_booking uuid, p_traveler uuid, p_change uuid, p_seen_step integer,
 p_showed_review boolean, p_reason text, p_queue_notice boolean DEFAULT false
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $cancel_booking$
DECLARE b public.rent_buddy_bookings; refusal text; at_time timestamptz; basis text;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND OR p_traveler IS NULL OR b.traveler_id IS DISTINCT FROM p_traveler THEN RETURN 'forbidden'; END IF;
 IF b.status IS NULL OR b.status NOT IN ('pending','requested','confirmed','scheduled') THEN RETURN 'invalid_transition'; END IF;
 IF (p_change IS NULL) <> (p_seen_step IS NULL) OR p_seen_step < 1 THEN RETURN 'terms_changed'; END IF;
 IF p_change IS NOT NULL AND NOT EXISTS (
   SELECT FROM public.rab_material_changes m JOIN public.rab_material_change_steps s ON s.change_id=m.id
    WHERE m.id=p_change AND m.booking_id=p_booking AND s.step_no=p_seen_step
 ) THEN RETURN 'terms_changed'; END IF;
 refusal:=public.rab_material_change_cancellation_check(p_booking,p_change,p_seen_step,p_showed_review);
 IF refusal IS NOT NULL THEN RETURN refusal; END IF;
 -- A wall-clock boundary can pass even while holding the lock. Use the same
 -- timestamp as the cancellation trigger and refuse any change of meaning.
 at_time:=clock_timestamp();
 IF EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='open' AND m.initiator<>'traveller') THEN
   basis:='full';
 ELSE
   basis:=coalesce(public.rab_material_change_kept_basis(p_booking,at_time)->>'basis','none');
 END IF;
 IF basis='full' AND p_change IS NULL THEN RETURN 'terms_changed'; END IF;
 IF basis='review' AND NOT coalesce(p_showed_review,false) THEN RETURN 'review_required'; END IF;
 IF basis='review' AND p_change IS NULL THEN RETURN 'review_required'; END IF;
 IF basis<>'review' AND p_showed_review THEN RETURN 'terms_changed'; END IF;
 IF p_change IS NOT NULL AND NOT coalesce(p_showed_review,false) AND EXISTS (
   SELECT FROM public.rab_material_changes m WHERE m.id=p_change AND
     ((CASE WHEN m.imposed_from_step IS NOT NULL THEN p_seen_step>=m.imposed_from_step ELSE m.initiator<>'traveller' END)
      IS DISTINCT FROM (basis='full'))
 ) THEN RETURN 'terms_changed'; END IF;
 UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=at_time,
   cancellation_reason=p_reason,updated_at=at_time WHERE id=p_booking AND status=b.status AND traveler_id=p_traveler;
 IF NOT FOUND THEN RETURN 'invalid_transition'; END IF;
 IF p_queue_notice IS NOT TRUE THEN RAISE EXCEPTION 'cancellation_notice_required'; END IF;
 INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
 VALUES(p_booking,p_traveler,'cancelled_by_traveler',b.status,'cancelled_by_traveler',
    jsonb_build_object('cancellation_reason',p_reason,'hoursUntil',
      round(extract(epoch FROM (coalesce(b.rab_starts_at,(b.booking_date+coalesce(b.start_time::time,time '12:00')) AT TIME ZONE 'UTC')-at_time))/3600,1)));
 INSERT INTO public.rab_material_change_cancel_notices(booking_id) VALUES(p_booking);
 RETURN 'cancelled';
END $cancel_booking$;
REVOKE ALL ON FUNCTION public.rab_material_change_cancel_booking(uuid,uuid,uuid,integer,boolean,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_material_change_cancel_booking(uuid,uuid,uuid,integer,boolean,text,boolean) TO service_role;

-- A no-show cannot be reported while an imposed change waits for its answer or has run out and is not
-- cancelled yet. The deadline is capped by the start, so before it nobody can have failed to appear,
-- and after it the booking is to be cancelled with a full basis: a report in between would turn that
-- into a dispute against the traveller, by the party answerable for the change. The start is refused
-- in the same state (below). A request of the traveller's own does not stop a report, unless terms
-- were imposed in it and taken back: until the service starts the traveller can still cancel with a
-- full basis, whether that window is open or has ended, and a report before that would take the
-- cancellation away. Where the start is only known as a span (kept basis review), the rule here does
-- not refuse: the service may have begun, and a genuine report must not be held. The no-show route
-- has to check the real start itself.
CREATE FUNCTION public.rab_material_change_no_show_gate() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $noshow$
DECLARE kept jsonb;
BEGIN
 IF EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=NEW.id AND m.outcome='open' AND m.initiator<>'traveller')
 THEN RAISE EXCEPTION 'booking_no_show_blocked' USING DETAIL='reconfirmation_open'; END IF;
 kept:=public.rab_material_change_kept_basis(NEW.id);
 IF kept->>'basis'='full' THEN RAISE EXCEPTION 'booking_no_show_blocked' USING DETAIL='reconfirmation_open'; END IF;
 -- Inside the span of an estimated start the no-show is let through, and what was kept for the
 -- traveller at that moment is noted for the person who decides. It stands or falls with the move.
 IF kept IS NOT NULL THEN
  INSERT INTO public.rab_material_change_no_show_notes(booking_id,kept_from,noted_at,kept) VALUES (NEW.id,(kept->>'source')::uuid,clock_timestamp(),kept);
 END IF;
 RETURN NEW;
END $noshow$;
REVOKE ALL ON FUNCTION public.rab_material_change_no_show_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_no_show_gate BEFORE UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (OLD.status IN ('confirmed','scheduled') AND NEW.status='no_show_pending')
 EXECUTE FUNCTION public.rab_material_change_no_show_gate();

-- The no-show routes store their report before they move the booking. Refused only at the booking,
-- each try would leave an open no-show report against the other party, and such reports are counted.
-- So the report itself is refused first, in the same state. Only the report that names another party
-- (rent_buddy_safety_events, type no_show). A safety check-in is never refused by this draft.
CREATE FUNCTION public.rab_material_change_no_show_report_gate() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $report$
BEGIN
 -- Nothing is written onto the report: it is shown to the party who filed it. What was kept for the
 -- traveller when a no-show was let through is noted with the booking's move (the rule above).
 IF EXISTS (SELECT FROM public.rab_material_changes m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
     WHERE m.booking_id=NEW.booking_id AND m.outcome='open' AND b.status IN ('confirmed','scheduled') AND m.initiator<>'traveller')
    OR (EXISTS (SELECT FROM public.rent_buddy_bookings b WHERE b.id=NEW.booking_id AND b.status IN ('confirmed','scheduled'))
        AND public.rab_material_change_kept_basis(NEW.booking_id)->>'basis'='full')
 THEN RAISE EXCEPTION 'booking_no_show_blocked' USING DETAIL='reconfirmation_open'; END IF;
 RETURN NEW;
END $report$;
REVOKE ALL ON FUNCTION public.rab_material_change_no_show_report_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_no_show_report_gate BEFORE INSERT ON public.rent_buddy_safety_events
 FOR EACH ROW WHEN (NEW.event_type::text='no_show' AND NEW.booking_id IS NOT NULL)
 EXECUTE FUNCTION public.rab_material_change_no_show_report_gate();

-- Why a service cannot start, or empty. Here: a change still waits for the traveller's answer. The
-- deadline of a window is capped by the start, so an imposed window met at the start has run out and
-- the sweep cancels the booking. A request of the traveller's own that has run out holds nothing: the
-- original booking stands, and the sweep only has to write that down.
-- bookingMaterialChangeFinanceLinkProposal.sql replaces this body to add the payment that Finance
-- reports as outstanding.
CREATE FUNCTION public.rab_material_change_start_block(p_booking uuid) RETURNS text
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $block$
 SELECT CASE WHEN EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='open'
   AND NOT (m.initiator='traveller' AND m.deadline<=clock_timestamp())) THEN 'reconfirmation_open' END
$block$;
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

-- The agreed price in force, in minor units: the last one applied or accepted here, and before any
-- the booking's own total. Empty for a booking without a reviewed total. It is the price a first
-- payment has to be compared with: a lower price agreed before payment is in these records and not on
-- the booking. It says nothing about what was paid.
-- The booking's own total, and not its reviewed total: until the Buddy has accepted a request its
-- price can still move (the older change route, an add-on), and only total_usd moves with it. What
-- was agreed, and what checkout charges, is the total at acceptance; from then on the rule below
-- fixes it. On the quote path the two figures are the same.
CREATE FUNCTION public.rab_material_change_price_in_force(p_booking uuid) RETURNS bigint
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $force$
 SELECT coalesce((SELECT m.revised_minor FROM public.rab_material_changes m
    WHERE m.booking_id=b.id AND m.outcome IN ('applied','accepted') ORDER BY m.seq DESC LIMIT 1),
   CASE WHEN b.reviewed_total_minor IS NOT NULL THEN round(b.total_usd*100)::bigint END)
 FROM public.rent_buddy_bookings b WHERE b.id=p_booking
$force$;

-- One way to change a price. A booking that came through the quote path cannot change in place at all
-- (immutable_appointment_terms). A booking with a reviewed total and no quote version can: the older
-- change-request route writes total_usd onto it once the other party accepts, and the add-on route
-- raises it. Neither leaves a record here, so nothing is given back and nothing more is asked for.
-- This refuses such a write on an agreed booking. The price changes through rab_material_change_open;
-- the booking's own figures stay as reviewed, and rab_material_change_price_in_force gives the price.
-- A booking that is not agreed yet, and one without a reviewed total, are not touched.
CREATE FUNCTION public.rab_material_change_price_gate() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,public AS $price$
BEGIN
 RAISE EXCEPTION 'booking_price_change_unrecorded'
  USING DETAIL='The price of an agreed booking changes only through a recorded change of terms.',
        HINT='rab_material_change_open';
END $price$;
REVOKE ALL ON FUNCTION public.rab_material_change_price_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_price_gate BEFORE UPDATE ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (OLD.reviewed_total_minor IS NOT NULL AND OLD.status IN ('confirmed','scheduled','in_progress')
  AND (NEW.total_usd IS DISTINCT FROM OLD.total_usd OR NEW.reviewed_total_minor IS DISTINCT FROM OLD.reviewed_total_minor))
 EXECUTE FUNCTION public.rab_material_change_price_gate();

-- While a change waits for its answer, the date, the time, the length and the service of the booking
-- do not move by another way. The deadline was capped by the start as it stood; a start moved to
-- before the deadline would leave a booking that can neither start nor be reported, with a window
-- still open on the day. And the traveller would answer terms that moved without a step.
CREATE FUNCTION public.rab_material_change_terms_gate() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $terms$
BEGIN
 -- A request of the traveller's own that has run out holds nothing, as for the start.
 IF EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=NEW.id AND m.outcome='open'
   AND NOT (m.initiator='traveller' AND m.deadline<=clock_timestamp()))
 THEN RAISE EXCEPTION 'booking_terms_change_blocked' USING DETAIL='reconfirmation_open',HINT='rab_material_change_open'; END IF;
 RETURN NEW;
END $terms$;
REVOKE ALL ON FUNCTION public.rab_material_change_terms_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_terms_gate BEFORE UPDATE ON public.rent_buddy_bookings
 FOR EACH ROW WHEN (NEW.booking_date IS DISTINCT FROM OLD.booking_date OR NEW.start_time IS DISTINCT FROM OLD.start_time
   OR NEW.rab_starts_at IS DISTINCT FROM OLD.rab_starts_at OR NEW.duration_h IS DISTINCT FROM OLD.duration_h
   OR NEW.package_id IS DISTINCT FROM OLD.package_id)
 EXECUTE FUNCTION public.rab_material_change_terms_gate();

-- The add-on route stores the add-on first and raises the total in a second write. With the rule
-- above the second write is refused, and the add-on would stay attached, in no total and never
-- charged. So a priced add-on is refused here, before it is stored, on the same bookings. An add-on
-- without a price changes no total and is not touched.
CREATE FUNCTION public.rab_material_change_addon_gate() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $addon$
BEGIN
 IF EXISTS (SELECT FROM public.rent_buddy_bookings b WHERE b.id=NEW.booking_id AND b.reviewed_total_minor IS NOT NULL
     AND b.status IN ('confirmed','scheduled','in_progress'))
 THEN RAISE EXCEPTION 'booking_price_change_unrecorded'
  USING DETAIL='An add-on with a price raises the price of an agreed booking. That needs a recorded change of terms.',
        HINT='rab_material_change_open';
 END IF;
 RETURN NEW;
END $addon$;
REVOKE ALL ON FUNCTION public.rab_material_change_addon_gate() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_material_change_addon_gate BEFORE INSERT ON public.rent_buddy_booking_addons
 FOR EACH ROW WHEN (coalesce(NEW.price_usd,0)>0)
 EXECUTE FUNCTION public.rab_material_change_addon_gate();

-- May this booking be given this price? Empty when it may, and for every booking without a standing
-- operation of a coordinator. A coordinated booking's payer attested one amount (4232), held by that
-- operation: a lower price stays within it, a higher one was not attested, and the payment owners
-- refuse to collect it. Recorded and accepted all the same, it would leave the booking with an agreed
-- price that cannot be paid, and it could not start. On a Trail (4283) the stop counts as funded only
-- at the price of its plan, and a refund of a difference unfunds the whole Trail, so no other price
-- is taken there, lower or higher.
CREATE FUNCTION public.rab_material_change_reserved_refusal(p_booking uuid,p_price bigint) RETURNS text
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $reserved$
DECLARE op public.rab_owner_operations;
BEGIN
 SELECT * INTO op FROM public.rab_owner_operations WHERE booking_id=p_booking AND state IN ('held','executing','confirmed')
  ORDER BY generation DESC,quote DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_price<>op.amount_minor AND EXISTS (SELECT FROM public.trail_mixed_recoveries x WHERE x.rab=op.id) THEN RETURN 'trail_booking_price_changed'; END IF;
 IF p_price>op.amount_minor THEN RETURN 'fresh_payer_approval_required'; END IF;
 RETURN NULL;
END $reserved$;
REVOKE ALL ON FUNCTION public.rab_material_change_reserved_refusal(uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- Records a change of terms. p_window_seconds is the reconfirmation length the caller's policy gives; it
-- only matters for the change that opens a window. p_agreed_by is the Buddy's user who agreed: required
-- for a change the traveller asked for and for a lower price from the platform. On any other step of
-- the platform it is checked and stored if it is named; on the Buddy's own step it is ignored.
-- p_other_terms says whether THIS step changes anything but the price, against the terms as they
-- stood before the step, not against the booking. A step that only repeats or moves the price sends
-- false. A caller who sends true for a repeat records other terms that are not there: the window then
-- cannot end at once on a lower price, and somebody else's such step takes a traveller's request over.
-- p_starts_at is the start of an ordinary booking, which stores no instant of its own; it has to lie
-- within what the booking's local date and time can be anywhere, and is ignored where the booking
-- has its own instant.
CREATE FUNCTION public.rab_material_change_open(p_booking uuid,p_initiator text,p_revised_minor bigint,p_other_terms boolean,
  p_window_seconds integer,p_reference text,p_key text,p_agreed_by uuid DEFAULT NULL,p_starts_at timestamptz DEFAULT NULL) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $open$
DECLARE b public.rent_buddy_bookings; c public.rab_material_changes; t timestamptz; known uuid; n integer; base bigint; agreed uuid;
  starts timestamptz; earliest timestamptz; latest timestamptz; ask bigint; who text; buddys bigint; why text;
BEGIN
 IF p_booking IS NULL OR p_initiator IS NULL OR p_initiator NOT IN ('buddy','platform','traveller') OR p_revised_minor IS NULL OR p_revised_minor<0
    OR p_other_terms IS NULL OR p_window_seconds IS NULL OR p_window_seconds<=0 OR p_reference IS NULL OR length(btrim(p_reference))=0
    OR p_key IS NULL OR length(p_key)=0 THEN RETURN '{"error":"invalid_change"}'; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"no_such_booking"}'; END IF;
 SELECT s.change_id INTO known FROM public.rab_material_change_steps s JOIN public.rab_material_changes m ON m.id=s.change_id
  WHERE s.idempotency_key=p_key AND m.booking_id=p_booking;
 IF known IS NOT NULL AND EXISTS (
   SELECT FROM public.rab_material_change_steps s WHERE s.idempotency_key=p_key AND
     (s.initiator,s.revised_minor,s.other_terms,s.window_seconds,s.reference,s.agreed_by,s.supplied_start)
       IS DISTINCT FROM (p_initiator,p_revised_minor,p_other_terms,p_window_seconds,p_reference,
         CASE WHEN s.agreed_by IS NOT NULL THEN p_agreed_by END,
         CASE WHEN b.rab_starts_at IS NULL THEN p_starts_at END)
 ) THEN RETURN '{"error":"change_key_conflict"}'; END IF;
 IF known IS NOT NULL THEN RETURN public.rab_material_change_state(known)||'{"replayed":true}'; END IF;
 IF EXISTS (SELECT FROM public.rab_material_change_steps WHERE idempotency_key=p_key) THEN RETURN '{"error":"key_used_elsewhere"}'; END IF;
 t:=clock_timestamp();
 SELECT * INTO c FROM public.rab_material_changes WHERE booking_id=p_booking AND outcome='open' FOR UPDATE;
 IF FOUND AND (t>=c.deadline OR c.decline_pending_at IS NOT NULL) THEN
  PERFORM public.rab_material_change_close(c.id,'expired',NULL);
  -- A window that ran out, or was declined, and could not cancel its booking yet takes no further change.
  IF EXISTS (SELECT FROM public.rab_material_changes WHERE id=c.id AND outcome='open')
  THEN RETURN public.rab_material_change_state(c.id)||'{"error":"cancellation_refused"}'; END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
  c:=NULL;
 END IF;
 IF b.status::text NOT IN ('confirmed','scheduled') THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status); END IF;
 IF b.reviewed_total_minor IS NULL THEN RETURN '{"error":"reviewed_total_required"}'; END IF;
 -- The price in force: the last one applied or accepted here, and the booking total before any.
 base:=public.rab_material_change_price_in_force(p_booking);
 -- In an open window the Buddy may have set or agreed to a price of its own. The platform cannot go
 -- below that alone either: the Buddy agreed to 60 for more hours, not to 45.
 IF c.id IS NOT NULL THEN
  SELECT s.revised_minor INTO buddys FROM public.rab_material_change_steps s WHERE s.change_id=c.id AND (s.initiator='buddy' OR s.agreed_by IS NOT NULL)
   ORDER BY s.step_no DESC LIMIT 1;
 END IF;
 -- An agreement that is named is checked and stored, also where the step did not need one: the price
 -- of that step is then one the Buddy agreed to, and the platform cannot go below it alone later.
 IF p_initiator='traveller' OR (p_initiator='platform' AND (p_agreed_by IS NOT NULL OR p_revised_minor<greatest(base,coalesce(buddys,0)))) THEN
  IF p_agreed_by IS NULL OR NOT EXISTS (SELECT FROM public.rent_buddy_profiles bp WHERE bp.id=b.buddy_id AND bp.user_id=p_agreed_by)
  THEN RETURN '{"error":"buddy_agreement_required"}'; END IF;
  agreed:=p_agreed_by;
 END IF;
 -- The start. An ordinary booking has a local date and time and no zone.
 starts:=b.rab_starts_at;
 IF starts IS NULL AND b.booking_date IS NOT NULL THEN
  earliest:=(b.booking_date+coalesce(b.start_time::time,'00:00'::time)) AT TIME ZONE 'Etc/GMT-14';
  latest:=CASE WHEN b.start_time IS NULL THEN (b.booking_date+1)::timestamp ELSE b.booking_date+b.start_time::time END AT TIME ZONE 'Etc/GMT+12';
  IF p_starts_at IS NOT NULL AND (p_starts_at<earliest OR p_starts_at>latest) THEN RETURN '{"error":"invalid_change"}'; END IF;
  -- Omission on a follow-up step keeps the last known instant. Only a
  -- booking with no known instant needs the conservative local-date bound.
  starts:=coalesce(p_starts_at,
    (SELECT s.effective_start FROM public.rab_material_change_steps s
      WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1),earliest);
 END IF;
 -- A price this booking cannot be given is refused before anything is stored. The price in force
 -- again is no new price: a step back to it, or one that changes other terms only, is taken.
 IF p_revised_minor<>base THEN
  why:=public.rab_material_change_reserved_refusal(p_booking,p_revised_minor);
  IF why IS NOT NULL THEN RETURN jsonb_build_object('error',why); END IF;
 END IF;
 IF c.id IS NOT NULL THEN
  -- A price-only step cannot reschedule an already known start. A change
  -- to other terms can move it, but never move the reply deadline later.
  IF starts IS NOT NULL AND t>=starts THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status,'reason','start_reached'); END IF;
  IF p_starts_at IS NOT NULL AND b.rab_starts_at IS NULL THEN
   IF c.start_given AND NOT p_other_terms AND p_starts_at IS DISTINCT FROM
     (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)
   THEN RETURN '{"error":"start_already_given"}'; END IF;
   IF NOT c.start_given THEN
    UPDATE public.rab_material_changes SET starts_at=p_starts_at,start_given=true WHERE id=c.id;
   END IF;
  END IF;
  SELECT count(*)+1 INTO n FROM public.rab_material_change_steps WHERE change_id=c.id;
  INSERT INTO public.rab_material_change_steps VALUES (c.id,n,p_initiator,p_revised_minor,p_other_terms,p_window_seconds,CASE WHEN b.rab_starts_at IS NULL THEN p_starts_at END,starts,p_reference,p_key,t,agreed);
  -- Whose window it is now. One that began with imposed terms stays imposed. One that began as the
  -- traveller's request is imposed while a step of somebody else changed other terms, or while the
  -- price stands above both the agreed price and the price the traveller asked for last: the Buddy
  -- who answers 55 to a request for 60, or repeats the 60, imposes nothing, and one who went to 65 and
  -- comes back to 60 hands the window back. Otherwise it is the traveller's, and silence restores.
  -- Only somebody else's step hands a window back, and the price the traveller asked for is the last
  -- one from while the window was theirs: a traveller who repeats an imposed 65 has not asked for it,
  -- also not once the window has been handed back. Imposed terms are taken by an answer, not by a
  -- step. The asked price is stored with the window and moves only with a traveller's step in a
  -- window that was the traveller's before that step.
  who:=c.initiator;
  ask:=CASE WHEN p_initiator='traveller' AND c.initiator='traveller' THEN p_revised_minor ELSE c.traveller_ask_minor END;
  IF ask IS NOT NULL THEN
   IF p_revised_minor>greatest(c.original_minor,ask)
      OR EXISTS (SELECT FROM public.rab_material_change_steps s WHERE s.change_id=c.id AND s.initiator<>'traveller' AND s.other_terms) THEN
    IF c.initiator='traveller' AND p_initiator<>'traveller' THEN who:=p_initiator; END IF;
   ELSIF p_initiator<>'traveller' THEN who:='traveller'; END IF;
  END IF;
  UPDATE public.rab_material_changes SET revised_minor=p_revised_minor,deadline=least(deadline,starts),initiator=who,traveller_ask_minor=ask,
    handed_back_from=CASE WHEN who='traveller' AND c.initiator<>'traveller' THEN c.initiator ELSE handed_back_from END,
    imposed_from_step=CASE WHEN who<>'traveller' AND c.initiator='traveller' THEN coalesce(imposed_from_step,n) ELSE imposed_from_step END,
    effect_changed_at_step=CASE WHEN (who='traveller')<>(c.initiator='traveller') THEN n ELSE effect_changed_at_step END WHERE id=c.id;
  -- The window as a whole. If no step changed anything but the price, and the price is now not above
  -- the one in force, nothing is left to answer: a lower price alone applies at once and never puts
  -- the booking at risk, and the price in force again is no change. The window ends here, so silence
  -- can no longer cancel the booking.
  IF p_revised_minor<=c.original_minor AND NOT EXISTS (SELECT FROM public.rab_material_change_steps s WHERE s.change_id=c.id AND s.other_terms) THEN
   IF p_revised_minor<c.original_minor THEN
    UPDATE public.rab_material_changes SET outcome='applied',decided_at=t,refund_scope='difference',refund_reason='price_decreased',
      booking_status_after=b.status::text,delivery=public.rab_material_change_delivery(b.status::text,t,starts) WHERE id=c.id;
   ELSE
    UPDATE public.rab_material_changes SET outcome='restored',decided_at=t,refund_scope='original_policy',
      booking_status_after=b.status::text,delivery=public.rab_material_change_delivery(b.status::text,t,starts) WHERE id=c.id;
   END IF;
  END IF;
  RETURN public.rab_material_change_state(c.id);
 END IF;
 IF NOT p_other_terms AND p_revised_minor=base THEN RETURN '{"error":"nothing_changed"}'; END IF;
 IF NOT p_other_terms AND p_revised_minor<base THEN
  -- Only the price went down, by the Buddy, the platform, or the traveller with the Buddy's agreement.
  -- Nothing waits and nothing is put at risk.
  INSERT INTO public.rab_material_changes(booking_id,initiator,original_minor,revised_minor,currency,opened_at,starts_at,outcome,decided_at,refund_scope,refund_reason,booking_status_after,delivery,
     start_given,made_from_date,made_from_time)
   VALUES (p_booking,p_initiator,base,p_revised_minor,'USD',t,starts,'applied',t,'difference','price_decreased',b.status::text,
     public.rab_material_change_delivery(b.status::text,t,starts),
     b.rab_starts_at IS NOT NULL OR p_starts_at IS NOT NULL,b.booking_date,b.start_time::text) RETURNING * INTO c;
 ELSE
  -- A change to answer needs time to answer it in. At or after the start none is left.
  IF starts IS NOT NULL AND t>=starts THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status,'reason','start_reached'); END IF;
  INSERT INTO public.rab_material_changes(booking_id,initiator,original_minor,revised_minor,currency,opened_at,starts_at,deadline,traveller_ask_minor,
     start_given,made_from_date,made_from_time)
   VALUES (p_booking,p_initiator,base,p_revised_minor,'USD',t,starts,
     least(t+make_interval(secs=>p_window_seconds),coalesce(starts,'infinity')),
     CASE WHEN p_initiator='traveller' THEN p_revised_minor END,
     b.rab_starts_at IS NOT NULL OR p_starts_at IS NOT NULL,b.booking_date,b.start_time::text) RETURNING * INTO c;
 END IF;
 INSERT INTO public.rab_material_change_steps VALUES (c.id,1,p_initiator,p_revised_minor,p_other_terms,p_window_seconds,CASE WHEN b.rab_starts_at IS NULL THEN p_starts_at END,starts,p_reference,p_key,t,agreed);
 RETURN public.rab_material_change_state(c.id);
END $open$;

-- The traveller's answer. At or after the deadline it is too late, whatever it says.
CREATE FUNCTION public.rab_material_change_answer(p_booking uuid,p_actor uuid,p_answer text,p_change uuid,p_step integer) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $answer$
DECLARE b public.rent_buddy_bookings; c public.rab_material_changes; t timestamptz; why text;
BEGIN
 IF p_answer IS NULL OR p_answer NOT IN ('accept','decline') THEN RETURN '{"error":"invalid_answer"}'; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"no_such_booking"}'; END IF;
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM b.traveler_id THEN RETURN '{"error":"not_the_traveller"}'; END IF;
 IF p_change IS NULL THEN RETURN '{"error":"change_required"}'; END IF;
 SELECT * INTO c FROM public.rab_material_changes WHERE id=p_change AND booking_id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"no_such_change"}'; END IF;
 -- A decline can switch between restoring and cancelling. Require the exact displayed
 -- step on every answer, including after a hand-back to the original traveller.
 IF p_answer='decline' AND c.effect_changed_at_step IS NOT NULL AND p_step IS NULL
 THEN RETURN public.rab_material_change_state(c.id)||'{"error":"terms_changed"}'; END IF;
 IF p_step IS NULL THEN RETURN '{"error":"seen_step_required"}'; END IF;
 IF p_step IS DISTINCT FROM (SELECT max(step_no) FROM public.rab_material_change_steps WHERE change_id=c.id)
 THEN RETURN public.rab_material_change_state(c.id)||'{"error":"terms_changed"}'; END IF;
 IF c.outcome<>'open' THEN RETURN public.rab_material_change_state(c.id)||'{"replayed":true}'; END IF;
 t:=clock_timestamp();
 IF t>=c.deadline THEN RETURN public.rab_material_change_close(c.id,'expired',NULL); END IF;
 -- A decline whose cancellation was refused stands. An acceptance sent after it changes nothing.
 IF c.decline_pending_at IS NOT NULL THEN RETURN public.rab_material_change_close(c.id,'declined',p_actor); END IF;
 IF p_answer='decline' THEN RETURN public.rab_material_change_close(c.id,'declined',p_actor); END IF;
 -- Terms cannot be accepted for a booking that has started or ended. The window stays and runs out.
 IF b.status::text NOT IN ('confirmed','scheduled') THEN RETURN jsonb_build_object('error','booking_not_changeable','status',b.status); END IF;
 -- The booking may have become a coordinated one, or a Trail's stop, after the change was recorded.
 -- The price is not accepted then. The window stays, and ends by a decline or by its deadline.
 IF c.revised_minor<>c.original_minor THEN
  why:=public.rab_material_change_reserved_refusal(p_booking,c.revised_minor);
  IF why IS NOT NULL THEN RETURN public.rab_material_change_state(c.id)||jsonb_build_object('error',why); END IF;
 END IF;
 UPDATE public.rab_material_changes SET outcome='accepted',decided_at=t,decided_by=p_actor,
   refund_scope=CASE WHEN c.revised_minor<c.original_minor THEN 'difference' ELSE 'none' END,
   refund_reason=CASE WHEN c.revised_minor<c.original_minor THEN 'price_decreased' END,booking_status_after=b.status::text,
   delivery=public.rab_material_change_delivery(b.status::text,t,
     (SELECT s.effective_start FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1)) WHERE id=c.id;
 RETURN public.rab_material_change_state(c.id);
END $answer$;

-- The sweep. Each window that has run out, or was declined and could not cancel yet, is closed under
-- its booking's lock. It never waits for a booking: one that somebody else holds right now is left
-- for the next pass, so the sweep cannot be part of a deadlock with a job that locks bookings in
-- another order. So is one whose cancellation was refused; those are tried last. At most p_limit
-- windows a pass. Returns how many were closed.
CREATE FUNCTION public.rab_material_change_expire_due(p_limit integer DEFAULT 200) RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $due$
DECLARE d record; n integer:=0;
BEGIN
 -- Claim eligible bookings before counting them against the limit. A busy first page
 -- must not prevent other workers from reaching the next unlocked booking.
 FOR d IN SELECT m.id,m.booking_id FROM public.rab_material_changes m
   JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
   WHERE m.outcome='open' AND (m.deadline<=clock_timestamp() OR m.decline_pending_at IS NOT NULL)
   ORDER BY m.cancellation_refused_at NULLS FIRST,m.deadline,m.id
   LIMIT greatest(coalesce(p_limit,200),1) FOR UPDATE OF b SKIP LOCKED LOOP
  IF EXISTS (SELECT FROM public.rab_material_changes WHERE id=d.id AND outcome='open' AND (deadline<=clock_timestamp() OR decline_pending_at IS NOT NULL)) THEN
   -- A cancellation that another rule refused leaves its window open and is not counted.
   IF NOT public.rab_material_change_close(d.id,'expired',NULL) ? 'error' THEN n:=n+1; END IF;
  END IF;
 END LOOP;
 RETURN n;
END $due$;

REVOKE ALL ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz),
  public.rab_material_change_answer(uuid,uuid,text,uuid,integer),public.rab_material_change_expire_due(integer),
  public.rab_material_change_start_block(uuid),public.rab_material_change_price_in_force(uuid),
  public.rab_material_change_cancellation_check(uuid,uuid,integer,boolean),public.rab_material_change_kept_basis(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz),
  public.rab_material_change_answer(uuid,uuid,text,uuid,integer),public.rab_material_change_expire_due(integer),
  public.rab_material_change_start_block(uuid),public.rab_material_change_price_in_force(uuid),
  public.rab_material_change_cancellation_check(uuid,uuid,integer,boolean),public.rab_material_change_kept_basis(uuid,timestamptz) TO service_role;

-- What the payment owners read. Facts only: no amount to refund is worked out here beyond the two
-- price differences, and nothing says whether money was taken. One row per change, so change_id can
-- key one refund. original_minor is the price in force before this change. Both differences are of
-- the service price: no tip, no tax and no payer fee are in them. Scope "review" is for a person.
-- seq rises with every record and orders a booking's decisions. decided_by is the traveller who
-- answered; agreed_by is the Buddy's user who agreed, where that was required or named. The prices are what
-- was agreed, absolute; whether an agreed higher price was paid is not known here.
-- Added for the price history: price_role says, for a decision that changed the price, whether it is
-- the one that set the price last (latest_price) or one that a later decision replaced (superseded,
-- with replaced_by). It is read from the order of the decisions; no decided row is changed for it.
-- An accepted change of other terms at the same price is not a price decision and replaces none.
-- booking_original_minor is the price first agreed; change_reference the caller's reference of the
-- last step.
-- A window can hold several steps by different parties. initiator says whose window it was when it
-- ended. For a cancelled booking (declined, expired) the answerable party is in refund_reason, not
-- in initiator: a window whose imposed terms were taken back ends as the traveller's, and its
-- cancellation still has the imposing party as its reason. A record with kept_from was written at a
-- cancellation after its window had ended: it has no steps and no price change, and its initiator is
-- the party that had imposed. price_set_by says who made the step that set its final price, and agreed_by is the Buddy's
-- user who agreed to that price, at that step or a later one at the same price. So a price the Buddy
-- set in a window that the platform opened is shown as the Buddy's.
-- decrease_minor and increase_minor are differences of agreed prices. They are not amounts to refund
-- or to charge: those are Finance's.
CREATE VIEW public.rab_material_change_refund_basis WITH (security_invoker=true) AS
 SELECT c.id AS change_id,c.seq,c.booking_id,
   -- What the decision means for money. Empty where it changes no price and cancels nothing, and for
   -- a record that waits for a person.
   CASE WHEN c.outcome IN ('declined','expired') THEN 'cancelled' WHEN c.refund_scope='difference' THEN 'price_reduced'
        WHEN c.outcome='accepted' AND c.revised_minor>c.original_minor THEN 'price_increased' END AS kind,
   c.outcome,c.initiator,c.cause,c.refund_scope,c.refund_reason,c.currency,
   c.original_minor,c.revised_minor,greatest(c.original_minor-c.revised_minor,0) AS decrease_minor,
   greatest(c.revised_minor-c.original_minor,0) AS increase_minor,c.decided_at,c.decided_by,c.booking_status_after,c.delivery,
   ps.agreed_by,ps.price_set_by,
   CASE WHEN c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor THEN CASE WHEN nx.id IS NULL THEN 'latest_price' ELSE 'superseded' END END AS price_role,
   nx.id AS replaced_by,
   (SELECT f.original_minor FROM public.rab_material_changes f WHERE f.booking_id=c.booking_id ORDER BY f.seq LIMIT 1) AS booking_original_minor,
   st.reference AS change_reference,
   -- Set on a record written at a cancellation after its window had ended: the window that kept the full refund.
   c.kept_from
 FROM public.rab_material_changes c
 LEFT JOIN LATERAL (SELECT s.reference FROM public.rab_material_change_steps s WHERE s.change_id=c.id ORDER BY s.step_no DESC LIMIT 1) st ON true
 LEFT JOIN LATERAL (SELECT x.initiator AS price_set_by,
     (SELECT s2.agreed_by FROM public.rab_material_change_steps s2 WHERE s2.change_id=c.id AND s2.step_no>=x.step_no AND s2.agreed_by IS NOT NULL
       ORDER BY s2.step_no DESC LIMIT 1) AS agreed_by
   FROM (SELECT s.step_no,s.initiator,s.revised_minor,lag(s.revised_minor) OVER (ORDER BY s.step_no) AS before FROM public.rab_material_change_steps s WHERE s.change_id=c.id) x
   WHERE x.before IS DISTINCT FROM x.revised_minor ORDER BY x.step_no DESC LIMIT 1) ps ON true
 LEFT JOIN LATERAL (SELECT m.id FROM public.rab_material_changes m WHERE m.booking_id=c.booking_id AND m.outcome IN ('accepted','applied')
    AND m.revised_minor<>m.original_minor AND m.seq>c.seq ORDER BY m.seq LIMIT 1) nx ON c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor
 WHERE c.outcome<>'open';
REVOKE ALL ON public.rab_material_change_refund_basis FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_refund_basis TO service_role;

-- The agreed prices of a booking at a glance, for every booking with a record here:
--   original_agreed_minor  the price first agreed
--   latest_accepted_minor  the price agreed last: the last accepted or applied one, else the first
--   price_change_id        the decision that set that price; empty while the first price stands
--   proposed_minor ...     a price that waits for the traveller's answer, with its step and deadline
--   superseded_prices      how many earlier price decisions it replaced
--   proposed_decline_pending  the traveller declined the waiting proposal, and its cancellation is still owed
-- Nothing here says what was paid. An agreed price is not a collected one.
CREATE VIEW public.rab_material_change_price_state WITH (security_invoker=true) AS
 SELECT f.booking_id,f.original_minor AS original_agreed_minor,coalesce(la.revised_minor,f.original_minor) AS latest_accepted_minor,
   la.id AS price_change_id,op.id AS proposed_change_id,op.revised_minor AS proposed_minor,op.deadline AS proposed_deadline,
   CASE WHEN op.id IS NOT NULL THEN (SELECT count(*)::int FROM public.rab_material_change_steps s WHERE s.change_id=op.id) END AS proposed_step,
   (SELECT greatest(count(*)::int-1,0) FROM public.rab_material_changes m WHERE m.booking_id=f.booking_id AND m.outcome IN ('accepted','applied')
      AND m.revised_minor<>m.original_minor) AS superseded_prices,
   CASE WHEN op.id IS NOT NULL THEN op.decline_pending_at IS NOT NULL END AS proposed_decline_pending
 FROM (SELECT DISTINCT ON (booking_id) booking_id,original_minor FROM public.rab_material_changes ORDER BY booking_id,seq) f
 LEFT JOIN LATERAL (SELECT m.id,m.revised_minor FROM public.rab_material_changes m WHERE m.booking_id=f.booking_id AND m.outcome IN ('accepted','applied')
    AND m.revised_minor<>m.original_minor ORDER BY m.seq DESC LIMIT 1) la ON true
 LEFT JOIN public.rab_material_changes op ON op.booking_id=f.booking_id AND op.outcome='open';
REVOKE ALL ON public.rab_material_change_price_state FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_price_state TO service_role;
