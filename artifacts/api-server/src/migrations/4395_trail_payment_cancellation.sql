-- 4395. Cancelling a Trail payment without the carrier, and releasing holds after a withdrawal.
-- (PROVISIONAL NUMBER: Codex owns numbering. Extends 4385; the owner's decisions of 2026-12-18.)
--
-- The rule. Nobody is told that a payment is cancelled while it can still be captured.
--   * A payer may ask to cancel a payment whose capture was started ('request_cancel'), and an
--     operator may (trail_fare_operator_cancel). Asking ends the permission, so nothing new is
--     claimed. It confirms nothing: the payment stays pending until an observation says
--     'canceled', after which the processor refuses a capture for good, or captured>0.
--   * Every confirmed payment withdrawal ends the permission of the payments already sent to the
--     processor for that request. Before this, only the fare's own door did, and a hold survived
--     the other three. A payment whose capture is pending is left alone: it was not confirmed.
--     That is for good. The review names the fares whose payment ended, and an approval with no
--     other fare left is refused ('payment_ended') instead of being accepted and leading nowhere.
--     New fares (a new quote) have payments of their own. A permission that was never sent to the
--     processor ended nothing, so it can be given again after its withdrawal.
--   * A payment has ended when no capture was ever claimed for it, or when the processor cancelled it.
--     Withdrawn during a capture it is not over: the review says 'payment_pending', and nobody is sent
--     to new fares by a payment that may still be taken.
--   * A fare that several people share needs all of their payments. Two separate checks stop the others
--     from being held, charged or asked for their permission:
--       'share_ended'      one of the payments has ended for good, or all of its money went back (refunds
--                          and lost disputes). The review names those fares too, and refuses an approval
--                          with no other fare left. A hold that is left is for operators to cancel.
--       'share_unsettled'  one of them was sent, its permission has ended, and it has no outcome yet. Or it was
--                          taken, all that is left of it was asked back, and the answer is not on record. If that
--                          payment stands after all, the others can go on. So nothing else follows from it:
--                          their holds are good, and no operator can cancel them.
--   * Nobody is charged for a shared fare before every share of it is on hold ('share_waiting'). It is
--     checked when a capture is claimed. The captures still follow one another, so one can fail after
--     another succeeded. Whoever paid is told then, and that payment is on the operators' list until the
--     other share is paid after all or the money went back in full ('others_unpaid'). So is one whose other share
--     is blocked by another payment for the same activity.
--   * Waiting holds are read again at the processor (trail_fare_due_reads), so that one that ran out is
--     noticed without a webhook. That ends its payment, and the fare for the others: nobody is charged,
--     and each of them is told (trail_fare_news).
--   * One activity is not charged twice on a trip, whoever pays, nor twice to one payer on two trips (the
--     owner's decisions of 2026-12-19 and 2026-12-22). A charge waits while another payment for it, from other
--     fares, may still be taken or was taken and did not go back in full (trail_fare_earlier). A replaced review
--     or another payer changes nothing about that. Approving and holding the new fare stay possible. A
--     share that waits for that counts as not ready, so nobody else is charged for the fare meanwhile. Several
--     people pay for one activity only as shares of one fare, each with a permission and a hold of their own.
--   * The same activity is the same occurrence of the same issuer, whatever the booking is called, whenever it
--     takes place and however capitals and spaces are written. Another occurrence has another name. A ride has no
--     such name. It is the same one between the same places with the same provider when the times to leave overlap,
--     or when it belongs to the same plan of the same trail, where another time is a moved ride. For another payer
--     it also has to carry one of the same people.
--   * Nobody lets go of their share while somebody else's of the same fare is being taken or was taken (the owner's
--     decision of 2026-12-22). The withdrawal is recorded and paused ('withdrawal_paused'): the hold stays, no
--     share of the fare is taken any more, nothing is refunded, and operators have it. It ends when an operator
--     cancels the share, when the payer takes the withdrawal back ('keep'), or by itself once the other payment
--     turned out not to be taken or came back in full. A whole-review withdrawal still takes back at once what
--     the person shared. Only the payment waits.
--   * A payment that was taken is not withdrawn ('already_charged'): only a refund returns the money.
--   * A refund that was asked for and never answered is sent again under its own key, so it stays one refund
--     (trail_fare_due_credits). One that the processor refused for good is on record (trail_fare_credit_refused), so it
--     does not count as money on its way back any more. Operators have both ('refund_unanswered', 'refund_refused').
--   * Whoever could not be charged yet when their share was put on hold hears when they can be (waited_at, 'ready').
--   * A payment that was taken and has to be settled stays with the operators after the fare that waits for it ran out.
--     It leaves their list when the money went back in full, when nothing is left to settle, or when an operator
--     closes the case (trail_fare_operator_close). Closing moves no money and allows no charge. What was closed is on
--     record (case_closed_for), and anything else that has to be settled later is a case again.
--   * An operator who sent money back outside the processor records how much, under a case (trail_fare_outside_returns).
--     It counts as money that went back everywhere here: for what can still be refunded, for the others who share the
--     fare, for a new fare for the activity, and for the deletion of the payer's account (trail_fare_return_owed, which
--     4411 asks). Closing a case does none of that. It is no refund of the processor and is in no journal. A wrong entry
--     is corrected, never removed.
--   * A credit of the carrier that comes after an operator closed the case, or recorded money as returned, may be for money
--     that went back already. It is neither offered nor sent until the operator recorded how much went back, or that nothing did
--     (held_credits, 'credit_held'). What was recorded counts for it. Until then the money still has to go back.
--   * A refund that ended because an operator closed the case keeps that mark (closed_ref), whatever the processor says later:
--     the operator may have sent the money, so the others go on waiting until it is on record. If the processor took it up
--     or refused it after all, the payment is a case again.
--   * A review notes what the carrier confirms now (carrier_terms, carrier_until). A hold for other terms
--     cannot be taken, so it is on the operators' list as well, until the carrier goes back to them. The list
--     says when the carrier last answered (carrier_said_at), be it to a look, a hold or a charge.
--   * trail_fare_due_releases is the list of what is still held although its permission ended.
--     It is worked out from the records, so a hold that lands late is on it too, and so is a payment
--     whose creation the processor never answered. Whoever takes a row asks the processor to cancel
--     and reads the answer back. Nothing here says it is released.
--   * trail_fare_pending_payers tells who has to hear, when a trip ends for them, that a payment
--     they started may still go through, and who has not been told yet.
--
-- Unchanged: 4385's file, its mark and its definition of pending; every signature, owner and grant; the
-- budget snapshot the claim compares; disputes, what the processor may refund and what counts as refunded there, the
-- journal and payouts. Only what was returned outside the processor comes off what may still be refunded. A payment ended here is never charged again: one payment per booking and
-- payer, and the processor does not take a cancelled one.
--
-- Apply after 4385. Nothing between the two touches what this replaces. No drain: a process from
-- before this file keeps its answers, without the reasons that are new here. A withdrawal in the
-- review that the old text confirmed, before or while this is installed, left its payment's permission
-- standing: trail_fare_end_withdrawn ends it, here for everything on record and then with every run of
-- the list. Roll back BEFORE 4385, whose own rollback refuses while these definitions are installed.
-- Rollback: db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql.
--
-- The postcondition below repeats every check of 4385's, with the two definitions replaced here.
-- certify:supersedes-postconditions 4385_trail_capture_withdrawal_fence.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $pre$
DECLARE item record;
BEGIN
  IF to_regprocedure('public.trail_fare_due_releases(integer,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4395): payment cancellation is already installed';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695'),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, '7b5eb9e3cbbc25e70a3bea75d668e16fb61a1daea45490cb757583a6b5060844')
  ) AS v(owner, definer, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4395): % is not the definition 4385 or 4285 left', item.owner;
    END IF;
  END LOOP;
END $pre$;

ALTER TABLE public.trail_fare_instructions
  ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS operator_canceled_at timestamptz,
  ADD COLUMN IF NOT EXISTS operator_canceled_by uuid,
  ADD COLUMN IF NOT EXISTS operator_case text,
  ADD COLUMN IF NOT EXISTS release_tried_at timestamptz,
  ADD COLUMN IF NOT EXISTS release_tries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payer_told_at timestamptz,
  ADD COLUMN IF NOT EXISTS carrier_terms jsonb,
  ADD COLUMN IF NOT EXISTS carrier_until bigint,
  ADD COLUMN IF NOT EXISTS carrier_said_at timestamptz,
  ADD COLUMN IF NOT EXISTS activity jsonb,
  ADD COLUMN IF NOT EXISTS hold_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS news_told text,
  ADD COLUMN IF NOT EXISTS withdrawal_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS withdrawal_taken_back_at timestamptz,
  ADD COLUMN IF NOT EXISTS case_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS case_closed_by uuid,
  ADD COLUMN IF NOT EXISTS case_closed_ref text,
  ADD COLUMN IF NOT EXISTS case_closed_for jsonb,
  ADD COLUMN IF NOT EXISTS held_credits jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS waited_at timestamptz;
ALTER TABLE public.trail_fare_credit_requests
  ADD COLUMN IF NOT EXISTS asked_at timestamptz DEFAULT statement_timestamp(),
  ADD COLUMN IF NOT EXISTS tried_at timestamptz,
  ADD COLUMN IF NOT EXISTS tries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS closed_ref text;
-- Money that an operator returned outside the processor, for example by bank transfer. An entry is never changed or
-- removed: a wrong one is corrected, and stays. `credits`: the refunds that had no effect when it was recorded.
-- Nought says that nothing went back, which is the answer to a credit that is held for that question.
CREATE TABLE IF NOT EXISTS public.trail_fare_outside_returns (
 id uuid PRIMARY KEY, instruction uuid NOT NULL REFERENCES public.trail_fare_instructions(id),
 amount_minor bigint NOT NULL CHECK (amount_minor >= 0), case_ref text NOT NULL, credits text[] NOT NULL,
 recorded_by uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 corrected_by uuid, corrected_ref text, corrected_at timestamptz,
 CONSTRAINT trail_fare_outside_returns_corrected CHECK (num_nonnulls(corrected_by, corrected_ref, corrected_at) IN (0, 3))
);
CREATE UNIQUE INDEX IF NOT EXISTS trail_fare_outside_returns_once ON public.trail_fare_outside_returns (instruction, case_ref) WHERE corrected_at IS NULL AND amount_minor > 0;
ALTER TABLE public.trail_fare_outside_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_outside_returns FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.trail_fare_outside_returns IS
  'Money that an operator returned to the payer outside the processor. Not a refund of the processor, and in no journal. Never bank or personal details.';
-- A fare is compared with everything on its trip.
CREATE INDEX IF NOT EXISTS trail_fare_instructions_by_trip ON public.trail_fare_instructions (trip_id);
COMMENT ON COLUMN public.trail_fare_instructions.withdrawal_requested_at IS
  'When the payer first asked to withdraw while somebody else''s share of the fare was being taken or had been taken. A request, never an outcome.';
COMMENT ON COLUMN public.trail_fare_instructions.case_closed_at IS
  'When an operator last closed the case of this payment, which had been taken. Closing moves no money and allows no charge.';
COMMENT ON COLUMN public.trail_fare_instructions.case_closed_for IS
  'What had to be settled when an operator last closed the case (trail_fare_to_settle). Anything beyond it is a case again.';
COMMENT ON COLUMN public.trail_fare_instructions.waited_at IS
  'When this share was put on hold while it could not be charged yet. Null: nothing stood in its way then.';
COMMENT ON COLUMN public.trail_fare_credit_requests.asked_at IS
  'When this refund was asked for. Requests from before 4395 carry the time at which it was installed.';
COMMENT ON COLUMN public.trail_fare_credit_requests.tried_at IS
  'When the sweep or the payer last sent this refund again because it had no answer.';
COMMENT ON COLUMN public.trail_fare_credit_requests.closed_ref IS
  'The case under which an operator ended this refund because it had no answer. It stays, whatever the processor says later.';
COMMENT ON COLUMN public.trail_fare_instructions.held_credits IS
  'Credits of the carrier that came after an operator closed the case or recorded returned money, with the amount and when each was first seen.';
COMMENT ON COLUMN public.trail_fare_instructions.cancel_requested_at IS
  'When the payer or an operator first asked to cancel a payment already sent to the processor. A request, never an outcome.';
COMMENT ON COLUMN public.trail_fare_instructions.operator_case IS
  'The operator''s opaque case reference. Never a name, a message or card details.';

COMMENT ON COLUMN public.trail_fare_instructions.carrier_terms IS
  'What the carrier last confirmed for this fare, as [issuer, booking, receipt, settlement], whichever payer asked. Empty when it confirmed another price or other terms than the review has. Null: not asked yet.';
COMMENT ON COLUMN public.trail_fare_instructions.carrier_until IS
  'Until when this payer could pay by that answer. Only from their own review: the same fare can end earlier for another payer.';
COMMENT ON COLUMN public.trail_fare_instructions.carrier_said_at IS
  'When the carrier last answered about this fare, whichever payer asked, to the minute. Null: not since the permission was given.';
COMMENT ON COLUMN public.trail_fare_instructions.activity IS
  'What this pays for, kept because the review can be deleted with its trip: a digest of issuer and occurrence, the trip, plan, trail and line, and for a ride also when it may leave and who rides. Null: it could not be worked out.';
COMMENT ON COLUMN public.trail_fare_instructions.hold_read_at IS
  'When this payment was last taken to be read at the processor while it waits.';
COMMENT ON COLUMN public.trail_fare_instructions.news_told IS
  'The last thing about this payment that its payer was told although they did nothing (trail_fare_news).';
COMMENT ON COLUMN public.trail_fare_instructions.payer_told_at IS
  'When the notice was stored that this payment goes on although the trip, or the payer''s place on it, has ended.';

-- Money was captured, or the processor cancelled the payment. The same definition as 4385's.
CREATE FUNCTION public.trail_fare_settled(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_observations o
  WHERE o.instruction = $1 AND (o.captured > 0 OR o.state = 'canceled'));
$$;

-- The payer asked to withdraw while somebody else's share was charged, and nothing has settled that yet.
CREATE FUNCTION public.trail_fare_paused(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND g.withdrawal_requested_at IS NOT NULL
  AND g.withdrawn_at IS NULL AND NOT public.trail_fare_settled(g.id));
$$;

-- A payment of this review that a withdrawal would end for good. Nobody has ended it yet.
CREATE FUNCTION public.trail_fare_sent(payer_id uuid, target uuid, request uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND g.claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
   AND g.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(g.id));
$$;

-- A payment that was sent and ended without money being taken. It cannot be started again, and it cannot
-- be taken any more: its permission ended before any capture was claimed, or the processor cancelled it.
CREATE FUNCTION public.trail_fare_payment_ended(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND g.claimed_at IS NOT NULL
  AND ((g.withdrawn_at IS NOT NULL AND g.capture_claimed_at IS NULL) OR public.trail_fare_settled(g.id))
  AND NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.captured > 0));
$$;

-- What operators recorded as returned outside the processor, without the entries that were corrected.
CREATE FUNCTION public.trail_fare_returned_outside(instruction_id uuid) RETURNS bigint
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT coalesce(sum(r.amount_minor),0)::bigint FROM public.trail_fare_outside_returns r WHERE r.instruction = $1 AND r.corrected_at IS NULL;
$$;

-- A payment that was captured and whose money all went back: refunded, returned outside the processor, or lost in a dispute.
-- The latest report counts, so a refund that failed later is not one. Of each dispute, the state that stands.
-- `asked`: what was asked back counts as well, as long as the answer to one of those requests is not on record. A request
-- that ended because an operator closed the case has none, but for what was recorded: the operator may have sent the rest back as well.
-- That stays so when the processor says later that it failed.
CREATE FUNCTION public.trail_fare_returned(instruction_id uuid, asked boolean DEFAULT false) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT coalesce((SELECT o.captured > 0 AND o.captured <= greatest(o.refunded,CASE WHEN $2 THEN (SELECT coalesce(sum(c.amount_minor) FILTER (WHERE c.no_effect_event IS NULL),0)
     + greatest(coalesce(sum(c.amount_minor) FILTER (WHERE c.no_effect_event IS NOT NULL),0) - public.trail_fare_returned_outside($1),0)
     + (SELECT coalesce(sum(m.minor),0) FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund')
    FROM public.trail_fare_credit_requests c WHERE c.instruction = $1 AND (c.no_effect_event IS NULL OR c.closed_ref IS NOT NULL) AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m
     WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor) HAVING count(*) > 0) END) + public.trail_fare_returned_outside($1) + coalesce((SELECT sum(d.amount_minor) FROM (
    SELECT DISTINCT ON (k.processor,k.dispute) k.state,k.amount_minor FROM public.trail_fare_disputes k WHERE k.instruction = $1
     ORDER BY k.processor,k.dispute,k.state_rank DESC,(k.state='lost') DESC,k.provider_time DESC) d WHERE d.state='lost'),0)
  FROM public.trail_fare_observations o WHERE o.instruction = $1
  ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1),false);
$$;

-- Credits of the carrier that were first seen after an operator closed the case or recorded money, and that nobody was granted yet.
-- `answered`: since then, and since the case was last closed, an operator recorded how much went back, or that nothing did.
CREATE FUNCTION public.trail_fare_held(instruction_id uuid) RETURNS TABLE (credit text, minor bigint, answered boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT x.key,(x.value->>'amount_minor')::bigint,EXISTS (SELECT FROM public.trail_fare_outside_returns r WHERE r.instruction = g.id AND r.corrected_at IS NULL
   AND r.recorded_at >= greatest((x.value->>'at')::timestamptz,g.case_closed_at))
 FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x
 WHERE g.id = $1 AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = g.id AND c.credit = x.key);
$$;

-- What the carrier credited and did not come back yet: refunds that were granted and answered (refused, failed later, ended
-- because an operator closed the case, or done) and credits that are held, less what went back through the processor and what operators recorded.
-- Never more than what is left of the charge: the carrier can state one credit in place of another, and both are on record here.
CREATE FUNCTION public.trail_fare_credit_gap(instruction_id uuid) RETURNS bigint
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN public.trail_fare_returned($1) THEN 0 ELSE greatest(least((SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c WHERE c.instruction = $1
    AND (c.no_effect_event IS NOT NULL OR EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor)))
   + (SELECT coalesce(sum(h.minor),0) FROM public.trail_fare_held($1) h),(SELECT o.captured FROM public.trail_fare_observations o WHERE o.instruction = $1
    ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1))
   - coalesce((SELECT o.refunded FROM public.trail_fare_observations o WHERE o.instruction = $1
    ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1),0)
   - public.trail_fare_returned_outside($1),0) END::bigint;
$$;

-- What still has to go back to the payer: the above, without the credits that the payer can take now. A refund without
-- an answer is not in it. Closing a case changes nothing about it. 4411 asks this before an account is deleted.
CREATE FUNCTION public.trail_fare_return_owed(instruction_id uuid) RETURNS bigint
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT greatest(x.gap - (SELECT coalesce(sum(h.minor),0) FROM public.trail_fare_held($1) h WHERE h.answered AND h.minor <= x.gap),0)::bigint
 FROM (SELECT public.trail_fare_credit_gap($1) AS gap) x;
$$;

-- A refund that was asked for within the hour, or sent again within ten minutes, and that has no outcome: it may be on its way.
CREATE FUNCTION public.trail_fare_refund_underway(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = $1 AND c.no_effect_event IS NULL
  AND (c.asked_at > statement_timestamp()-interval '1 hour' OR (c.operation IS NULL AND c.tried_at > statement_timestamp()-interval '10 minutes'))
  AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor));
$$;

-- Somebody else's payment for the same fare has ended for good, or all of its money went back, so nobody
-- can complete its booking any more. Found by the booking, which has an index: a fare of a quote has one.
CREATE FUNCTION public.trail_fare_share_ended(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b JOIN public.trail_fare_instructions g ON g.issuer = b.issuer AND g.booking = b.booking
  WHERE b.quote_id = $2 AND b.line_index = $3 AND g.payer <> $1 AND (public.trail_fare_payment_ended(g.id) OR public.trail_fare_returned(g.id)));
$$;

-- Somebody else's payment for the same fare was sent, its permission has ended, and nobody knows yet whether
-- it is taken. Or it was taken, all of it was asked back, and nobody knows yet whether it goes: the processor can
-- still refuse. Or its payer asked to withdraw and that is paused. Not a case of the one above, which says that a hold is of no use: this one may still be.
CREATE FUNCTION public.trail_fare_share_unsettled(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b JOIN public.trail_fare_instructions g ON g.issuer = b.issuer AND g.booking = b.booking
  WHERE b.quote_id = $2 AND b.line_index = $3 AND g.payer <> $1
   AND (public.trail_fare_paused(g.id) OR (g.claimed_at IS NOT NULL
    AND ((g.withdrawn_at IS NOT NULL AND NOT public.trail_fare_settled(g.id) AND NOT public.trail_fare_payment_ended(g.id))
     OR (public.trail_fare_returned(g.id,true) AND NOT public.trail_fare_returned(g.id))))));
$$;

-- By its last answer, the carrier does not stand by the terms this permission is for.
CREATE FUNCTION public.trail_fare_terms_changed(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND (g.carrier_until <> g.valid_until
  OR g.carrier_terms <> jsonb_build_array(g.issuer,g.booking,g.native_receipt,g.material->'settlement')));
$$;

-- A name as it is compared: without a difference between capitals, repeated spaces, or the forms of one character.
CREATE FUNCTION public.trail_fare_plain(name text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT btrim(regexp_replace(lower(normalize($1,NFKC) COLLATE "und-x-icu"),'\s+',' ','g'));
$$;

-- Whether a visit is about to be published under a name that differs from its published one only in what is not
-- compared. Payments would take the two for one occurrence, and the carrier, which reads letter by letter, for two.
CREATE FUNCTION public.trail_fare_occurrence_ambiguous(visit_kind text, visit_object uuid, service jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.discovery_menu_visits v CROSS JOIN LATERAL (SELECT v.terms->'booking_service' AS s) o WHERE v.kind = $1 AND v.object_id = $2
  AND (o.s->>'issuer',o.s->>'occurrence') <> ($3->>'issuer',$3->>'occurrence') AND public.trail_fare_plain(o.s->>'issuer') = public.trail_fare_plain($3->>'issuer')
  AND public.trail_fare_plain(o.s->>'occurrence') = public.trail_fare_plain($3->>'occurrence'));
$$;

-- What one fare pays for, whatever its booking is called. A service is the issuer's own name for the occurrence,
-- and not its time: a moved one keeps its payment. A ride has no such name: it is the provider, the two places,
-- the times it may leave and who rides, and the plan and trail it belongs to.
CREATE FUNCTION public.trail_fare_activity(version_id uuid, line integer, payer_id uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH v AS (SELECT r.trip,r.plan,r.attendees,r.binding,q.legs,jsonb_array_length(q.legs) AS n FROM public.trail_itinerary_versions w
   JOIN public.trail_itinerary_quotes q ON q.id = w.quote JOIN public.trail_itinerary_requests r ON r.id = q.request WHERE w.id = $1),
 ride AS (SELECT l.leg, CASE WHEN l.leg->'from_stop' = v.binding->'origin_stop' THEN v.binding->'origin' ELSE
     (SELECT coalesce(s#>'{booking_service,movement,end_place}',s->'place') FROM jsonb_array_elements(v.binding->'stops') s WHERE s->'stop' = l.leg->'from_stop') END AS a,
    CASE WHEN l.leg->'to_stop' = v.binding->'return_stop' THEN v.binding->'origin' ELSE
     (SELECT s->'place' FROM jsonb_array_elements(v.binding->'stops') s WHERE s->'stop' = l.leg->'to_stop') END AS b, coalesce(l.leg->'passengers',to_jsonb(v.attendees)) AS riders
   FROM v CROSS JOIN LATERAL (SELECT v.legs->$2 AS leg) l WHERE $2 < v.n
  UNION ALL SELECT f.leg,f.terms->'from_place',f.terms->'to_place',f.terms->'passengers' FROM public.trail_private_fares($1) f WHERE f.person = $3 AND (f.leg->>'line')::integer = $2),
 named AS (SELECT jsonb_build_array('service',public.trail_fare_plain(x.s->>'issuer'),public.trail_fare_plain(x.s->>'occurrence')) AS name, NULL::jsonb AS departs, NULL::jsonb AS riders
   FROM v CROSS JOIN LATERAL (SELECT v.binding->'stops'->($2-v.n)->'booking_service' AS s) x WHERE $2 >= v.n AND x.s ? 'occurrence'
  UNION ALL SELECT jsonb_build_array('ride',public.trail_fare_plain(leg->>'provider'),public.trail_fare_plain(leg->>'mode'),a,b),jsonb_build_array(leg->'depart_from',leg->'depart_until'),riders FROM ride)
 SELECT jsonb_build_object('is',encode(sha256(convert_to(name::text,'UTF8')),'hex'),'departs',departs,'riders',riders,'trip',v.trip,'plan',v.plan,'trail',v.binding->'trail','line',$2) FROM named CROSS JOIN v LIMIT 1;
$$;

-- Whether two fares pay for the same thing. A ride at another time is the same one, moved, when it belongs to the same
-- plan of the same trail. With `one_payer` false a ride also has to carry one of the same people: two travelers
-- can each take one.
CREATE FUNCTION public.trail_fare_same_activity(one jsonb, other jsonb, one_payer boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT coalesce($1->>'is' = $2->>'is' AND ($1->'departs' = 'null' OR (
   (((($1#>>'{departs,0}')::bigint <= ($2#>>'{departs,1}')::bigint AND ($2#>>'{departs,0}')::bigint <= ($1#>>'{departs,1}')::bigint)
     OR coalesce(($1->>'plan',$1->>'trail') = ($2->>'plan',$2->>'trail'),false)))
   AND ($3 OR EXISTS (SELECT FROM jsonb_array_elements_text($1->'riders') r WHERE $2->'riders' ? r)))),false);
$$;

-- Another payment for the same activity, from other fares, that stands in the way of a charge: anybody's on this trip,
-- and this payer's own on any trip. 'pending' may still be taken, 'taken' was and did not go back in full. Neither is
-- said of one that is only held: without a claim it cannot be taken, and its claim asks the same question. The other
-- shares of one fare are never in its way. Two rides of one review were agreed to together, so they are not
-- each other's either. Two stops of one review with one occurrence are: another occurrence has a name of its own.
CREATE FUNCTION public.trail_fare_earlier(payer_id uuid, quote uuid, activity jsonb) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN bool_or(NOT x.settled) THEN 'pending' WHEN bool_or(x.settled) THEN 'taken' END
 FROM (SELECT public.trail_fare_settled(g.id) AS settled FROM public.trail_fare_instructions g
  WHERE (g.payer = $1 OR g.trip_id = ($3->>'trip')::uuid) AND g.claimed_at IS NOT NULL
   AND (g.quote_id <> $2 OR ($3->'departs' = 'null' AND g.line_index <> ($3->>'line')::integer))
   AND public.trail_fare_same_activity(g.activity,$3,g.payer = $1)
   AND (g.capture_claimed_at IS NOT NULL OR public.trail_fare_settled(g.id))
   AND NOT public.trail_fare_payment_ended(g.id) AND NOT public.trail_fare_returned(g.id)) x;
$$;

-- The trip, the review or its terms have ended for this payer, the carrier cancelled the booking or confirms
-- other terms, or somebody else's part of the fare has ended, so the payment cannot be taken any more. One
-- that only waits for somebody else's ('share_unsettled') is not over. Sharing limits again ends the terms
-- as well: the review's generation only goes up, and a booking is bound to the one it was made for
-- (binding->>4).
CREATE FUNCTION public.trail_fare_over(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT NOT EXISTS (SELECT FROM public.trail_fare_instructions g
  JOIN public.trips t ON t.id = g.trip_id AND t.status::text IN ('draft','planning','upcoming','active')
  JOIN public.trail_itinerary_requests r ON r.id = g.request_id AND r.active
  JOIN public.trail_itinerary_quotes q ON q.id = g.quote_id AND q.current
  JOIN public.trail_itinerary_versions v ON v.id = g.version_id AND v.current
  JOIN public.trail_fare_bookings b ON b.issuer = g.issuer AND b.booking = g.booking AND b.cancellation_receipt IS NULL
   AND b.binding->>4 = v.generation::text
  WHERE g.id = $1 AND g.valid_until > extract(epoch FROM statement_timestamp())
   AND NOT public.trail_fare_share_ended(g.payer,g.quote_id,g.line_index) AND NOT public.trail_fare_terms_changed(g.id) AND EXISTS (SELECT FROM public.trip_members m
   WHERE m.trip_id = g.trip_id AND m.user_id = g.payer AND m.role::text IN ('owner','member')));
$$;

-- How one payment stands for the others of its fare. 'taken': its money was taken and did not all go back.
-- 'held': by its last report all of it is on hold, it may still be taken, and nothing stands in its way.
CREATE FUNCTION public.trail_fare_share(instruction_id uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.captured > 0)
   THEN CASE WHEN NOT public.trail_fare_returned(g.id) THEN 'taken' END
  WHEN g.withdrawn_at IS NULL AND (SELECT o.state = 'requires_capture' AND o.capturable = (g.material->>'amount_minor')::bigint FROM public.trail_fare_observations o
    WHERE o.instruction = g.id ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1)
   AND NOT public.trail_fare_over(g.id) AND public.trail_fare_earlier(g.payer,g.quote_id,g.activity) IS NULL THEN 'held' END
 FROM public.trail_fare_instructions g WHERE g.id = $1;
$$;

-- Somebody's share of the fare is neither on hold nor paid, so nobody is charged for it. `payer_id` leaves out
-- that payer's own share; null asks about every one. Who has a share is what the carrier billed.
CREATE FUNCTION public.trail_fare_share_waiting(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
  WHERE b.quote_id = $2 AND b.line_index = $3 AND s.value::numeric > 0 AND s.key::uuid IS DISTINCT FROM $1
   AND NOT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.issuer = b.issuer AND g.booking = b.booking AND g.payer = s.key::uuid
    AND public.trail_fare_share(g.id) IS NOT NULL));
$$;

-- This payment was taken, and somebody else's share of the fare cannot follow any more. Not while that one may
-- still be taken. It stops when the other share is paid after all, or when this money went back in full.
CREATE FUNCTION public.trail_fare_others_unpaid(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_bookings b ON b.issuer = g.issuer AND b.booking = g.booking
   CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
   LEFT JOIN public.trail_fare_instructions h ON h.issuer = b.issuer AND h.booking = b.booking AND h.payer = s.key::uuid
  WHERE g.id = $1 AND s.value::numeric > 0 AND s.key::uuid <> g.payer AND public.trail_fare_share(g.id) = 'taken'
   AND CASE WHEN h.id IS NULL THEN public.trail_fare_over(g.id)
    WHEN public.trail_fare_share(h.id) = 'taken' OR (h.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(h.id)) THEN false
    ELSE public.trail_fare_payment_ended(h.id) OR public.trail_fare_returned(h.id) OR public.trail_fare_over(h.id)
     OR coalesce(public.trail_fare_earlier(h.payer,h.quote_id,h.activity) = 'taken',false) END);
$$;

-- Somebody else's share of the same fare is being taken, or was taken and did not go back in full. Letting go of this
-- one would leave that person with a fare nobody can complete, so its withdrawal is paused.
CREATE FUNCTION public.trail_fare_others_charged(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON h.issuer = g.issuer AND h.booking = g.booking AND h.payer <> g.payer
  WHERE g.id = $1 AND ((h.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(h.id)) OR public.trail_fare_share(h.id) = 'taken'));
$$;

-- This payment was taken, and somebody who shares the fare asked to withdraw, which is paused because of it.
CREATE FUNCTION public.trail_fare_others_withdrawing(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON h.issuer = g.issuer AND h.booking = g.booking AND h.payer <> g.payer
  WHERE g.id = $1 AND public.trail_fare_share(g.id) = 'taken' AND public.trail_fare_paused(h.id));
$$;

-- A permission for the same activity, from other fares, waits for this payment: this payer's own, or anybody's on
-- the trip. It still counts after its time passed or its hold ended, because this payment has to be settled all the
-- same. Not when its payer gave it up, nor when its review was replaced before this payment was started. An operator
-- who closed the case hears of it again when there is a permission from after that.
CREATE FUNCTION public.trail_fare_blocks_new(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON (h.payer = g.payer OR h.trip_id = g.trip_id)
   AND (h.quote_id <> g.quote_id OR (g.activity->'departs' = 'null' AND h.line_index <> g.line_index))
   AND public.trail_fare_same_activity(g.activity,h.activity,h.payer = g.payer)
  WHERE g.id = $1 AND (public.trail_fare_share(g.id) = 'taken' OR (g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id)))
   AND (h.withdrawn_at IS NULL OR h.operator_canceled_at IS NOT NULL) AND h.capture_claimed_at IS NULL
   AND NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = h.id AND o.captured > 0)
   AND (g.case_closed_at IS NULL OR h.created_at > g.case_closed_at)
   AND (h.created_at > g.capture_claimed_at OR EXISTS (SELECT FROM public.trail_itinerary_requests r JOIN public.trail_itinerary_quotes q ON q.request = r.id AND q.current
     JOIN public.trail_itinerary_versions v ON v.quote = q.id AND v.current WHERE r.id = h.request_id AND r.active AND v.id = h.version_id)));
$$;

-- What an operator has to settle about a payment that was taken, by itself. 'others_unpaid': as above.
-- 'refunds_refused': the processor refused these for good, or they failed later, and the money did not go back
-- another way (trail_fare_return_owed). Not one that ended because an operator closed the case: that is settled, until the processor says it failed.
-- 'refunds_unanswered': asked for more than an hour ago, and the processor never answered. 'refunds_accepted': it did, and did not say
-- since how it ended. 'refunds_after_close': it took one up although an operator had closed the case. 'credits_held': these wait
-- for the operator's answer (trail_fare_held). 'credits_short': they have it, and a part went back by hand, so the rest has to as well. 'returned_twice': an operator had recorded this money as returned, and then the processor returned it as well. Empty: nothing.
CREATE FUNCTION public.trail_fare_to_settle(instruction_id uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('others_unpaid',CASE WHEN public.trail_fare_others_unpaid($1) THEN true END,
  -- A manual return can precede any credit request. Retain the identities of
  -- corrected entries in the operator snapshot so a prior closure cannot cover
  -- the correction. Do not create a second debt for the same payment.
  'return_corrections',CASE WHEN public.trail_fare_share($1)='taken' THEN (
    SELECT jsonb_agg(r.id ORDER BY r.id) FROM public.trail_fare_outside_returns r
    WHERE r.instruction=$1 AND r.corrected_at IS NOT NULL AND r.amount_minor>0 AND cardinality(r.credits)=0
      -- A single held carrier credit already tracks this debt. A later processor
      -- report for the whole credit settles it. Keep ambiguous returns in review.
      AND NOT (
        (SELECT count(*)=1 AND min(h.minor)=r.amount_minor FROM public.trail_fare_held($1) h)
        AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=$1)
        AND EXISTS (SELECT FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x
          WHERE g.id=$1 AND (x.value->>'at')::timestamptz<=r.recorded_at)
        AND NOT EXISTS (SELECT FROM public.trail_fare_observations prev
          WHERE prev.instruction=$1 AND prev.provider_time<=r.corrected_at AND prev.refunded>0)
        AND NOT EXISTS (SELECT FROM public.trail_fare_outside_returns other WHERE other.instruction=$1 AND other.id<>r.id)
        AND coalesce((SELECT o.provider_time>r.corrected_at AND o.refunded=r.amount_minor
          FROM public.trail_fare_observations o WHERE o.instruction=$1
          ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1),false)
      )
  ) END,
  -- A processor-only return can also be reversed without a local request.
  -- Only a newer report with a lower total counts. Preserve the report identity
  -- so a second reversal needs its own review.
  'return_reversal',CASE WHEN public.trail_fare_share($1)='taken' AND NOT EXISTS (
    SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=$1
  ) THEN (
    SELECT (SELECT jsonb_build_array(extract(epoch FROM max(prior.provider_time)), latest.refunded)
      FROM public.trail_fare_observations prior
      WHERE prior.instruction=$1 AND prior.provider_time<latest.provider_time AND prior.refunded>latest.refunded
      HAVING count(*)>0) FROM (
      SELECT o.provider_time,o.refunded FROM public.trail_fare_observations o WHERE o.instruction=$1
      ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1
    ) latest
  ) END,
  'refunds_refused',(SELECT jsonb_agg(c.credit ORDER BY c.credit) FROM public.trail_fare_credit_requests c
    WHERE c.instruction = $1 AND c.no_effect_event NOT LIKE 'closed:%' AND public.trail_fare_return_owed($1) > 0),
  'refunds_unanswered',(SELECT jsonb_agg(c.credit ORDER BY c.credit) FROM public.trail_fare_credit_requests c
    WHERE c.instruction = $1 AND c.no_effect_event IS NULL AND c.operation IS NULL AND c.asked_at <= statement_timestamp()-interval '1 hour'),
  'refunds_accepted',(SELECT jsonb_agg(c.credit ORDER BY c.credit) FROM public.trail_fare_credit_requests c
    WHERE c.instruction = $1 AND c.no_effect_event IS NULL AND c.operation IS NOT NULL AND c.asked_at <= statement_timestamp()-interval '1 hour'
     AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor)),
  'refunds_after_close',(SELECT jsonb_agg(c.credit ORDER BY c.credit) FROM public.trail_fare_credit_requests c
    WHERE c.instruction = $1 AND c.no_effect_event LIKE 'closed:%' AND c.operation IS NOT NULL),
  'credits_held',(SELECT jsonb_agg(h.credit ORDER BY h.credit) FROM public.trail_fare_held($1) h
    WHERE NOT h.answered AND public.trail_fare_return_owed($1) > 0),
  'credits_short',(SELECT jsonb_agg(h.credit ORDER BY h.credit) FROM public.trail_fare_held($1) h
    WHERE h.answered AND h.minor > public.trail_fare_credit_gap($1) AND public.trail_fare_return_owed($1) > 0
     AND NOT EXISTS (SELECT FROM public.trail_fare_held($1) x WHERE NOT x.answered)),
  'returned_twice',(SELECT jsonb_agg(x.credit ORDER BY x.credit) FROM (SELECT c.credit,c.no_effect_event IS NULL AND EXISTS (SELECT FROM public.trail_fare_outside_returns r
      WHERE r.instruction = $1 AND r.corrected_at IS NULL AND r.amount_minor > 0 AND c.credit = ANY(r.credits)) AS twice,sum(c.amount_minor) OVER () AS granted,
      (SELECT sum(m.minor) FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund') + public.trail_fare_returned_outside($1) AS gone
     FROM public.trail_fare_credit_requests c WHERE c.instruction = $1) x WHERE x.twice AND x.gone > x.granted)));
$$;

-- This payment was taken and cannot stay as it is, and no operator has closed the case for that. What is paused cannot be closed.
CREATE FUNCTION public.trail_fare_open_case(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND public.trail_fare_settled(g.id)
  AND (public.trail_fare_others_withdrawing(g.id) OR NOT coalesce(g.case_closed_for,'{}') @> public.trail_fare_to_settle(g.id) OR public.trail_fare_blocks_new(g.id)));
$$;

-- What an operator saw when they looked at the case. Closing it is refused when this is not the same any more.
CREATE FUNCTION public.trail_fare_case_seen(instruction_id uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(public.trail_fare_to_settle($1),public.trail_fare_blocks_new($1))::text,'UTF8')),'hex');
$$;

-- What the payer has to hear about this payment although they did nothing themselves.
--   others_unpaid  they paid, and somebody else's share cannot follow
--   hold_ended     the processor ended the payment by itself: the hold ran out. Nothing was taken
--   share_ended    their share is on hold, and somebody else's has ended, so it is not charged
--   time_over      their share is on hold, and the time to pay the shared fare passed first
--   released       an operator ended the payment, or a paused withdrawal went through in the end. Nothing was taken
--   ready          their share could not be charged yet when it was put on hold, and now it can
CREATE FUNCTION public.trail_fare_news(instruction_id uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN public.trail_fare_others_unpaid(g.id) THEN 'others_unpaid'
  WHEN g.withdrawn_at IS NOT NULL OR g.void_requested_at IS NOT NULL THEN CASE WHEN (g.operator_canceled_at IS NOT NULL OR g.withdrawal_requested_at IS NOT NULL)
   AND public.trail_fare_settled(g.id) AND public.trail_fare_payment_ended(g.id) THEN 'released' END
  WHEN public.trail_fare_paused(g.id) THEN NULL
  WHEN public.trail_fare_settled(g.id) THEN CASE WHEN public.trail_fare_payment_ended(g.id) AND EXISTS (SELECT FROM public.trail_fare_observations o
   WHERE o.instruction = g.id AND o.state = 'requires_capture') THEN 'hold_ended' END
  WHEN g.capture_claimed_at IS NOT NULL OR NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.state = 'requires_capture') THEN NULL
  WHEN public.trail_fare_share_ended(g.payer,g.quote_id,g.line_index) THEN 'share_ended'
  WHEN g.valid_until <= extract(epoch FROM statement_timestamp()) AND (SELECT count(*) FROM public.trail_fare_bookings b CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
    WHERE b.issuer = g.issuer AND b.booking = g.booking AND s.value::numeric > 0) > 1 THEN 'time_over'
  WHEN g.waited_at IS NOT NULL AND NOT public.trail_fare_share_waiting(NULL,g.quote_id,g.line_index)
   AND NOT public.trail_fare_share_unsettled(g.payer,g.quote_id,g.line_index) THEN 'ready' END
 FROM public.trail_fare_instructions g WHERE g.id = $1 AND g.claimed_at IS NOT NULL;
$$;

-- The fares this payer has to pay in one version of a review whose payment has ended. `all`: there is no
-- other fare left to approve. `shared`: their own payment has not ended, but the fare is of no use to them,
-- because somebody else's has. Not while their own is taken or can still be. `none_left`: every fare is one
-- of the two. `waiting`: their own share is on hold, and somebody else's is not. `earlier_pending` and
-- `earlier_taken`: as trail_fare_earlier says, also before anything was paid or permitted for this fare.
CREATE FUNCTION public.trail_fare_ended(payer_id uuid, version_id uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH v AS (SELECT w.id, w.quote, w.allocations, q.legs, r.binding->'stops' AS stops, jsonb_array_length(q.legs) AS n, jsonb_array_length(r.binding->'stops') AS m
   FROM public.trail_itinerary_versions w JOIN public.trail_itinerary_quotes q ON q.id = w.quote
   JOIN public.trail_itinerary_requests r ON r.id = q.request WHERE w.id = $2),
 mine AS (SELECT l.ord::int-1 AS line FROM v, jsonb_array_elements(v.legs) WITH ORDINALITY l(leg,ord)
   WHERE (v.allocations->(v.m+l.ord::int-1)->>$1::text)::numeric > 0
  UNION SELECT v.n+s.ord::int-1 FROM v, jsonb_array_elements(v.stops) WITH ORDINALITY s(stop,ord)
   WHERE s.stop ? 'booking_service' AND (v.allocations->(s.ord::int-1)->>$1::text)::numeric > 0
  UNION SELECT (f.leg->>'line')::int FROM v, public.trail_private_fares(v.id) f WHERE f.person = $1),
 told AS (SELECT mine.line, EXISTS (SELECT FROM public.trail_fare_instructions g, v
   WHERE g.payer = $1 AND g.quote_id = v.quote AND g.line_index = mine.line AND public.trail_fare_payment_ended(g.id)) AS ended,
   public.trail_fare_share_ended($1,(SELECT quote FROM v),mine.line) AND NOT EXISTS (SELECT FROM public.trail_fare_instructions g, v
    WHERE g.payer = $1 AND g.quote_id = v.quote AND g.line_index = mine.line AND g.capture_claimed_at IS NOT NULL) AS shared,
   EXISTS (SELECT FROM public.trail_fare_instructions g, v WHERE g.payer = $1 AND g.quote_id = v.quote AND g.line_index = mine.line
    AND g.capture_claimed_at IS NULL AND public.trail_fare_share(g.id) = 'held') AND public.trail_fare_share_waiting($1,(SELECT quote FROM v),mine.line) AS waiting,
   public.trail_fare_earlier($1,(SELECT quote FROM v),public.trail_fare_activity($2,mine.line,$1)) AS earlier FROM mine)
 SELECT jsonb_build_object('lines',coalesce(jsonb_agg(line ORDER BY line) FILTER (WHERE ended),'[]'),'all',coalesce(bool_and(ended),false),
  'shared',coalesce(jsonb_agg(line ORDER BY line) FILTER (WHERE shared AND NOT ended),'[]'),'none_left',coalesce(bool_and(ended OR shared),false),
  'waiting',coalesce(jsonb_agg(line ORDER BY line) FILTER (WHERE waiting AND NOT ended AND NOT shared),'[]'),
  'earlier_pending',coalesce(jsonb_agg(line ORDER BY line) FILTER (WHERE earlier = 'pending' AND NOT ended AND NOT shared),'[]'),
  'earlier_taken',coalesce(jsonb_agg(line ORDER BY line) FILTER (WHERE earlier = 'taken' AND NOT ended AND NOT shared),'[]')) FROM told;
$$;

-- Whether this payer has a paused withdrawal in this review.
CREATE FUNCTION public.trail_fare_withdrawal_paused(payer_id uuid, target uuid, request uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND public.trail_fare_paused(g.id));
$$;

-- The payer asks to withdraw, under the trip lock that every claim takes as well. Records it on each share that
-- cannot be let go now, and says whether there is one. The first request is the one on record.
CREATE FUNCTION public.trail_fare_pause_withdrawal(payer_id uuid, target uuid, request uuid, instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH paused AS (UPDATE public.trail_fare_instructions g SET withdrawal_requested_at=coalesce(g.withdrawal_requested_at,statement_timestamp())
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND ($4 IS NULL OR g.id = $4) AND g.withdrawn_at IS NULL
   AND NOT public.trail_fare_settled(g.id) AND public.trail_fare_others_charged(g.id) RETURNING 1)
 SELECT EXISTS (SELECT FROM paused);
$$;

-- For a payment withdrawal that is being confirmed, in its transaction and under its trip lock.
CREATE FUNCTION public.trail_fare_end_permission(payer_id uuid, target uuid, request uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET withdrawn_at=statement_timestamp()
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND g.claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
   AND g.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(g.id) AND NOT public.trail_fare_others_charged(g.id);
$$;

-- The same for withdrawals that the text before this file confirmed. Only where the payer's last word on
-- paying for that review was a withdrawal. One whose capture was started was not confirmed. And for paused
-- withdrawals, once nobody else's share is being taken or was taken any more. While a withdrawal is
-- paused no share of its fare can be claimed, so nothing can start in between.
CREATE FUNCTION public.trail_fare_end_withdrawn() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET withdrawn_at=statement_timestamp()
 FROM (SELECT h.id FROM public.trail_fare_instructions h
  WHERE h.withdrawn_at IS NULL AND h.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(h.id) AND NOT public.trail_fare_others_charged(h.id)
   AND (h.withdrawal_requested_at IS NOT NULL OR h.claimed_at IS NOT NULL AND (SELECT d.action FROM public.trail_itinerary_decisions d JOIN public.trail_itinerary_versions v ON v.id=d.version
     JOIN public.trail_itinerary_quotes q ON q.id=v.quote
     WHERE q.request=h.request_id AND d.person=h.payer AND d.action IN ('approve','approve_payment','withdraw','withdraw_payment','decline_payment')
     ORDER BY d.decided_at DESC,d.revision DESC LIMIT 1) IN ('withdraw','withdraw_payment','decline_payment'))
  FOR UPDATE OF h SKIP LOCKED) due
 WHERE g.id=due.id;
$$;

-- What the carrier confirms now, noted on every payment of the fare. `other_terms`: it confirms this fare, and not
-- for what the review says.
CREATE FUNCTION public.trail_fare_carrier_said(payer_id uuid, p jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET carrier_terms=said.terms,carrier_said_at=statement_timestamp(),carrier_until=CASE WHEN g.payer=$1 THEN coalesce(said.ends,g.carrier_until) ELSE g.carrier_until END
  FROM public.trail_fare_bookings b, (SELECT CASE WHEN $2?'other_terms' THEN '[]' ELSE jsonb_build_array($2->'issuer',$2->'booking',$2->'receipt',$2->'settlement') END AS terms,
   CASE WHEN NOT $2?'other_terms' THEN ($2->>'until')::bigint END AS ends) said
  WHERE b.quote_id=($2->>'quote')::uuid AND b.line_index=($2->>'line')::integer AND g.issuer=b.issuer AND g.booking=b.booking
   AND (g.carrier_terms IS DISTINCT FROM said.terms OR (g.payer=$1 AND said.ends IS DISTINCT FROM g.carrier_until)
    OR g.carrier_said_at IS NULL OR g.carrier_said_at<statement_timestamp()-interval '1 minute');
$$;

CREATE OR REPLACE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb; again uuid; ended timestamptz; mine public.trail_fare_instructions; earlier text;
BEGIN
 IF op IN ('withdraw','request_cancel','keep') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  -- Also after a release was asked for: that withdrew the permission, and the capture can still land.
  IF op='withdraw' AND p->>'instruction' IS NOT NULL AND
    public.trail_fare_capture_pending(actor,target,request_id,(p->>'instruction')::uuid) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
  -- What was taken cannot be withdrawn, only refunded.
  IF op='withdraw' AND EXISTS(SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_observations o ON o.instruction=g.id AND o.captured>0
    WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target AND g.request_id=trail_fare_instruction_internal.request_id) THEN
   RETURN '{"error":"already_charged"}';
  END IF;
  -- Somebody else's share is being taken or was taken: recorded, and an operator settles it.
  IF op<>'keep' AND p->>'instruction' IS NOT NULL AND public.trail_fare_pause_withdrawal(actor,target,request_id,(p->>'instruction')::uuid) THEN
   RETURN '{"error":"withdrawal_paused"}';
  END IF;
 END IF;
 -- The payer takes a paused withdrawal back. It charges nothing. Not when the fare could not be paid any more anyway.
 IF op='keep' THEN
  UPDATE public.trail_fare_instructions g SET withdrawal_requested_at=NULL,withdrawal_taken_back_at=statement_timestamp()
   WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target AND g.request_id=trail_fare_instruction_internal.request_id
    AND public.trail_fare_paused(g.id) AND NOT public.trail_fare_over(g.id) RETURNING g.id INTO again;
  RETURN CASE WHEN again IS NULL THEN '{"error":"conflict"}' ELSE jsonb_build_object('id',again,'kept',true) END;
 END IF;
 IF op='request_cancel' THEN
  UPDATE public.trail_fare_instructions g SET cancel_requested_at=coalesce(g.cancel_requested_at,statement_timestamp())
   WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor AND g.trip_id=target
   AND g.request_id=trail_fare_instruction_internal.request_id AND g.claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
 END IF;
 -- Under the trip lock, which every withdrawal of a share takes as well.
 IF op IN ('authorize','claim') AND public.trail_fare_share_ended(actor,(p->>'quote')::uuid,(p->>'line')::integer) THEN
  RETURN '{"error":"share_ended"}';
 END IF;
 IF op IN ('authorize','claim') AND public.trail_fare_share_unsettled(actor,(p->>'quote')::uuid,(p->>'line')::integer) THEN
  RETURN '{"error":"share_unsettled"}';
 END IF;
 IF op IN ('authorize','claim') AND EXISTS(SELECT FROM public.trail_fare_instructions g WHERE g.payer=actor AND g.quote_id=(p->>'quote')::uuid
   AND g.line_index=(p->>'line')::integer AND public.trail_fare_paused(g.id)) THEN
  RETURN '{"error":"withdrawal_paused"}';
 END IF;
 -- A charge. First no other payment for the activity may stand in its way, then everybody's share has to be ready. The trip
 -- lock is held here, which decides between two payers of one trip. Claims on two trips hold two, so every payer of the fare is locked for this activity as well, always in one order.
 IF op='claim' AND (p->>'purpose'='capture' OR (p->>'purpose' IS DISTINCT FROM 'hold' AND EXISTS(SELECT FROM public.trail_fare_observations o
   WHERE o.instruction=(p->>'instruction')::uuid AND o.state='requires_capture'))) THEN
  SELECT * INTO mine FROM public.trail_fare_instructions g WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor;
  PERFORM pg_advisory_xact_lock(k.key) FROM (SELECT DISTINCT hashtextextended(g.payer::text||(g.activity->>'is'),4395) AS key FROM public.trail_fare_instructions g
   WHERE g.issuer=mine.issuer AND g.booking=mine.booking AND g.activity IS NOT NULL ORDER BY 1) k;
  earlier:=public.trail_fare_earlier(actor,mine.quote_id,mine.activity);
  IF earlier IS NOT NULL THEN RETURN jsonb_build_object('error','earlier_payment','earlier',earlier); END IF;
  IF public.trail_fare_share_waiting(NULL,mine.quote_id,mine.line_index) THEN RETURN '{"error":"share_waiting"}'; END IF;
 END IF;
 -- Also when the answer below is a conflict because of it. With other terms there is no more to check.
 IF op='observe' THEN
  IF public.trail_fare_context(actor,target,request_id)->>'quote' IS DISTINCT FROM p->>'quote' THEN RETURN '{"error":"conflict"}'; END IF;
  PERFORM public.trail_fare_carrier_said(actor,p);
  IF p?'other_terms' THEN RETURN '{"error":"conflict"}'; END IF;
 END IF;
 -- A permission that was never sent can be given again after its withdrawal: no payment exists for it.
 IF op='authorize' THEN
  SELECT g.id,g.withdrawn_at INTO again,ended FROM public.trail_fare_instructions g WHERE g.issuer=p->>'issuer' AND g.booking=p->>'booking'
   AND g.payer=actor AND g.claimed_at IS NULL AND g.withdrawn_at IS NOT NULL AND g.void_requested_at IS NULL FOR UPDATE;
  UPDATE public.trail_fare_instructions g SET withdrawn_at=NULL WHERE g.id=again;
 END IF;
 -- A request to cancel ends the permission as a withdrawal does. Its answer is the payment's own row.
 result:=public.trail_fare_instruction_unfenced(actor,target,request_id,CASE WHEN op='request_cancel' THEN 'withdraw' ELSE op END,p);
 IF result?'error' THEN UPDATE public.trail_fare_instructions g SET withdrawn_at=ended WHERE g.id=again; END IF;
 IF op='authorize' AND NOT result?'error' THEN
  UPDATE public.trail_fare_instructions g SET activity=public.trail_fare_activity(g.version_id,g.line_index,g.payer) WHERE g.id=(result->>'id')::uuid AND g.activity IS NULL;
 END IF;
 IF op='claim' AND NOT result?'error' THEN
  PERFORM public.trail_fare_carrier_said(actor,p);
  -- Whoever has to wait hears when it is over (trail_fare_news).
  UPDATE public.trail_fare_instructions g SET waited_at=statement_timestamp() WHERE g.id=(result->>'id')::uuid AND p->>'purpose' IS DISTINCT FROM 'capture'
   AND g.waited_at IS NULL AND g.capture_claimed_at IS NULL AND (public.trail_fare_share_waiting(actor,g.quote_id,g.line_index)
    OR public.trail_fare_earlier(g.payer,g.quote_id,g.activity) IS NOT NULL);
 END IF;
 IF op='claim' AND NOT result?'error' AND p->>'purpose' IS DISTINCT FROM 'hold' THEN
  UPDATE public.trail_fare_instructions g SET capture_claimed_at=statement_timestamp()
   WHERE g.id=(result->>'id')::uuid AND g.capture_claimed_at IS NULL
   AND (p->>'purpose'='capture' OR EXISTS(SELECT FROM public.trail_fare_observations o
     WHERE o.instruction=g.id AND o.state='requires_capture'));
 ELSIF op IN ('history','page','withdraw','request_void','request_cancel') AND result?'instructions' THEN
  SELECT jsonb_set(result,'{instructions}',coalesce(jsonb_agg(x.row||jsonb_build_object('capture_pending',
    public.trail_fare_capture_pending(actor,target,(x.row->>'request')::uuid,(x.row->>'id')::uuid),
    'cancel_requested',(SELECT g.cancel_requested_at IS NOT NULL FROM public.trail_fare_instructions g
      WHERE g.id=(x.row->>'id')::uuid),
    'share_ended',public.trail_fare_share_ended(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'share_unsettled',public.trail_fare_share_unsettled(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'share_waiting',public.trail_fare_share_waiting(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'others_unpaid',public.trail_fare_others_unpaid((x.row->>'id')::uuid),
    'withdrawal_paused',public.trail_fare_paused((x.row->>'id')::uuid),
    'earlier_payment',(SELECT public.trail_fare_earlier(g.payer,g.quote_id,g.activity) FROM public.trail_fare_instructions g WHERE g.id=(x.row->>'id')::uuid),
    'terms_changed',public.trail_fare_terms_changed((x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
   INTO result FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
 ELSIF op='observe' AND NOT result?'error' THEN
  result:=result||jsonb_build_object('share_ended',public.trail_fare_share_ended(actor,(p->>'quote')::uuid,(p->>'line')::integer),
   'share_unsettled',public.trail_fare_share_unsettled(actor,(p->>'quote')::uuid,(p->>'line')::integer),
   'earlier_payment',public.trail_fare_earlier(actor,(p->>'quote')::uuid,public.trail_fare_activity((p->>'version')::uuid,(p->>'line')::integer,actor)));
 END IF;
 RETURN result;
END; $$;

-- Both review answers that confirm a payment withdrawal, and the whole review's whether or not it can confirm one.
-- An approval is refused when every fare it is for has an ended payment, the payer's own ('payment_ended') or
-- somebody else's ('share_ended'). The review names them, each kind by itself, and says beforehand what a
-- withdrawal would end. `payment_pending` is about every quote of the review.
DO $patch$
DECLARE owner_id oid; body text; change record;
BEGIN
 SELECT oid INTO STRICT owner_id FROM pg_proc WHERE proname = 'trail_review_action_4097' AND pronamespace = 'public'::regnamespace;
 body:=pg_get_functiondef(owner_id);
 FOR change IN SELECT * FROM (VALUES
  ($old$  IF public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false$old$,
   $new$  PERFORM public.trail_fare_end_permission(actor,target,r.id);
  PERFORM public.trail_fare_pause_withdrawal(actor,target,r.id,NULL);
  IF public.trail_fare_withdrawal_paused(actor,target,r.id) AND NOT public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false,'constraints_withdrawn',true,'payment','withdrawal_paused','revision',mine.revision+1);
  END IF;
  IF public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false$new$),
  ($old$   revision=revision+1 WHERE version=v.id AND person=actor;
 ELSE RETURN conflict; END IF;$old$,
   $new$   revision=revision+1 WHERE version=v.id AND person=actor;
  IF op IN ('withdraw_payment','decline_payment') THEN PERFORM public.trail_fare_end_permission(actor,target,r.id); END IF;
 ELSE RETURN conflict; END IF;$new$),
  ($old$  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM$old$,
   $new$  IF op IN ('withdraw_payment','decline_payment') AND public.trail_fare_pause_withdrawal(actor,target,r.id,NULL) THEN
   RETURN '{"error":"withdrawal_paused"}';
  END IF;
  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'all')::boolean THEN
   RETURN '{"error":"payment_ended"}';
  END IF;
  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'none_left')::boolean THEN
   RETURN '{"error":"share_ended"}';
  END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM$new$),
  ($old$   'can_allocate',actor=r.viewer AND$old$,
   $new$   'payment_sent',is_payer AND public.trail_fare_sent(actor,target,r.id),
   'payment_pending',public.trail_fare_capture_pending(actor,target,r.id,NULL),
   'withdrawal_paused',public.trail_fare_withdrawal_paused(actor,target,r.id),
   'payment_ended',is_payer AND (public.trail_fare_ended(actor,v.id)->>'all')::boolean,
   'ended_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'lines' END,
   'share_ended',is_payer AND public.trail_fare_ended(actor,v.id) @> '{"none_left":true,"all":false}',
   'share_ended_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'shared' END,
   'share_waiting_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'waiting' END,
   'earlier_pending_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'earlier_pending' END,
   'earlier_taken_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'earlier_taken' END,
   'can_allocate',actor=r.viewer AND$new$)
 ) AS v(source, replacement) LOOP
  IF length(body)-length(replace(body,change.source,''))<>length(change.source) THEN
   RAISE EXCEPTION '4395: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.source,change.replacement);
 END LOOP;
 EXECUTE body;
END $patch$;

-- Payments whose permission ended and that the processor has not said it captured or cancelled. One
-- without a reference is among them: its creation is repeated under the same key, and then cancelled.
-- Taking a row only spaces out the tries. `only_instruction` asks about one of them, at any time.
CREATE FUNCTION public.trail_fare_due_releases(most integer, only_instruction uuid) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT public.trail_fare_end_withdrawn();
 UPDATE public.trail_fare_instructions g SET release_tried_at=statement_timestamp(),release_tries=g.release_tries+1
 FROM (SELECT h.id FROM public.trail_fare_instructions h
  WHERE h.claimed_at IS NOT NULL AND h.withdrawn_at IS NOT NULL AND ($2 IS NULL OR h.id=$2) AND NOT public.trail_fare_settled(h.id)
   AND ($2 IS NOT NULL OR h.release_tried_at IS NULL OR
    h.release_tried_at<=statement_timestamp()-least(interval '30 seconds'*power(2,least(h.release_tries,12)),interval '1 hour'))
  ORDER BY h.release_tried_at NULLS FIRST,h.withdrawn_at,h.id
  LIMIT least(greatest($1,0),100) FOR UPDATE OF h SKIP LOCKED) due
 WHERE g.id=due.id
 RETURNING jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id);
$$;

-- How many are still on that list, whoever took them last, and since when the oldest waits.
CREATE FUNCTION public.trail_fare_unreleased() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('waiting',count(*),'since',min(g.withdrawn_at)) FROM public.trail_fare_instructions g
  WHERE g.claimed_at IS NOT NULL AND g.withdrawn_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
$$;

-- Payments that were sent, still have their permission and have no outcome: they are read again at the
-- processor every half hour, so that a hold that ran out while it waited is on record without a webhook.
CREATE FUNCTION public.trail_fare_due_reads(most integer) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET hold_read_at=statement_timestamp()
 FROM (SELECT h.id FROM public.trail_fare_instructions h WHERE h.claimed_at IS NOT NULL AND h.withdrawn_at IS NULL AND NOT public.trail_fare_settled(h.id)
   AND (h.hold_read_at IS NULL OR h.hold_read_at<=statement_timestamp()-interval '30 minutes')
  ORDER BY h.hold_read_at NULLS FIRST,h.id LIMIT least(greatest($1,0),100) FOR UPDATE OF h SKIP LOCKED) due
 WHERE g.id=due.id RETURNING jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id);
$$;

-- Refunds that were asked for and that the processor never answered: the worker may have stopped before the processor
-- heard of it. Sent again under the same key, it is the same refund. Taking a row only spaces out the tries.
CREATE FUNCTION public.trail_fare_due_credits(most integer) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_credit_requests c SET tried_at=statement_timestamp(),tries=c.tries+1
 FROM (SELECT d.instruction,d.credit FROM public.trail_fare_credit_requests d WHERE d.operation IS NULL AND d.no_effect_event IS NULL
   AND coalesce(d.tried_at,d.asked_at)<=statement_timestamp()-least(interval '30 seconds'*power(2,least(d.tries,12)),interval '1 hour')
  ORDER BY coalesce(d.tried_at,d.asked_at),d.instruction,d.credit LIMIT least(greatest($1,0),100) FOR UPDATE OF d SKIP LOCKED) due, public.trail_fare_instructions g
 WHERE c.instruction=due.instruction AND c.credit=due.credit AND g.id=c.instruction
 RETURNING jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id,'credit',c.credit,'amount_minor',c.amount_minor);
$$;

-- The processor refused a refund for good when it was asked, so no event will ever say so. Only while it has no
-- answer yet, also when an operator closed the case in the meantime: that is a case again. True when it is on record as refused, by this or before.
CREATE FUNCTION public.trail_fare_credit_refused(instruction_id uuid, command text, reason text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_credit_requests c SET no_effect_event='answer:'||$3 WHERE c.instruction=$1 AND c.command_key=$2
  AND c.operation IS NULL AND (c.no_effect_event IS NULL OR c.no_effect_event LIKE 'closed:%') AND $3 ~ '^[a-z_]{1,64}$';
 SELECT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=$1 AND c.command_key=$2 AND c.no_effect_event IS NOT NULL);
$$;

-- Who has to hear trail_fare_news and did not yet. Until a month after the time to pay was over.
CREATE FUNCTION public.trail_fare_untold_news() RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('instruction',g.id,'trip',g.trip_id,'payer',g.payer,'news',n.news)
 FROM public.trail_fare_instructions g CROSS JOIN LATERAL (SELECT public.trail_fare_news(g.id) AS news) n
 WHERE g.claimed_at IS NOT NULL AND g.valid_until>extract(epoch FROM statement_timestamp())-2592000 AND n.news IS NOT NULL AND n.news IS DISTINCT FROM g.news_told
  AND EXISTS (SELECT FROM public.profiles p WHERE p.id=g.payer) ORDER BY g.id LIMIT 100;
$$;
CREATE FUNCTION public.trail_fare_news_told(instruction_id uuid, news text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET news_told=$2 WHERE g.id=$1;
$$;

-- For operators: payments with no outcome whose capture was started, whose permission ended, or that
-- cannot be taken any more (`over`, as trail_fare_over says). Also payments that were taken (`taken`) and wait for
-- somebody to settle them: the others' shares cannot follow (`others_unpaid`), somebody who shares the fare asked to
-- withdraw (`others_withdrawing`, and `withdrawal_paused` on that share), a new fare for the same activity waits
-- for the money to go back (`blocks_new_fare`), or a refund was refused or has no answer after an hour
-- (`refund_refused`, `refund_unanswered`), the processor accepted one and did not say how it ended (`refund_accepted`), or took one up
-- after the case was closed (`refund_after_close`), a credit waits for what the operator knows about the money (`credit_held`) or a part of it went back by hand (`credit_short`),
-- or the money went back twice (`returned_twice`). Those end with a refund, not
-- with a cancellation, or an operator closes them (`case_open`, and `seen` says as what). Not while `refund_waiting`. While money still has to
-- go back (`return_owed`) a payment stays on the list although its case was closed. None of them leaves the list because time passed.
-- `share_waiting` and `earlier_payment` are what the payer reads about the same payment.
-- `linked` false means that the processor's reference has not come back yet. `over` goes by the carrier's last
-- answer about the terms, and nobody asks it again for this list: `carrier_answered_at` says how old that one is.
CREATE FUNCTION public.trail_fare_open_payments(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('instruction',g.id,'trip',g.trip_id,'request',g.request_id,'payer',g.payer,'provider',g.issuer,
  'amount',g.material->'amount_minor','currency',g.material->'currency','linked',l.instruction IS NOT NULL,'over',public.trail_fare_over(g.id),
  'capture_started_at',g.capture_claimed_at,'permission_ended_at',g.withdrawn_at,'cancel_requested_at',g.cancel_requested_at,
  'operator_canceled_at',g.operator_canceled_at,'operator_case',g.operator_case,'release_tries',g.release_tries,'release_tried_at',g.release_tried_at,
  'last_verified',(SELECT jsonb_build_object('at',o.provider_time,'state',o.state) FROM public.trail_fare_observations o
   WHERE o.instruction=g.id ORDER BY o.provider_time DESC,o.state_rank DESC LIMIT 1),
  'carrier_answered_at',coalesce(g.carrier_said_at,g.created_at),'taken',public.trail_fare_settled(g.id),'others_unpaid',due.now ? 'others_unpaid','blocks_new_fare',public.trail_fare_blocks_new(g.id),
  'withdrawal_paused',public.trail_fare_paused(g.id),'withdrawal_requested_at',g.withdrawal_requested_at,'others_withdrawing',public.trail_fare_others_withdrawing(g.id),
  'case_closed_at',g.case_closed_at,'case_closed_ref',g.case_closed_ref,'refund_refused',due.now ? 'refunds_refused','refund_unanswered',due.now ? 'refunds_unanswered',
  -- Use the same final-state ordering as the fare budget. A won or lost dispute supersedes older open reports.
  'return_review',due.now ? 'return_corrections' OR due.now ? 'return_reversal',
  'dispute_open',EXISTS (SELECT FROM (
    SELECT DISTINCT ON (d.processor,d.dispute) d.state FROM public.trail_fare_disputes d WHERE d.instruction=g.id
    ORDER BY d.processor,d.dispute,d.state_rank DESC,(d.state='lost') DESC,d.provider_time DESC
  ) latest WHERE latest.state IN ('needs_response','under_review')),
  'refund_accepted',due.now ? 'refunds_accepted','refund_after_close',due.now ? 'refunds_after_close','credit_held',due.now ? 'credits_held','credit_short',due.now ? 'credits_short','refund_waiting',public.trail_fare_refund_underway(g.id),
  'case_open',public.trail_fare_open_case(g.id),'seen',public.trail_fare_case_seen(g.id),'returned_twice',due.now ? 'returned_twice','return_owed',public.trail_fare_return_owed(g.id),'returned_outside',public.trail_fare_returned_outside(g.id),
  'share_waiting',public.trail_fare_share_waiting(g.payer,g.quote_id,g.line_index),'earlier_payment',public.trail_fare_earlier(g.payer,g.quote_id,g.activity))
 FROM public.trail_fare_instructions g LEFT JOIN public.trail_fare_intent_links l ON l.instruction=g.id
  CROSS JOIN LATERAL (SELECT public.trail_fare_to_settle(g.id) AS now) due
 WHERE ($1 IS NULL OR g.id>$1) AND (public.trail_fare_paused(g.id) OR (g.claimed_at IS NOT NULL AND CASE WHEN public.trail_fare_settled(g.id)
   THEN public.trail_fare_open_case(g.id) OR public.trail_fare_return_owed(g.id) > 0
   ELSE g.capture_claimed_at IS NOT NULL OR g.withdrawn_at IS NOT NULL OR public.trail_fare_over(g.id) END))
 ORDER BY g.id LIMIT 50;
$$;

-- An operator asks to cancel one of those. The payment keeps who asked first and under which case; the
-- admin access log has every request. It says nothing about the outcome, and it refuses a payment whose
-- permission still stands and can still be used. For a paused withdrawal it is the decision to let it go through.
CREATE FUNCTION public.trail_fare_operator_cancel(operator uuid, instruction_id uuid, case_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; g public.trail_fare_instructions; scope jsonb;
BEGIN
 IF operator IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 SELECT * INTO g FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 scope:=jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id);
 IF public.trail_fare_settled(g.id) THEN RETURN scope; END IF;
 IF NOT public.trail_fare_paused(g.id) AND (g.claimed_at IS NULL OR (g.capture_claimed_at IS NULL AND g.withdrawn_at IS NULL AND NOT public.trail_fare_over(g.id))) THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_fare_instructions i SET withdrawn_at=coalesce(i.withdrawn_at,statement_timestamp()),
  cancel_requested_at=coalesce(i.cancel_requested_at,statement_timestamp()),
  operator_canceled_at=coalesce(i.operator_canceled_at,statement_timestamp()),
  operator_case=CASE WHEN i.operator_canceled_at IS NULL THEN case_ref ELSE i.operator_case END,
  operator_canceled_by=CASE WHEN i.operator_canceled_at IS NULL THEN operator ELSE i.operator_canceled_by END WHERE i.id=g.id;
 RETURN scope;
END; $$;

-- The processor says how a refund ended whose case an operator had closed because there was no answer: it was on its way,
-- or its answer was lost. What went through is booked like any other. What failed is a refused refund, so it is a case again:
-- the operator may have seen it on its way and sent nothing. Only for trail_reconcile_fare_credit to decide. The rollback leaves this one
-- behind while there are such refunds, because without it nobody would hear that one failed.
CREATE OR REPLACE FUNCTION public.trail_fare_late_credit(instruction_id uuid, processor_id text, handle jsonb, p jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE closed public.trail_fare_credit_requests;
BEGIN
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=instruction_id FOR UPDATE;
 SELECT * INTO closed FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.command_key=p->>'command_key' AND c.no_effect_event LIKE 'closed:%';
 IF NOT FOUND OR NOT coalesce(p->>'state' IN ('succeeded','failed','canceled'),false) THEN RETURN false; END IF;
 UPDATE public.trail_fare_credit_requests c SET no_effect_event=NULL WHERE c.instruction=closed.instruction AND c.credit=closed.credit;
 IF public.trail_reconcile_fare_credit(instruction_id,processor_id,handle,p) THEN RETURN true; END IF;
 UPDATE public.trail_fare_credit_requests c SET no_effect_event=closed.no_effect_event WHERE c.instruction=closed.instruction AND c.credit=closed.credit;
 RETURN false;
END; $$;

-- An operator closes the case of a payment that was taken: it was settled in some way that is not on record here, or
-- it can stay as it is. Nothing is refunded, released or allowed by that, and what waits for it goes on waiting. A refund
-- that had no answer for an hour ends here and is not sent again: the operator may send the money back in another way, and
-- then it would go back twice. While one that was asked for since then, or sent again just now, has no outcome, nothing is closed, also not once
-- more ('refund_waiting'): it may be on its way. `seen`: what the operator had before them. If something else has to be settled
-- by now, nothing is closed ('changed'). Closed before under another case: that one is named ('already_closed'), because two
-- operators who both think that it is theirs may both send the money.
CREATE FUNCTION public.trail_fare_operator_close(operator uuid, instruction_id uuid, case_ref text, seen text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; before text;
BEGIN
 IF operator IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 -- The sweep locks only these. One that it is taking now is seen below as sent again just now.
 PERFORM 1 FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id FOR UPDATE;
 IF public.trail_fare_refund_underway(instruction_id) THEN RETURN '{"error":"refund_waiting"}'; END IF;
 IF public.trail_fare_open_case(instruction_id) THEN
  IF public.trail_fare_others_withdrawing(instruction_id) THEN RETURN '{"error":"conflict"}'; END IF;
  IF seen IS DISTINCT FROM public.trail_fare_case_seen(instruction_id) THEN RETURN '{"error":"changed"}'; END IF;
  UPDATE public.trail_fare_credit_requests c SET no_effect_event='closed:'||case_ref,closed_ref=case_ref WHERE c.instruction=instruction_id
   AND c.operation IS NULL AND c.no_effect_event IS NULL AND c.asked_at<=statement_timestamp()-interval '1 hour';
  UPDATE public.trail_fare_instructions i SET case_closed_at=clock_timestamp(),case_closed_by=operator,case_closed_ref=case_ref,
   case_closed_for=public.trail_fare_to_settle(i.id) WHERE i.id=instruction_id;
 ELSE
  SELECT i.case_closed_ref INTO before FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
  IF before IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
  IF before<>case_ref THEN RETURN jsonb_build_object('error','already_closed','case',before); END IF;
 END IF;
 RETURN '{"closed":true}';
END; $$;

-- An operator records money that they sent back outside the processor. No more than was taken and has not gone back yet, and
-- not while a refund has no outcome: it can still go through. `entry` is chosen by the caller. The same entry, or the same
-- amount once more under the same case, is the one that is on record already. Nought: nothing went back by hand. That is taken only as the
-- answer about a credit that is held ('conflict' otherwise), and the payer can take the credit then. It ends no case and moves no money.
CREATE FUNCTION public.trail_fare_operator_return(operator uuid, instruction_id uuid, entry uuid, case_ref text, amount bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; had public.trail_fare_outside_returns; taken bigint;
BEGIN
 IF operator IS NULL OR entry IS NULL OR NOT coalesce(amount>=0 AND case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 SELECT * INTO had FROM public.trail_fare_outside_returns r WHERE r.id=entry;
 IF NOT FOUND AND amount>0 THEN SELECT * INTO had FROM public.trail_fare_outside_returns r WHERE r.instruction=instruction_id AND r.case_ref=trail_fare_operator_return.case_ref AND r.corrected_at IS NULL AND r.amount_minor>0; END IF;
 IF FOUND THEN
  IF had.corrected_at IS NOT NULL OR (had.instruction,had.case_ref,had.amount_minor) IS DISTINCT FROM (instruction_id,case_ref,amount) THEN RETURN '{"error":"other_entry"}'; END IF;
  RETURN jsonb_build_object('entry',had.id,'owed',public.trail_fare_return_owed(instruction_id));
 END IF;
 IF amount=0 AND NOT EXISTS(SELECT FROM public.trail_fare_held(instruction_id) h WHERE NOT h.answered) THEN RETURN '{"error":"conflict"}'; END IF;
 IF amount>0 AND EXISTS(SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.no_effect_event IS NULL
   AND NOT EXISTS(SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction=c.instruction AND m.kind='refund' AND m.operation=c.operation AND m.minor=c.amount_minor)) THEN
  RETURN '{"error":"refund_waiting"}';
 END IF;
 SELECT o.captured-greatest(o.refunded,(SELECT coalesce(sum(m.minor),0) FROM public.trail_posted_fare_movements m WHERE m.instruction=instruction_id AND m.kind='refund'))
  -public.trail_fare_returned_outside(instruction_id)-coalesce((SELECT sum(d.amount_minor) FROM (SELECT DISTINCT ON (k.processor,k.dispute) k.state,k.amount_minor
    FROM public.trail_fare_disputes k WHERE k.instruction=instruction_id ORDER BY k.processor,k.dispute,k.state_rank DESC,(k.state='lost') DESC,k.provider_time DESC) d WHERE d.state='lost'),0)
  INTO taken FROM public.trail_fare_observations o WHERE o.instruction=instruction_id
  ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1;
 IF NOT coalesce(amount<=taken,false) THEN RETURN '{"error":"too_much"}'; END IF;
 INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,case_ref,credits,recorded_by)
 VALUES (entry,instruction_id,amount,case_ref,ARRAY(SELECT c.credit FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.no_effect_event IS NOT NULL ORDER BY c.credit),operator);
 RETURN jsonb_build_object('entry',entry,'owed',public.trail_fare_return_owed(instruction_id));
END; $$;

-- An operator says that an entry was wrong. It stays on record and counts no longer: what waited for the money waits again,
-- as far as nothing has happened since. The right amount is a new entry.
CREATE FUNCTION public.trail_fare_operator_correct(operator uuid, entry uuid, case_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE paid uuid; trip uuid;
BEGIN
 IF operator IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.id,i.trip_id INTO paid,trip FROM public.trail_fare_outside_returns r JOIN public.trail_fare_instructions i ON i.id=r.instruction WHERE r.id=entry;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions i WHERE i.id=paid FOR UPDATE;
 UPDATE public.trail_fare_outside_returns r SET corrected_by=operator,corrected_ref=trail_fare_operator_correct.case_ref,corrected_at=statement_timestamp() WHERE r.id=entry AND r.corrected_at IS NULL;
 RETURN jsonb_build_object('corrected',true,'owed',public.trail_fare_return_owed(paid));
END; $$;

-- For operators: every entry, the newest first, also those that were corrected. `before`: the last one that was read.
CREATE FUNCTION public.trail_fare_operator_returns(before uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('entry',r.id,'instruction',g.id,'trip',g.trip_id,'payer',g.payer,'provider',g.issuer,'amount',r.amount_minor,'currency',g.material->'currency',
  'case',r.case_ref,'recorded_at',r.recorded_at,'corrected_at',r.corrected_at,'corrected_case',r.corrected_ref)
 FROM public.trail_fare_outside_returns r JOIN public.trail_fare_instructions g ON g.id=r.instruction
 WHERE $1 IS NULL OR (r.recorded_at,r.id) < (SELECT b.recorded_at,b.id FROM public.trail_fare_outside_returns b WHERE b.id=$1)
 ORDER BY r.recorded_at DESC,r.id DESC LIMIT 50;
$$;

-- What was returned outside the processor is no longer there to be refunded, whatever the carrier credits later. A credit that
-- comes after an operator closed the case or recorded money is held until that operator said what went back. And a payer
-- who sends an unanswered refund again is on record as well, so that no case is closed while it may be on its way.
DO $limit$
DECLARE body text:=pg_get_functiondef('public.trail_fare_credit(uuid,uuid,uuid,jsonb)'::regprocedure); change record;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ($old$  RETURN jsonb_build_object('reserved',true,'rejected',prior.no_effect_event IS NOT NULL,$old$,
   $new$  IF NOT p?'operation' AND prior.no_effect_event IS NULL THEN
   UPDATE public.trail_fare_credit_requests SET tried_at=statement_timestamp() WHERE instruction=g.id AND credit=prior.credit;
  END IF;
  RETURN jsonb_build_object('reserved',true,'rejected',prior.no_effect_event IS NOT NULL,$new$),
  ($old$ IF greatest(obs.refunded,posted)+used+due>obs.captured THEN$old$,
   $new$ IF g.case_closed_at IS NOT NULL OR public.trail_fare_returned_outside(g.id)>0 THEN
  UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(p->>'credit',jsonb_build_object('amount_minor',due,'at',clock_timestamp()))
   WHERE i.id=g.id AND NOT i.held_credits?(p->>'credit');
  IF NOT EXISTS(SELECT FROM public.trail_fare_held(g.id) h WHERE h.credit=p->>'credit' AND h.answered AND h.minor=due AND h.minor<=public.trail_fare_credit_gap(g.id)) THEN
   RETURN '{"state":"held"}';
  END IF;
 END IF;
 IF greatest(obs.refunded,posted)+used+due+public.trail_fare_returned_outside(g.id)>obs.captured THEN$new$)
 ) AS v(old,new) LOOP
  IF length(body)-length(replace(body,change.old,''))<>length(change.old) THEN RAISE EXCEPTION '4395: the refund owner does not read as expected'; END IF;
  body:=replace(body,change.old,change.new);
 END LOOP;
 EXECUTE body;
END $limit$;

-- Whose payment for this trip was started and has no outcome. For telling each of them, and only them.
-- Without a trip: everybody whose trip, or whose place on it, has ended and who was not told yet. `since`
-- is when the first payment they were not told about was started: a notice from before that is about another.
CREATE FUNCTION public.trail_fare_pending_payers(target uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('trip',g.trip_id,'payer',g.payer,'told',bool_and(g.payer_told_at IS NOT NULL),
  'since',min(g.capture_claimed_at) FILTER (WHERE g.payer_told_at IS NULL))
 FROM public.trail_fare_instructions g
 WHERE ($1 IS NULL OR g.trip_id=$1) AND g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id)
  AND ($1 IS NOT NULL OR (g.payer_told_at IS NULL AND EXISTS (SELECT FROM public.profiles p WHERE p.id=g.payer)
   AND NOT EXISTS (SELECT FROM public.trips t WHERE t.id=g.trip_id AND t.status::text NOT IN ('cancelled','archived')
    AND (t.owner_id=g.payer OR EXISTS (SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=g.payer AND m.status='accepted')))))
 GROUP BY g.trip_id,g.payer ORDER BY min(g.capture_claimed_at),g.payer LIMIT CASE WHEN $1 IS NULL THEN 100 END;
$$;
CREATE FUNCTION public.trail_fare_payer_told(target uuid, payer_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET payer_told_at=statement_timestamp()
  WHERE g.trip_id=$1 AND g.payer=$2 AND g.capture_claimed_at IS NOT NULL AND g.payer_told_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid),
 public.trail_fare_sent(uuid,uuid,uuid), public.trail_fare_ended(uuid,uuid), public.trail_fare_over(uuid),
 public.trail_fare_payment_ended(uuid), public.trail_fare_share_ended(uuid,uuid,integer),
 public.trail_fare_returned(uuid,boolean), public.trail_fare_share_unsettled(uuid,uuid,integer), public.trail_fare_terms_changed(uuid),
 public.trail_fare_end_withdrawn(), public.trail_fare_unreleased(), public.trail_fare_activity(uuid,integer,uuid), public.trail_fare_earlier(uuid,uuid,jsonb),
 public.trail_fare_share(uuid), public.trail_fare_share_waiting(uuid,uuid,integer), public.trail_fare_others_unpaid(uuid), public.trail_fare_blocks_new(uuid),
 public.trail_fare_news(uuid), public.trail_fare_due_reads(integer), public.trail_fare_untold_news(), public.trail_fare_news_told(uuid,text),
 public.trail_fare_paused(uuid), public.trail_fare_plain(text), public.trail_fare_same_activity(jsonb,jsonb,boolean), public.trail_fare_others_charged(uuid),
 public.trail_fare_others_withdrawing(uuid), public.trail_fare_open_case(uuid), public.trail_fare_withdrawal_paused(uuid,uuid,uuid),
 public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid), public.trail_fare_operator_close(uuid,uuid,text,text), public.trail_fare_occurrence_ambiguous(text,uuid,jsonb),
 public.trail_fare_due_credits(integer), public.trail_fare_credit_refused(uuid,text,text), public.trail_fare_late_credit(uuid,text,jsonb,jsonb), public.trail_fare_carrier_said(uuid,jsonb), public.trail_fare_to_settle(uuid),
 public.trail_fare_due_releases(integer,uuid), public.trail_fare_open_payments(uuid),
 public.trail_fare_returned_outside(uuid), public.trail_fare_held(uuid), public.trail_fare_credit_gap(uuid), public.trail_fare_refund_underway(uuid), public.trail_fare_case_seen(uuid),
 public.trail_fare_return_owed(uuid), public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint),
 public.trail_fare_operator_correct(uuid,uuid,text), public.trail_fare_operator_returns(uuid),
 public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
-- The review runs as its caller, the service role.
GRANT EXECUTE ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid), public.trail_fare_due_releases(integer,uuid),
 public.trail_fare_sent(uuid,uuid,uuid), public.trail_fare_ended(uuid,uuid), public.trail_fare_unreleased(),
 public.trail_fare_due_reads(integer), public.trail_fare_untold_news(), public.trail_fare_news_told(uuid,text),
 public.trail_fare_due_credits(integer), public.trail_fare_credit_refused(uuid,text,text), public.trail_fare_late_credit(uuid,text,jsonb,jsonb),
 public.trail_fare_withdrawal_paused(uuid,uuid,uuid), public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid), public.trail_fare_operator_close(uuid,uuid,text,text), public.trail_fare_occurrence_ambiguous(text,uuid,jsonb),
 public.trail_fare_return_owed(uuid), public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint), public.trail_fare_operator_correct(uuid,uuid,text), public.trail_fare_operator_returns(uuid),
 public.trail_fare_open_payments(uuid), public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) TO service_role;

-- What was withdrawn before this file, and what each payment is for. Nobody else can use the table until this commits.
-- An earlier installation may have left the second one behind. It is worked out again wherever the review still exists.
SELECT public.trail_fare_end_withdrawn();
UPDATE public.trail_fare_instructions g SET activity=n.now
 FROM (SELECT i.id,public.trail_fare_activity(i.version_id,i.line_index,i.payer) AS now FROM public.trail_fare_instructions i) n
 WHERE n.id=g.id AND n.now IS NOT NULL AND g.activity IS DISTINCT FROM n.now;

DO $post$
DECLARE item record; role_name text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false, '475a0e4915e197f0d9eb4162cd6af265470795250099a99f7d7322f2feeb2d9f'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, true, 'a314e4d7b804fbbe5e934effce3b7807601aa307f46b34b8a77046f666387b30'),
    ('public.trail_fare_settled(uuid)', true, true, NULL),
    ('public.trail_fare_sent(uuid,uuid,uuid)', true, true, NULL),
    ('public.trail_fare_ended(uuid,uuid)', true, true, NULL),
    ('public.trail_fare_payment_ended(uuid)', true, false, NULL),
    ('public.trail_fare_share_ended(uuid,uuid,integer)', true, false, NULL),
    ('public.trail_fare_returned(uuid,boolean)', true, false, NULL),
    ('public.trail_fare_share_unsettled(uuid,uuid,integer)', true, false, NULL),
    ('public.trail_fare_terms_changed(uuid)', true, false, NULL),
    ('public.trail_fare_over(uuid)', true, false, NULL),
    ('public.trail_fare_end_withdrawn()', true, false, NULL),
    ('public.trail_fare_unreleased()', true, true, NULL),
    ('public.trail_fare_activity(uuid,integer,uuid)', true, false, NULL),
    ('public.trail_fare_earlier(uuid,uuid,jsonb)', true, false, NULL),
    ('public.trail_fare_share(uuid)', true, false, NULL),
    ('public.trail_fare_share_waiting(uuid,uuid,integer)', true, false, NULL),
    ('public.trail_fare_others_unpaid(uuid)', true, false, NULL),
    ('public.trail_fare_blocks_new(uuid)', true, false, NULL),
    ('public.trail_fare_news(uuid)', true, false, NULL),
    ('public.trail_fare_due_reads(integer)', true, true, NULL),
    ('public.trail_fare_untold_news()', true, true, NULL),
    ('public.trail_fare_news_told(uuid,text)', true, true, NULL),
    ('public.trail_fare_end_permission(uuid,uuid,uuid)', true, true, NULL),
    ('public.trail_fare_due_releases(integer,uuid)', true, true, NULL),
    ('public.trail_fare_open_payments(uuid)', true, true, NULL),
    ('public.trail_fare_operator_cancel(uuid,uuid,text)', true, true, NULL),
    ('public.trail_fare_pending_payers(uuid)', true, true, NULL),
    ('public.trail_fare_payer_told(uuid,uuid)', true, true, NULL),
    ('public.trail_fare_paused(uuid)', true, false, NULL),
    ('public.trail_fare_plain(text)', true, false, NULL),
    ('public.trail_fare_same_activity(jsonb,jsonb,boolean)', true, false, NULL),
    ('public.trail_fare_others_charged(uuid)', true, false, NULL),
    ('public.trail_fare_others_withdrawing(uuid)', true, false, NULL),
    ('public.trail_fare_open_case(uuid)', true, false, NULL),
    ('public.trail_fare_withdrawal_paused(uuid,uuid,uuid)', true, true, NULL),
    ('public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid)', true, true, NULL),
    ('public.trail_fare_operator_close(uuid,uuid,text,text)', true, true, NULL),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, true, 'ba10f6305e01b627ea85cfb7516e09626f8330b50c8f9eaa9fd598670ed8fcad'),
    ('public.trail_fare_returned_outside(uuid)', true, false, NULL),
    ('public.trail_fare_held(uuid)', true, false, NULL),
    ('public.trail_fare_credit_gap(uuid)', true, false, NULL),
    ('public.trail_fare_refund_underway(uuid)', true, false, NULL),
    ('public.trail_fare_case_seen(uuid)', true, false, NULL),
    ('public.trail_fare_return_owed(uuid)', true, true, NULL),
    ('public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint)', true, true, NULL),
    ('public.trail_fare_operator_correct(uuid,uuid,text)', true, true, NULL),
    ('public.trail_fare_operator_returns(uuid)', true, true, NULL),
    ('public.trail_fare_due_credits(integer)', true, true, NULL),
    ('public.trail_fare_credit_refused(uuid,text,text)', true, true, NULL),
    ('public.trail_fare_late_credit(uuid,text,jsonb,jsonb)', true, true, NULL),
    ('public.trail_fare_carrier_said(uuid,jsonb)', true, false, NULL),
    ('public.trail_fare_to_settle(uuid)', true, false, NULL),
    ('public.trail_fare_occurrence_ambiguous(text,uuid,jsonb)', true, true, NULL)
  ) AS v(owner, definer, service, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND (item.body IS NULL OR encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body)) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4395): % is not the reviewed definition', item.owner;
    END IF;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(role_name, item.owner, 'EXECUTE') IS DISTINCT FROM (item.service AND role_name = 'service_role') THEN
        RAISE EXCEPTION 'POSTCONDITION FAILED (4395): % has the wrong access to %', role_name, item.owner;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_instructions'::regclass AND NOT attisdropped
      AND attname IN ('capture_claimed_at','cancel_requested_at','operator_canceled_at','release_tried_at','payer_told_at','hold_read_at','carrier_said_at','withdrawal_requested_at','case_closed_at','waited_at')
      AND atttypid = 'timestamptz'::regtype) <> 10 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record its capture claim, its cancellation, its release, its notice, its last reading, the carrier''s last answer, a paused withdrawal, a closed case or that it had to wait';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_instructions'::regclass AND NOT attisdropped
      AND (attname, atttypid) IN (('carrier_terms','jsonb'::regtype), ('carrier_until','bigint'::regtype), ('activity','jsonb'::regtype), ('news_told','text'::regtype), ('case_closed_for','jsonb'::regtype), ('held_credits','jsonb'::regtype))) <> 6 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record what the carrier confirms, what it is for, what its payer was told, what a case was closed for or which credits are held';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_credit_requests'::regclass AND NOT attisdropped
      AND (attname, atttypid) IN (('asked_at','timestamptz'::regtype), ('tried_at','timestamptz'::regtype), ('tries','integer'::regtype), ('closed_ref','text'::regtype))) <> 4 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a refund cannot record when it was asked for and sent again, or under which case it ended';
  END IF;
  -- An earlier installation may have left the table behind.
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_outside_returns'::regclass AND attnum > 0 AND NOT attisdropped
      AND (attname, atttypid) IN (('id','uuid'::regtype), ('instruction','uuid'::regtype), ('amount_minor','bigint'::regtype), ('case_ref','text'::regtype), ('credits','text[]'::regtype),
       ('recorded_by','uuid'::regtype), ('recorded_at','timestamptz'::regtype), ('corrected_by','uuid'::regtype), ('corrected_ref','text'::regtype), ('corrected_at','timestamptz'::regtype))) <> 10
   OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.trail_fare_outside_returns'::regclass)
   OR has_table_privilege('service_role', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE')
   OR has_table_privilege('authenticated', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): money returned outside the processor cannot be recorded, or somebody can write it directly';
  END IF;
END $post$;
COMMIT;
