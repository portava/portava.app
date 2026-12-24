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
--     record (case_closed_for), and anything else that has to be settled later is a case again. Whoever closes it says how much
--     they send back by hand, and for which refunds (case_sends): that has to go back until it is on record as sent, and no other case sends it as well. If the
--     money goes back in another way meanwhile, it is not needed any more, and the payment is a case again.
--   * What still has to go back is worked out in one place, for each amount of the carrier's money by itself (trail_fare_refunds), and only money that went back for
--     that amount is taken off it. trail_fare_money adds it up, and the list says who has to send which part. While anything has to go back the payment stays on
--     the list, also when its case was closed.
--   * Money that went back without a name, because the payer's bank took it or the processor refunded it by itself, may be for any of them. Then an operator is
--     asked, and until they said it nothing is sent and nothing can be taken.
--   * An operator who sent money back outside the processor records how much, under a case (trail_fare_outside_returns).
--     It counts as money that went back everywhere here: for what can still be refunded, for the others who share the
--     fare, for a new fare for the activity, and for the deletion of the payer's account (trail_fare_return_owed, which
--     4411 asks). Closing a case does none of that. It is no refund of the processor and is in no journal. A wrong entry
--     is corrected, never removed. Money that has left already is recorded also when it should not have been sent.
--   * A credit of the carrier that comes after an operator closed the case, or recorded money as returned, may be for money
--     that went back already. So may one after the processor returned money that nobody asked for here, also without any case. It is neither offered nor sent until an operator said about that credit what it is: new money, money that was
--     sent by hand, or the same money as another refund (held_credits, 'credit_held'). Until then it still has to go back.
--   * Every other credit the payer can take at once. The owner decided on 23 December 2026 that it goes back also when they never ask for it, so it is owed from the moment it is on record, and stops
--     the deletion of the account until it went back (trail_fare_unclaimed). Nothing here sends it by itself yet: that is a change of its own. One that nobody has read yet is on no record.
--   * No operator settles a payment of their own ('own_payment', the owner's decision of the same day): not by closing its case, by recording or correcting money that was sent by hand, or by saying that
--     two refunds are the same money. Somebody else has to. They can ask to cancel it, as every payer can.
--   * While the payer's bank has not decided a dispute, no case is closed and nobody is asked to send money: the bank may take it. Nor is a refund granted or sent
--     again then, or after the bank took money. trail_fare_credit looks itself, because a dispute can come after the server looked.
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
  -- The rollback keeps this table. One that an earlier, unreleased version left has the same name and other rules, and everything below would take it as it is.
  IF to_regclass('public.trail_fare_outside_returns') IS NOT NULL
   AND (NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.trail_fare_outside_returns') AND attname = 'report_at' AND NOT attisdropped)
    OR (SELECT pg_get_indexdef(to_regclass('public.trail_fare_outside_returns_once'))) IS DISTINCT FROM
     'CREATE UNIQUE INDEX trail_fare_outside_returns_once ON public.trail_fare_outside_returns USING btree (instruction, case_ref, COALESCE(credit, ''''::text)) WHERE ((corrected_at IS NULL) AND (amount_minor > 0))') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4395): an earlier version of this file left trail_fare_outside_returns behind, with other columns or another trail_fare_outside_returns_once'
      USING HINT = 'No such version was released, so this is a test database. Make it anew.';
  END IF;
END $pre$;

-- A rollback may have left this one, so that nothing is refunded twice without this file.
DROP TRIGGER IF EXISTS refuse_refund_after_operator ON public.trail_fare_credit_requests;
DROP FUNCTION IF EXISTS public.trail_fare_refuse_refund_after_operator();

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
  ADD COLUMN IF NOT EXISTS case_sends jsonb,
  ADD COLUMN IF NOT EXISTS waited_at timestamptz;
ALTER TABLE public.trail_fare_credit_requests
  ADD COLUMN IF NOT EXISTS asked_at timestamptz DEFAULT statement_timestamp(),
  ADD COLUMN IF NOT EXISTS tried_at timestamptz,
  ADD COLUMN IF NOT EXISTS tries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS closed_ref text;
-- What operators say about money that goes back outside the processor, for example by bank transfer. An entry is never changed
-- or removed: a wrong one is corrected, and stays. `answer`:
--   sent     money that somebody sent by hand. `credit`: for which credit or refund, if it is known
--   nothing  nothing went back for this one so far beyond what is on record for it, so it is still owed
--   same     this credit or refund is no further money: it is the same as `same_as`, or, without that, as money that went back without a name, as far as `covers_minor` goes
-- `credits`: the refunds that had been given up here without an answer when it was recorded. The processor can have made them all the same, and then `direct_minor` can be theirs. `back_minor`, `bank_minor` and `direct_minor`: how much of the charge had gone back
-- with it, in every way together, how much of that the payer's bank had taken, and how much the processor had refunded that nobody asked for here. `report_at`: the processor's last report that was known then.
-- What a later one shows as taken back is no longer part of that.
CREATE TABLE IF NOT EXISTS public.trail_fare_outside_returns (
 id uuid PRIMARY KEY, instruction uuid NOT NULL REFERENCES public.trail_fare_instructions(id),
 amount_minor bigint NOT NULL, answer text NOT NULL, credit text, same_as text, covers_minor bigint NOT NULL DEFAULT 0, case_ref text NOT NULL, credits text[] NOT NULL,
 back_minor bigint NOT NULL, bank_minor bigint NOT NULL, direct_minor bigint NOT NULL, report_at timestamptz, recorded_by uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 corrected_by uuid, corrected_ref text, corrected_at timestamptz,
 CONSTRAINT trail_fare_outside_returns_corrected CHECK (num_nonnulls(corrected_by, corrected_ref, corrected_at) IN (0, 3)),
 CONSTRAINT trail_fare_outside_returns_answer CHECK (CASE answer WHEN 'sent' THEN amount_minor > 0 AND same_as IS NULL AND covers_minor = 0
  WHEN 'nothing' THEN amount_minor = 0 AND credit IS NOT NULL AND same_as IS NULL AND covers_minor = 0
  WHEN 'same' THEN amount_minor = 0 AND credit IS NOT NULL AND covers_minor >= 0 AND (covers_minor > 0) = (same_as IS NULL) ELSE false END)
);
-- One transfer can be for several refunds, so a case has one amount for each of them.
CREATE UNIQUE INDEX IF NOT EXISTS trail_fare_outside_returns_once ON public.trail_fare_outside_returns (instruction, case_ref, (coalesce(credit, ''))) WHERE corrected_at IS NULL AND amount_minor > 0;
ALTER TABLE public.trail_fare_outside_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_fare_outside_returns FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.trail_fare_outside_returns IS
  'What operators said about money that goes back outside the processor. Not a refund of the processor, and in no journal. Never bank or personal details.';
-- A fare is compared with everything on its trip.
CREATE INDEX IF NOT EXISTS trail_fare_instructions_by_trip ON public.trail_fare_instructions (trip_id);
COMMENT ON COLUMN public.trail_fare_instructions.withdrawal_requested_at IS
  'When the payer first asked to withdraw while somebody else''s share of the fare was being taken or had been taken. A request, never an outcome.';
COMMENT ON COLUMN public.trail_fare_instructions.case_closed_at IS
  'When an operator last closed the case of this payment, which had been taken. Closing moves no money and allows no charge.';
COMMENT ON COLUMN public.trail_fare_instructions.case_closed_for IS
  'What had to be settled when an operator last closed the case (trail_fare_to_settle). Anything beyond it is a case again.';
COMMENT ON COLUMN public.trail_fare_instructions.case_sends IS
  'What the operator who closed the case said that they send back by hand, and for which refunds and credits, with what was recorded since (trail_fare_sends).';
COMMENT ON COLUMN public.trail_fare_instructions.waited_at IS
  'When this share was put on hold while it could not be charged yet. Null: nothing stood in its way then.';
COMMENT ON COLUMN public.trail_fare_credit_requests.asked_at IS
  'When this refund was asked for. Requests from before 4395 carry the time at which it was installed.';
COMMENT ON COLUMN public.trail_fare_credit_requests.tried_at IS
  'When the sweep or the payer last sent this refund again because it had no answer.';
COMMENT ON COLUMN public.trail_fare_credit_requests.closed_ref IS
  'The case that an operator closed while this refund had no answer, which ended it, or had been refused. It stays, whatever the processor says later.';
COMMENT ON COLUMN public.trail_fare_instructions.held_credits IS
  'Credits that the carrier stated, with the amount and when each was first seen (trail_fare_credit). open: the payer could take it at once, and nobody else has to know about it. past: the carrier states another one now. now: the amount that it states now for one that was asked for already.';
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

-- What follows is worked out for one payment at a time, and each step asks others for theirs. They are written in PL/pgSQL also where one query is all there is: PostgreSQL keeps the plan of such a
-- query for the session, and plans it anew for every single call when the function is written in SQL and has settings of its own. The operators' list asks for 50 payments at once.

-- The processor's latest report about a payment. Nulls: there is none.
CREATE FUNCTION public.trail_fare_report(instruction_id uuid) RETURNS public.trail_fare_observations
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT o FROM public.trail_fare_observations o WHERE o.instruction = $1
  ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1);
END;
$$;

-- What operators recorded as sent back by hand, without the entries that were corrected.
CREATE FUNCTION public.trail_fare_returned_outside(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT coalesce(sum(r.amount_minor),0)::bigint FROM public.trail_fare_outside_returns r WHERE r.instruction = $1 AND r.corrected_at IS NULL);
END;
$$;

-- What the payer's bank took back: the lost disputes. Of each dispute, the state that stands. `undecided`: whether one still has none.
CREATE FUNCTION public.trail_fare_bank(instruction_id uuid) RETURNS TABLE (returned bigint, undecided boolean)
ROWS 1 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 SELECT coalesce(sum(d.amount_minor) FILTER (WHERE d.state = 'lost'),0)::bigint,coalesce(bool_or(d.state NOT IN ('won','lost')),false) FROM (
  SELECT DISTINCT ON (k.processor,k.dispute) k.state,k.amount_minor FROM public.trail_fare_disputes k WHERE k.instruction = $1
   ORDER BY k.processor,k.dispute,k.state_rank DESC,(k.state='lost') DESC,k.provider_time DESC) d;
END;
$$;

-- What went back in every way together: refunded as the latest report says, so a refund that failed later is not in it,
-- sent by hand, or taken by the payer's bank.
CREATE FUNCTION public.trail_fare_gone(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT (coalesce((SELECT o.refunded FROM public.trail_fare_report($1) o),0) + public.trail_fare_returned_outside($1) + (SELECT b.returned FROM public.trail_fare_bank($1) b))::bigint);
END;
$$;

-- Whether the processor ever reported less as refunded than before.
CREATE FUNCTION public.trail_fare_fell(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM (SELECT o.refunded,lag(o.refunded) OVER (ORDER BY o.provider_time,o.refunded,o.captured,o.state_rank,o.capturable,o.state) AS before
  FROM public.trail_fare_observations o WHERE o.instruction = $1) x WHERE x.refunded < x.before));
END;
$$;

-- The refunds that the processor made and took back since. A refund goes through as a whole and is taken back as a whole, so this is worked out for each by itself: sums hide one behind another.
-- One of ours whose failure is on record (trail_fare_late_credit) is among them. Of any other the processor only reports less than before. Then it is the refund that is as much as what is missing, or the
-- fewest that are together, and never one that was made later. If several fit it is one of ours, and of those the last one, while what nobody asked for here is taken to stand: then somebody is asked what
-- that money is (`back` in trail_fare_refunds), and nothing is lost whichever it was.
--   credit      ours. Null: one that nobody asked for here
--   operation   null: it never came into the books, only a report showed it
--   minor       how much of it. All, unless no whole refunds are as much as what is missing. Then it is taken off the last ones
--   at          the report that showed it first. Null: its failure is on record, and no report shows it yet
--   guess       it may have been another one
--   rest        for one that nobody asked for: the most that was left of such money right after it
CREATE FUNCTION public.trail_fare_fallen(instruction_id uuid) RETURNS TABLE (credit text, operation text, minor bigint, at timestamptz, guess boolean, rest bigint)
ROWS 2 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE missing bigint[]; since timestamptz[]; after bigint[]; reported bigint; latest timestamptz; booked bigint; loose bigint; many int; i int; k int; left_over bigint; most bigint; bit bigint; pick bigint; must bigint;
 credits text[]; operations text[]; minors bigint[]; made timestamptz[]; failed boolean[]; gone boolean[]; sums bigint[]; picks bigint[]; musts bigint[]; counts int[];
BEGIN
 SELECT coalesce(array_agg(x.before-x.refunded ORDER BY x.n) FILTER (WHERE x.refunded<x.before),'{}'),coalesce(array_agg(x.provider_time ORDER BY x.n) FILTER (WHERE x.refunded<x.before),'{}'),
   coalesce(array_agg(x.refunded ORDER BY x.n) FILTER (WHERE x.refunded<x.before),'{}'),coalesce((array_agg(x.refunded ORDER BY x.n DESC))[1],0),max(x.provider_time)
  INTO missing,since,after,reported,latest
  FROM (SELECT o.provider_time,o.refunded,lag(o.refunded,1,0::bigint) OVER w AS before,row_number() OVER w AS n FROM public.trail_fare_observations o WHERE o.instruction=$1
   WINDOW w AS (ORDER BY o.provider_time,o.refunded,o.captured,o.state_rank,o.capturable,o.state)) x;
 -- What is in the books. First what nobody asked for here, then ours, the last one at the end.
 SELECT coalesce(array_agg(b.credit ORDER BY b.n),'{}'),coalesce(array_agg(b.operation ORDER BY b.n),'{}'),coalesce(array_agg(b.minor ORDER BY b.n),'{}'),coalesce(array_agg(b.made ORDER BY b.n),'{}'),
   coalesce(array_agg(b.failed ORDER BY b.n),'{}'),coalesce(sum(b.minor),0),count(*)
  INTO credits,operations,minors,made,failed,booked,many
  FROM (SELECT q.credit,m.operation,m.minor,j.occurred_at AS made,coalesce(q.no_effect_event NOT LIKE 'closed:%',false) AS failed,row_number() OVER (ORDER BY q.credit IS NOT NULL,q.asked_at,q.credit,m.operation) AS n
   FROM public.trail_posted_fare_movements m LEFT JOIN public.trail_fare_credit_requests q ON q.instruction=m.instruction AND q.operation=m.operation AND q.amount_minor=m.minor
    LEFT JOIN public.payment_transactions j ON j.scope='trail_fare' AND j.idempotency_key=m.journal_key
   WHERE m.instruction=$1 AND m.kind='refund') b;
 IF cardinality(missing)=0 AND booked<=reported AND NOT true=ANY(failed) THEN RETURN; END IF;
 -- What a report showed and never came into the books. A refund is booked only once a report shows it, so if more is booked, one was taken back that no report shows by itself.
 -- Its time is the first report that already showed too little for what the processor had made by then, and that no later one made good. So it stays the same, whatever comes later.
 loose:=reported+(SELECT coalesce(sum(x),0) FROM unnest(missing) x)-booked;
 IF loose<0 THEN
  SELECT missing||array_agg(z.more ORDER BY z.n),since||array_agg(z.provider_time ORDER BY z.n),after||array_agg(z.refunded ORDER BY z.n) INTO missing,since,after
   FROM (SELECT y.n,y.provider_time,y.refunded,y.short-lag(y.short,1,0::bigint) OVER (ORDER BY y.n) AS more
    FROM (SELECT w.n,w.provider_time,w.refunded,greatest(min(w.short) OVER (ORDER BY w.n DESC),0) AS short
     FROM (SELECT x.n,x.provider_time,x.refunded,CASE WHEN x.n=x.last THEN booked ELSE (SELECT coalesce(sum(b.minor),0)::bigint FROM unnest(minors,made) b(minor,made) WHERE b.made<=x.provider_time) END
        -x.refunded-(sum(greatest(x.before-x.refunded,0)) OVER (ORDER BY x.n))::bigint AS short
      FROM (SELECT o.provider_time,o.refunded,lag(o.refunded,1,0::bigint) OVER w AS before,row_number() OVER w AS n,count(*) OVER () AS last FROM public.trail_fare_observations o WHERE o.instruction=$1
       WINDOW w AS (ORDER BY o.provider_time,o.refunded,o.captured,o.state_rank,o.capturable,o.state)) x) w) y) z WHERE z.more>0;
  loose:=0;
 END IF;
 gone:=array_fill(false,ARRAY[many]);
 FOR i IN 1..many LOOP
  IF NOT failed[i] THEN CONTINUE; END IF;
  -- Its own report, or one that shows several at once.
  k:=(SELECT x.k FROM generate_subscripts(missing,1) x(k) WHERE missing[x.k]>=minors[i] AND (made[i]>since[x.k]) IS NOT TRUE ORDER BY missing[x.k]>minors[i],x.k LIMIT 1);
  gone[i]:=true; IF k IS NOT NULL THEN missing[k]:=missing[k]-minors[i]; END IF;
  RETURN QUERY SELECT credits[i],operations[i],minors[i],since[k],false,NULL::bigint;
 END LOOP;
 FOR k IN 1..cardinality(missing) LOOP
  left_over:=missing[k]; CONTINUE WHEN left_over=0;
  -- Which of them are as much together. For every sum: the fewest, of those the last ones, and which are in each way to get there.
  sums:='{0}'; picks:='{0}'; musts:='{0}'; counts:='{0}';
  FOR i IN 1..least(many,62) LOOP
   CONTINUE WHEN gone[i] OR minors[i]>left_over OR (made[i]>since[k]) IS TRUE OR cardinality(sums)>2000;
   bit:=1::bigint<<(i-1);
   SELECT array_agg(y.s),array_agg(y.pick),array_agg(y.must),array_agg(y.n) INTO sums,picks,musts,counts
    FROM (SELECT z.s,(array_agg(z.pick ORDER BY z.n,z.pick DESC))[1] AS pick,bit_and(z.must) AS must,min(z.n) AS n
     FROM (SELECT x.s,x.pick,x.must,x.n FROM unnest(sums,picks,musts,counts) x(s,pick,must,n) UNION ALL
      SELECT x.s+minors[i],x.pick|bit,x.must|bit,x.n+1 FROM unnest(sums,picks,musts,counts) x(s,pick,must,n) WHERE x.s+minors[i]<=left_over) z GROUP BY z.s) y;
  END LOOP;
  -- As much as that, or else with something that never came into the books.
  SELECT x.pick,x.must INTO pick,must FROM unnest(sums,picks,musts) x(s,pick,must) WHERE x.s BETWEEN left_over-loose AND left_over ORDER BY x.s<left_over,x.s LIMIT 1;
  FOR i IN REVERSE many..1 LOOP
   CONTINUE WHEN gone[i] OR left_over=0 OR CASE WHEN pick IS NULL THEN (made[i]>since[k]) IS TRUE ELSE i>62 OR pick&(1::bigint<<(least(i,62)-1))=0 END;
   most:=least(minors[i],left_over); left_over:=left_over-most; minors[i]:=minors[i]-most; gone[i]:=minors[i]=0;
   RETURN QUERY SELECT credits[i],operations[i],most,since[k],pick IS NULL OR loose>=missing[k] OR must&(1::bigint<<(i-1))=0,
    CASE WHEN credits[i] IS NULL THEN greatest(after[k]-(SELECT coalesce(sum(minors[x.i]),0) FROM generate_subscripts(minors,1) x(i) WHERE credits[x.i] IS NOT NULL AND NOT gone[x.i] AND made[x.i]<=since[k]),0)::bigint END;
  END LOOP;
  IF left_over>0 THEN
   loose:=greatest(loose-left_over,0);
   RETURN QUERY SELECT NULL::text,NULL::text,left_over,since[k],false,greatest(after[k]-(SELECT coalesce(sum(minors[x.i]),0) FROM generate_subscripts(minors,1) x(i) WHERE credits[x.i] IS NOT NULL AND NOT gone[x.i] AND made[x.i]<=since[k]),0)::bigint;
  END IF;
 END LOOP;
END; $$;

-- For every entry that counts: how much of the money that the processor had returned by itself when it was recorded still stands. Money that it returned after that is new, also when it is as much.
CREATE FUNCTION public.trail_fare_known(instruction_id uuid) RETURNS TABLE (entry uuid, direct bigint)
ROWS 8 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 WITH f AS MATERIALIZED (SELECT x.minor,x.at FROM public.trail_fare_fallen($1) x WHERE x.credit IS NULL)
 SELECT e.id,greatest(e.direct_minor-(SELECT coalesce(sum(f.minor),0) FROM f WHERE f.at > coalesce(e.report_at,'-infinity')),0)::bigint FROM public.trail_fare_outside_returns e WHERE e.instruction = $1 AND e.corrected_at IS NULL;
END;
$$;

-- What the processor's report shows beyond the refunds of ours that are in the books and stand. `direct`: what it refunded although nobody asked for it here, for example somebody on its own website. Also one that
-- was given up here, and that its report shows before its own message comes. `pending`: refunds that were asked for here, whose own message has not come.
-- A refund goes through as a whole or not at all. So these can only be whole refunds that were asked for here, as far as such ones add up to what is shown, and the rest is money that nobody asked for.
-- That is at least what is in the books, belongs to no refund of ours and stands, and what an operator has spoken about, as far as that stands. One in the books that is
-- as much as a refund without an answer can be that refund.
CREATE FUNCTION public.trail_fare_shown(instruction_id uuid) RETURNS TABLE (direct bigint, pending bigint)
ROWS 1 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 WITH RECURSIVE f AS MATERIALIZED (SELECT x.credit,x.operation,x.minor,x.at FROM public.trail_fare_fallen($1) x),
 m AS MATERIALIZED (SELECT x.operation,x.minor-(SELECT coalesce(sum(f.minor),0) FROM f WHERE f.operation = x.operation) AS minor,x.minor AS whole FROM public.trail_posted_fare_movements x WHERE x.instruction = $1 AND x.kind = 'refund'),
 c AS MATERIALIZED (SELECT q.credit,q.amount_minor AS minor,q.operation,q.no_effect_event,q.no_effect_event IS NULL OR q.no_effect_event LIKE 'closed:%' AS stands,
   (SELECT m.minor FROM m WHERE m.operation = q.operation AND m.whole = q.amount_minor) AS booked FROM public.trail_fare_credit_requests q WHERE q.instruction = $1),
 -- A refund whose failure is on record can still be in the report.
 s AS MATERIALIZED (SELECT greatest(coalesce((SELECT o.refunded FROM public.trail_fare_report($1) o),0)-(SELECT coalesce(sum(c.booked),0) FROM c)-(SELECT coalesce(sum(f.minor),0) FROM f WHERE f.at IS NULL),0) AS shown),
 k AS MATERIALIZED (SELECT least(s.shown,greatest(
   (SELECT coalesce(sum(x.minor*greatest(x.n-(SELECT count(*) FROM c WHERE c.operation IS NULL AND c.no_effect_event IS NULL AND c.minor = x.minor),0)),0)
     FROM (SELECT m.minor,count(*) AS n FROM m WHERE m.minor > 0 AND NOT EXISTS (SELECT FROM c WHERE c.booked IS NOT NULL AND c.operation = m.operation) GROUP BY m.minor) x),
   (SELECT coalesce(max(n.direct-(SELECT coalesce(sum(c.minor),0) FROM c WHERE c.credit = ANY(e.credits) AND (c.booked IS NOT NULL OR (c.operation IS NOT NULL AND c.stands)))),0) FROM public.trail_fare_known($1) n JOIN public.trail_fare_outside_returns e ON e.id = n.entry))) AS minor FROM s),
 p AS MATERIALIZED (SELECT row_number() OVER (ORDER BY c.credit) AS n,c.minor FROM c WHERE c.booked IS NULL AND (c.no_effect_event IS NULL OR (c.operation IS NOT NULL AND c.stands))),
 fits(n,minor) AS (SELECT 0::bigint,0::numeric UNION SELECT p.n,fits.minor+x.part FROM fits JOIN p ON p.n = fits.n+1 CROSS JOIN LATERAL (VALUES (0::numeric),(p.minor::numeric)) x(part) CROSS JOIN s CROSS JOIN k
   WHERE fits.minor+x.part <= s.shown-k.minor)
 SELECT (s.shown-x.pending)::bigint,x.pending::bigint FROM s CROSS JOIN (SELECT max(fits.minor) AS pending FROM fits) x;
END;
$$;
CREATE FUNCTION public.trail_fare_direct(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT x.direct FROM public.trail_fare_shown($1) x);
END;
$$;

-- The most that can still go back. A refund that is booked counts from then on, also when the report does not show it, unless the processor took one back since.
CREATE FUNCTION public.trail_fare_left(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT coalesce((SELECT greatest(o.captured-public.trail_fare_gone($1)-CASE WHEN public.trail_fare_fell($1) THEN 0
   ELSE greatest((SELECT coalesce(sum(m.minor),0) FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund')-o.refunded,0) END,0) FROM public.trail_fare_report($1) o),0)::bigint);
END;
$$;

-- Every refund that was granted and every credit of the carrier that is held: how it stands, and what still has to go back for it.
-- What has to go back is worked out for each amount of the carrier's money by itself. Such an amount is one credit with all that an operator called the same
-- (`same_as`), and the one that the others are said to be the same as gives its size (`stands_for`). `owes` is on that one only. Off it goes what went back FOR that money and nothing else:
-- its refunds that went through or are on their way, what was sent by hand for one of them, and what an operator said was the money that went back without a name.
--   done                  it went through. `undone`: it did, and the processor took that back, or a part of it
--   asked                 the processor has not answered yet
--   accepted              it has, and did not say how it ended. `accepted_after_close`: when an operator had closed the case already
--   refused               the processor refused it for good, or it failed later
--   ended                 it had no answer when an operator closed the case, and is not sent any more
--   replaced              an operator said that it is the same money as another one. Not one that the processor has or finished: that stays what it is
--   held                  the carrier credited it after an operator closed the case or said something about the money, after the processor returned money by itself, while another one was held, or
--                         for more than is left. An operator has to say what it is
--   offered               nothing was sent by hand for it, and the payer can take it
--   short                 the payer cannot take it: a part of it went back, too little is left of the charge, the payer's bank took money, a refund that was given up is on its
--                         way after all, or the carrier states another one now, and only that one is offered (`past`). What it owes goes back by hand
--   by_hand               it was sent by hand. `covered`: it went back, or is on its way, as another refund that is the same money
-- `asks`: an operator has to say something first, and until then nobody sends it and nobody can take it. A link counts only while the carrier states the same amounts, and that
-- nothing was sent for a credit only while its amount stands and until the case is closed again.
--             One that the payer could take at once (`open` in held_credits) is not among these: nothing went wrong with it, and nobody has to do anything. That it is owed says trail_fare_unclaimed.
--             It is among these once the payer's bank took money: then its payer can never take it, and the bank's money can be a part of it
--   changed   the carrier changed an amount since an operator said that two are the same money, whatever was sent for either of them since. It is asked about both, until somebody says it again for the
--             amounts that there are now, says that one of them is money of its own, or corrects the old entry
--   back      money went back without a name since somebody last spoke about this one: the payer's bank took it, or the processor refunded it by itself. It may be this money. What somebody
--             said about such money ends when the processor takes that back (trail_fare_known)
--   new       the carrier credited it, and nobody has said yet what it is
-- `over`: more went back for it than it is. `doubt`: another one came later, and nobody has said yet whether that is the same money.
-- `guess`: the processor took a refund back and did not say which, and it may have been another one (trail_fare_fallen). `since`: when the carrier stated it, or when it was asked for, if that is not known.
CREATE FUNCTION public.trail_fare_refunds(instruction_id uuid) RETURNS TABLE (credit text, minor bigint, state text, late boolean, since timestamptz, sent bigint,
 same_as text, stands_for text, owes bigint, over bigint, asks text, doubt boolean, guess boolean)
ROWS 8 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 WITH RECURSIVE g AS MATERIALIZED (SELECT i.held_credits,i.case_closed_at FROM public.trail_fare_instructions i WHERE i.id = $1),
 e AS MATERIALIZED (SELECT x.*,n.direct FROM public.trail_fare_outside_returns x JOIN public.trail_fare_known($1) n ON n.entry = x.id),
 f AS MATERIALIZED (SELECT x.credit,sum(x.minor) AS minor,bool_or(x.guess) AS guess FROM public.trail_fare_fallen($1) x WHERE x.credit IS NOT NULL GROUP BY x.credit),
 c AS MATERIALIZED (SELECT q.credit,q.amount_minor AS minor,(g.held_credits->q.credit->>'at')::timestamptz AS stated,coalesce((g.held_credits->q.credit->>'at')::timestamptz,q.asked_at) AS since,q.asked_at <= statement_timestamp()-interval '1 hour' AS late,
    CASE WHEN EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = q.operation AND m.minor = q.amount_minor) THEN 'done'
     WHEN q.no_effect_event IS NULL THEN CASE WHEN q.operation IS NULL THEN 'asked' ELSE 'accepted' END
     WHEN q.no_effect_event LIKE 'closed:%' THEN CASE WHEN q.operation IS NULL THEN 'ended' ELSE 'accepted_after_close' END ELSE 'refused' END AS request,false AS past
   FROM public.trail_fare_credit_requests q CROSS JOIN g WHERE q.instruction = $1
  UNION ALL
  SELECT x.key,(x.value->>'amount_minor')::bigint,(x.value->>'at')::timestamptz,(x.value->>'at')::timestamptz,false,NULL,coalesce((x.value->>'past')::boolean,false) FROM g CROSS JOIN LATERAL jsonb_each(g.held_credits) x
   WHERE (NOT x.value ? 'open' OR (SELECT b.returned > 0 FROM public.trail_fare_bank($1) b)) AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction = $1 AND q.credit = x.key)),
 -- What somebody last said that it is the same as.
 l AS MATERIALIZED (SELECT DISTINCT ON (e.credit) e.credit,e.same_as,coalesce(e.recorded_at >= greatest(c.stated,d.stated),true) AS counts
  FROM e JOIN c ON c.credit = e.credit JOIN c d ON d.credit = e.same_as ORDER BY e.credit,e.recorded_at DESC,e.id),
 t(credit,root) AS (SELECT c.credit,c.credit FROM c WHERE NOT EXISTS (SELECT FROM l WHERE l.credit = c.credit AND l.counts)
  UNION SELECT l.credit,t.root FROM t JOIN l ON l.same_as = t.credit AND l.counts),
 -- Two that somebody called the same before an amount changed, and nobody has said since what they are.
 v AS MATERIALIZED (SELECT a.root AS one,b.root AS two FROM e JOIN c ON c.credit = e.credit JOIN c d ON d.credit = e.same_as JOIN t a ON a.credit = e.credit JOIN t b ON b.credit = e.same_as
  WHERE a.root <> b.root AND e.recorded_at < greatest(c.stated,d.stated)
   AND NOT EXISTS (SELECT FROM e f JOIN t ON t.credit = f.credit WHERE f.answer = 'nothing' AND t.root IN (a.root,b.root) AND f.recorded_at >= greatest(c.stated,d.stated))),
 s AS MATERIALIZED (SELECT coalesce(o.captured,0) AS captured,coalesce(o.refunded,0) AS refunded,b.returned AS bank,x.direct,x.pending,
   (SELECT coalesce(sum(m.minor),0) FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund') AS booked,(SELECT coalesce(sum(c.minor),0) FROM c WHERE c.request IN ('asked','accepted')) AS way
  FROM public.trail_fare_report($1) o CROSS JOIN public.trail_fare_bank($1) b CROSS JOIN public.trail_fare_shown($1) x),
 w AS MATERIALIZED (SELECT c.*,coalesce(t.root,c.credit) AS root,(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.credit = c.credit) AS sent,
   CASE WHEN c.request = 'done' THEN coalesce(f.minor,0) ELSE 0 END AS undone,coalesce(f.guess,false) AS guess
  FROM c LEFT JOIN t ON t.credit = c.credit LEFT JOIN f ON f.credit = c.credit),
 -- What went back without a name, for what an operator said that it was. In the order in which they said it, as far as it goes. What the processor took back since is no part of it, and what it returned
 -- after that is other money, about which nobody has said anything.
 k AS MATERIALIZED (SELECT x.credit,sum(least(x.covers,greatest(s.bank+s.direct+x.loose-x.earlier,0))) AS covers
  FROM (SELECT y.*,coalesce(sum(y.covers) OVER (ORDER BY y.recorded_at,y.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS earlier FROM (SELECT e.credit,e.recorded_at,e.id,l.loose,least(e.covers_minor,e.bank_minor+e.direct+l.loose) AS covers
    FROM e CROSS JOIN (SELECT coalesce(sum(e.amount_minor) FILTER (WHERE e.credit IS NULL),0) AS loose FROM e) l) y) x CROSS JOIN s GROUP BY x.credit),
 -- What was known to have gone back without a name when somebody last spoke about it. What turned out since to be a refund that had been given up here was no such money.
 h AS MATERIALIZED (SELECT w.root,max(e.bank_minor) AS bank,max(greatest(e.direct-(SELECT coalesce(sum(c.minor),0) FROM c WHERE c.credit = ANY(e.credits) AND c.request IN ('done','accepted','accepted_after_close')),0)) AS direct
  FROM e JOIN w ON w.credit = e.credit WHERE e.answer = 'nothing' OR e.covers_minor > 0 GROUP BY w.root),
 a AS MATERIALIZED (SELECT w.root,max(w.minor) FILTER (WHERE w.credit = w.root) AS minor,bool_or(w.credit = w.root AND w.request IS NULL) AS credited,max(w.since) FILTER (WHERE w.credit = w.root) AS since,
   sum(CASE WHEN w.request = 'done' THEN w.minor-w.undone ELSE 0 END+w.sent) AS back,sum(coalesce(k.covers,0)) AS covers,sum(w.sent) AS sent,
   coalesce(sum(w.minor) FILTER (WHERE w.request IN ('asked','accepted','accepted_after_close')),0) AS way FROM w LEFT JOIN k ON k.credit = w.credit GROUP BY w.root),
 n AS MATERIALIZED (SELECT a.*,greatest(a.minor-a.back-a.covers-a.way,0) AS owes FROM a),
 q AS MATERIALIZED (SELECT n.*,CASE WHEN n.owes = 0 THEN NULL WHEN EXISTS (SELECT FROM v WHERE n.root IN (v.one,v.two)) THEN 'changed' WHEN s.bank > coalesce(h.bank,0) OR s.direct > coalesce(h.direct,0) THEN 'back'
    WHEN n.credited AND n.owes = n.minor AND NOT EXISTS (SELECT FROM e JOIN c ON c.credit = e.credit WHERE e.credit = n.root AND e.answer = 'nothing' AND e.recorded_at >= greatest(c.stated,g.case_closed_at)) THEN 'new' END AS asks,
   -- What trail_fare_credit and the server ask before the payer gets it. What the report shows already of a refund that is on its way counts once.
   n.owes = n.minor AND s.bank = 0 AND n.minor+greatest(s.refunded,s.booked)+greatest(s.way-s.pending,0)+(SELECT coalesce(sum(e.amount_minor),0) FROM e) <= s.captured
    AND NOT EXISTS (SELECT FROM c WHERE c.request = 'accepted_after_close' OR (c.credit = n.root AND c.past)) AS free
  FROM n CROSS JOIN s CROSS JOIN g LEFT JOIN h ON h.root = n.root)
 SELECT w.credit,w.minor,CASE WHEN w.undone > 0 THEN 'undone' WHEN w.request IN ('done','asked','accepted','accepted_after_close') THEN w.request WHEN w.credit <> w.root THEN 'replaced'
    WHEN w.request IS NOT NULL THEN w.request WHEN q.asks IS NOT NULL THEN 'held' WHEN q.owes = 0 THEN CASE WHEN q.sent+q.covers > 0 THEN 'by_hand' ELSE 'covered' END WHEN q.free THEN 'offered' ELSE 'short' END,
  w.late,w.since,w.sent::bigint,(SELECT l.same_as FROM l WHERE l.credit = w.credit AND l.counts),w.root,CASE WHEN w.credit = w.root THEN q.owes ELSE 0 END::bigint,
  CASE WHEN w.credit = w.root THEN greatest(q.back+q.covers-q.minor,0) ELSE 0 END::bigint,CASE WHEN w.credit = w.root THEN q.asks END,
  w.credit = w.root AND q.owes > 0 AND (w.request IS NOT NULL OR (q.asks IS NULL AND NOT q.free)) AND EXISTS (SELECT FROM a later WHERE later.root <> w.root AND later.since >= w.since
   AND NOT EXISTS (SELECT FROM e JOIN w x ON x.credit = e.credit WHERE x.root = w.root AND e.answer = 'nothing' AND e.recorded_at >= later.since)),
  w.undone > 0 AND w.guess
 FROM w JOIN q ON q.root = w.root;
END;
$$;

-- What still has to go back, and how. Closing a case changes nothing about it.
--   owed      all of it together, with what is still a question: never more than what is left of the charge. Without what the payer never asked for (trail_fare_unclaimed)
--   by_hand   what an operator has to send. With what the one who closed the case said that they send, as far as that is not among it
--   offered   what the payer can take now
--   held      what is a question
--   way       refunds that the processor accepted, without saying since how they ended, as far as they do not show in its report
--   promised  what the operator who closed the case said that they send (case_sends), and that is not on record as sent. A part is for the refunds and credits that there were then, and
--             never more than what these still have to get by hand. The rest is for something that nobody credited (`other`), or not yet: a credit that comes later can be that money. So this rest goes down
--             by what that case sends for a credit that the carrier stated after they said it too, unless somebody said since that the credit is money of its own. While somebody has to say
--             what such a credit is, the rest is not asked for as well. Nor is as much of it as such a credit is, once another case sent some for it, until the case that promised it says again what it sends
--   void      what of it is not needed any more, or not certain, because the money went back in another way, the payer can take it, or a credit came that can be the same
--   loose     how much of `void` is for something that nobody credited, or not yet
CREATE FUNCTION public.trail_fare_money(instruction_id uuid) RETURNS TABLE (owed bigint, by_hand bigint, offered bigint, held bigint, way bigint, promised bigint, void bigint, other bigint, loose bigint)
ROWS 1 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 WITH r AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1)),
 g AS MATERIALIZED (SELECT i.case_sends AS sends,i.case_closed_at,i.case_closed_ref FROM public.trail_fare_instructions i WHERE i.id = $1),
 a AS MATERIALIZED (SELECT x.stands_for,coalesce(bool_or(g.sends->'for' ? x.credit),false) AS meant,sum(x.owes) AS owes,coalesce(bool_or(x.state = 'offered'),false) AS offered,max(x.asks) AS asks FROM r x CROSS JOIN g GROUP BY x.stands_for),
 -- Money of its own: somebody said so after the promise.
 o AS MATERIALIZED (SELECT DISTINCT r.stands_for FROM public.trail_fare_outside_returns x JOIN r ON r.credit = x.credit CROSS JOIN g WHERE x.instruction = $1 AND x.corrected_at IS NULL AND x.answer = 'nothing' AND x.recorded_at > (g.sends->>'at')::timestamptz),
 e AS MATERIALIZED (SELECT x.amount_minor,x.credit,r.stands_for AS root,x.case_ref = g.case_closed_ref AS theirs,coalesce(a.meant,false) AS meant,
   coalesce(r.since > coalesce((g.sends->>'at')::timestamptz,g.case_closed_at) AND NOT a.meant AND r.stands_for NOT IN (SELECT o.stands_for FROM o),false) AS later
  FROM public.trail_fare_outside_returns x CROSS JOIN g LEFT JOIN r ON r.credit = x.credit LEFT JOIN a ON a.stands_for = r.stands_for
  WHERE x.instruction = $1 AND x.corrected_at IS NULL AND x.recorded_at >= g.case_closed_at),
 p AS MATERIALIZED (SELECT greatest(coalesce((g.sends->>'minor')::bigint,0)-(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.meant),0) AS named,
   greatest(coalesce((g.sends->>'other')::bigint,0)-(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.credit IS NULL OR (e.theirs AND e.later)),0) AS other,
   (SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.later AND NOT e.theirs)+(SELECT coalesce(sum(a.owes),0) FROM a WHERE a.stands_for IN (SELECT e.root FROM e WHERE e.later AND NOT e.theirs)) AS unsure,(SELECT coalesce(sum(a.owes),0) FROM a WHERE a.asks IS NOT NULL AND NOT a.meant) AS later,
   (SELECT b.returned FROM public.trail_fare_bank($1) b)+public.trail_fare_direct($1) <= greatest(coalesce((g.sends->>'loose')::bigint,0)
     -(SELECT coalesce(sum(f.minor),0) FROM public.trail_fare_fallen($1) f WHERE f.credit IS NULL AND f.at > (g.sends->>'report')::timestamptz),0) AS certain FROM g),
 -- One on its way can show in the processor's report before its own message comes.
 y AS MATERIALIZED (SELECT coalesce(sum(r.minor) FILTER (WHERE r.state IN ('asked','accepted','accepted_after_close')),0) AS way,
   coalesce(sum(r.minor) FILTER (WHERE r.state = 'accepted_after_close' OR (r.state = 'accepted' AND r.late)),0) AS late,
   (SELECT x.pending FROM public.trail_fare_shown($1) x) AS shown FROM r),
 s AS MATERIALIZED (SELECT greatest(public.trail_fare_left($1)-greatest(y.way-y.shown,0),0) AS room,greatest(y.late-y.shown,0) AS way,
   coalesce(sum(a.owes),0) AS owes,coalesce(sum(a.owes) FILTER (WHERE a.offered),0) AS offered,coalesce(sum(a.owes) FILTER (WHERE a.asks IS NOT NULL),0) AS held,
   coalesce(sum(a.owes) FILTER (WHERE a.asks IS NULL AND NOT a.offered),0) AS rest,coalesce(sum(a.owes) FILTER (WHERE a.meant AND a.asks IS NULL AND NOT a.offered),0) AS meant,
   coalesce(sum(a.owes) FILTER (WHERE a.meant AND NOT a.offered AND (a.asks IS NULL OR a.asks = 'new')),0) AS most FROM y LEFT JOIN a ON true GROUP BY y.way,y.late,y.shown),
 z AS MATERIALIZED (SELECT s.*,p.other,p.later,least(p.named,s.most) AS sure,CASE WHEN p.certain AND p.later = 0 THEN greatest(p.other-p.unsure,0) ELSE 0 END AS free,p.named FROM s CROSS JOIN p)
 SELECT (least(z.owes+greatest(z.other-z.later,0),z.room)+z.way)::bigint,greatest(least(z.rest+greatest(z.sure-z.meant,0)+z.free,z.room-least(z.offered,z.room)),0)::bigint,least(z.offered,z.room)::bigint,least(z.held,z.room)::bigint,
  z.way::bigint,(z.sure+z.free)::bigint,(z.named-z.sure+z.other-z.free)::bigint,z.other::bigint,(z.other-z.free)::bigint FROM z;
END;
$$;

-- What the operator who closes a case says that they send (case_sends): `for` these refunds and credits, `minor` of it, and `other` for something that nobody credited. `loose`: how much had gone back
-- without a name by then. `at`: when they said it. A refund that ended with the case is among the first ones, also when the report shows it already and somebody has to say whether it is that money: then nobody sends it
-- before that. What was recorded since the case was closed is added, because it is taken off again when it is read, unless it was wrong. `takes`: what the payer could take until the case was closed.
-- That is money of its own, so what this operator says is not for it, although closing makes it a question again. `report`: the processor's last report by then.
CREATE FUNCTION public.trail_fare_sends(instruction_id uuid, minor bigint, closed_at timestamptz, takes text[] DEFAULT '{}') RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH r AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1)),
 e AS MATERIALIZED (SELECT x.amount_minor,x.credit FROM public.trail_fare_outside_returns x WHERE x.instruction = $1 AND x.corrected_at IS NULL AND x.recorded_at >= $3 AND x.amount_minor > 0),
 n AS (SELECT coalesce(sum(r.owes),0) AS due FROM r WHERE r.state <> 'offered' AND r.credit <> ALL($4))
 SELECT jsonb_build_object('for',(SELECT coalesce(jsonb_agg(r.credit ORDER BY r.credit),'[]') FROM r WHERE r.stands_for IN (SELECT x.stands_for FROM r x WHERE (x.owes > 0 AND x.state <> 'offered' AND x.credit <> ALL($4)) OR x.credit IN (SELECT e.credit FROM e))),
  'minor',least($2,n.due)+(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.credit IS NOT NULL),'other',greatest($2-n.due,0)+(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.credit IS NULL),
  'at',clock_timestamp(),'loose',(SELECT b.returned FROM public.trail_fare_bank($1) b)+public.trail_fare_direct($1),'report',(SELECT o.provider_time FROM public.trail_fare_report($1) o)) FROM n;
$$;

-- What the payer can take and never asked for (`open` in held_credits). The owner decided on 23 December 2026 that it goes back all the same, so it is owed until then, and stops the deletion of the
-- account. Nobody has to do anything about it: it is no question, and nothing for an operator to send. So trail_fare_money does not have it, and it puts no payment on the operators' list.
-- Once the payer's bank took money it is a question, and there. Never more than what is left beside everything else that has to go back or is on its way.
CREATE FUNCTION public.trail_fare_unclaimed(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
DECLARE unasked bigint;
BEGIN
 SELECT coalesce(sum((x.value->>'amount_minor')::bigint),0) INTO unasked FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x
  WHERE g.id = $1 AND x.value ? 'open' AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction = $1 AND q.credit = x.key);
 IF unasked = 0 OR (SELECT b.returned > 0 FROM public.trail_fare_bank($1) b) THEN RETURN 0; END IF;
 RETURN (
 SELECT greatest(least(unasked,public.trail_fare_left($1)-greatest(w.way-x.pending,0)-(m.owed-m.way)),0)::bigint FROM public.trail_fare_money($1) m CROSS JOIN public.trail_fare_shown($1) x
  CROSS JOIN (SELECT coalesce(sum(r.minor),0) AS way FROM public.trail_fare_refunds($1) r WHERE r.state IN ('asked','accepted','accepted_after_close')) w);
END;
$$;

-- What still has to go back to the payer, in whatever way, also what they never asked for. 4411 asks this before an account is deleted. Nothing, where nobody ever asked for a refund, credited anything
-- late or said that they send something.
CREATE FUNCTION public.trail_fare_return_owed(instruction_id uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT CASE WHEN EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = $1) OR EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND (g.held_credits <> '{}' OR g.case_sends IS NOT NULL))
  THEN coalesce((SELECT m.owed FROM public.trail_fare_money($1) m),0)+public.trail_fare_unclaimed($1) ELSE 0 END::bigint);
END;
$$;

-- A payment that was captured and whose money all went back.
-- `asked`: what may still be on its way counts as well: a refund without an outcome, and what is owed for one whose case an operator closed or that was taken back. Closing says nothing about
-- how the money goes back, so the operator may have sent it. So does what that operator said they send, also when it is not needed any more.
CREATE FUNCTION public.trail_fare_returned(instruction_id uuid, asked boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT coalesce((SELECT o.captured > 0 AND CASE WHEN o.captured <= public.trail_fare_gone($1) THEN true WHEN NOT $2 THEN false ELSE o.captured <= public.trail_fare_gone($1)
    + (SELECT greatest(coalesce(sum(r.minor) FILTER (WHERE r.state IN ('asked','accepted','accepted_after_close')),0)-(SELECT x.pending FROM public.trail_fare_shown($1) x),0)
      + greatest(coalesce(sum(r.owes) FILTER (WHERE EXISTS (SELECT FROM public.trail_fare_refunds($1) x LEFT JOIN public.trail_fare_credit_requests c ON c.instruction = $1 AND c.credit = x.credit
         WHERE x.stands_for = r.credit AND (c.closed_ref IS NOT NULL OR x.state = 'undone'))),0),(SELECT m.promised+m.void FROM public.trail_fare_money($1) m)) FROM public.trail_fare_refunds($1) r) END
  FROM public.trail_fare_report($1) o),false));
END;
$$;

-- Whether money went back for this refund or credit, or for one that was ever said to be the same, also before the carrier changed an amount.
CREATE FUNCTION public.trail_fare_sent_for(instruction_id uuid, credit text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH RECURSIVE e AS MATERIALIZED (SELECT * FROM public.trail_fare_outside_returns x WHERE x.instruction = $1 AND x.corrected_at IS NULL),
 same(credit) AS (SELECT $2 UNION SELECT CASE WHEN e.credit = same.credit THEN e.same_as ELSE e.credit END FROM same JOIN e ON e.same_as IS NOT NULL AND same.credit IN (e.credit,e.same_as))
 SELECT EXISTS (SELECT FROM same JOIN e ON e.credit = same.credit AND (e.amount_minor > 0 OR e.covers_minor > 0)) OR EXISTS (SELECT FROM same JOIN public.trail_fare_refunds($1) r ON r.credit = same.credit AND r.state = 'done');
$$;

-- A refund that was asked for within the hour, or sent again within ten minutes, and that has no outcome: it may be on its way.
CREATE FUNCTION public.trail_fare_refund_underway(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = $1 AND c.no_effect_event IS NULL
  AND (c.asked_at > statement_timestamp()-interval '1 hour' OR (c.operation IS NULL AND c.tried_at > statement_timestamp()-interval '10 minutes'))
  AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor)));
END;
$$;

-- Somebody else's payment for the same fare has ended for good, or all of its money went back, so nobody
-- can complete its booking any more. Found by the booking, which has an index: a fare of a quote has one.
CREATE FUNCTION public.trail_fare_share_ended(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b JOIN public.trail_fare_instructions g ON g.issuer = b.issuer AND g.booking = b.booking
  WHERE b.quote_id = $2 AND b.line_index = $3 AND g.payer <> $1 AND (public.trail_fare_payment_ended(g.id) OR public.trail_fare_returned(g.id))));
END;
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
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND (g.carrier_until <> g.valid_until
  OR g.carrier_terms <> jsonb_build_array(g.issuer,g.booking,g.native_receipt,g.material->'settlement'))));
END;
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
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT CASE WHEN bool_or(NOT x.settled) THEN 'pending' WHEN bool_or(x.settled) THEN 'taken' END
 FROM (SELECT public.trail_fare_settled(g.id) AS settled FROM public.trail_fare_instructions g
  WHERE (g.payer = $1 OR g.trip_id = ($3->>'trip')::uuid) AND g.claimed_at IS NOT NULL
   AND (g.quote_id <> $2 OR ($3->'departs' = 'null' AND g.line_index <> ($3->>'line')::integer))
   AND public.trail_fare_same_activity(g.activity,$3,g.payer = $1)
   AND (g.capture_claimed_at IS NOT NULL OR public.trail_fare_settled(g.id))
   AND NOT public.trail_fare_payment_ended(g.id) AND NOT public.trail_fare_returned(g.id)) x);
END;
$$;

-- The trip, the review or its terms have ended for this payer, the carrier cancelled the booking or confirms
-- other terms, or somebody else's part of the fare has ended, so the payment cannot be taken any more. One
-- that only waits for somebody else's ('share_unsettled') is not over. Sharing limits again ends the terms
-- as well: the review's generation only goes up, and a booking is bound to the one it was made for
-- (binding->>4).
CREATE FUNCTION public.trail_fare_over(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT NOT EXISTS (SELECT FROM public.trail_fare_instructions g
  JOIN public.trips t ON t.id = g.trip_id AND t.status::text IN ('draft','planning','upcoming','active')
  JOIN public.trail_itinerary_requests r ON r.id = g.request_id AND r.active
  JOIN public.trail_itinerary_quotes q ON q.id = g.quote_id AND q.current
  JOIN public.trail_itinerary_versions v ON v.id = g.version_id AND v.current
  JOIN public.trail_fare_bookings b ON b.issuer = g.issuer AND b.booking = g.booking AND b.cancellation_receipt IS NULL
   AND b.binding->>4 = v.generation::text
  WHERE g.id = $1 AND g.valid_until > extract(epoch FROM statement_timestamp())
   AND NOT public.trail_fare_share_ended(g.payer,g.quote_id,g.line_index) AND NOT public.trail_fare_terms_changed(g.id) AND EXISTS (SELECT FROM public.trip_members m
   WHERE m.trip_id = g.trip_id AND m.user_id = g.payer AND m.role::text IN ('owner','member'))));
END;
$$;

-- How one payment stands for the others of its fare. 'taken': its money was taken and did not all go back.
-- 'held': by its last report all of it is on hold, it may still be taken, and nothing stands in its way.
CREATE FUNCTION public.trail_fare_share(instruction_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT CASE WHEN EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.captured > 0)
   THEN CASE WHEN NOT public.trail_fare_returned(g.id) THEN 'taken' END
  WHEN g.withdrawn_at IS NULL AND (SELECT o.state = 'requires_capture' AND o.capturable = (g.material->>'amount_minor')::bigint FROM public.trail_fare_observations o
    WHERE o.instruction = g.id ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1)
   AND NOT public.trail_fare_over(g.id) AND public.trail_fare_earlier(g.payer,g.quote_id,g.activity) IS NULL THEN 'held' END
 FROM public.trail_fare_instructions g WHERE g.id = $1);
END;
$$;

-- Somebody's share of the fare is neither on hold nor paid, so nobody is charged for it. `payer_id` leaves out
-- that payer's own share; null asks about every one. Who has a share is what the carrier billed.
CREATE FUNCTION public.trail_fare_share_waiting(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
  WHERE b.quote_id = $2 AND b.line_index = $3 AND s.value::numeric > 0 AND s.key::uuid IS DISTINCT FROM $1
   AND NOT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.issuer = b.issuer AND g.booking = b.booking AND g.payer = s.key::uuid
    AND public.trail_fare_share(g.id) IS NOT NULL)));
END;
$$;

-- This payment was taken, and somebody else's share of the fare cannot follow any more. Not while that one may
-- still be taken. It stops when the other share is paid after all, or when this money went back in full.
CREATE FUNCTION public.trail_fare_others_unpaid(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_bookings b ON b.issuer = g.issuer AND b.booking = g.booking
   CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
   LEFT JOIN public.trail_fare_instructions h ON h.issuer = b.issuer AND h.booking = b.booking AND h.payer = s.key::uuid
  WHERE g.id = $1 AND s.value::numeric > 0 AND s.key::uuid <> g.payer AND public.trail_fare_share(g.id) = 'taken'
   AND CASE WHEN h.id IS NULL THEN public.trail_fare_over(g.id)
    WHEN public.trail_fare_share(h.id) = 'taken' OR (h.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(h.id)) THEN false
    ELSE public.trail_fare_payment_ended(h.id) OR public.trail_fare_returned(h.id) OR public.trail_fare_over(h.id)
     OR coalesce(public.trail_fare_earlier(h.payer,h.quote_id,h.activity) = 'taken',false) END));
END;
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
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON h.issuer = g.issuer AND h.booking = g.booking AND h.payer <> g.payer
  WHERE g.id = $1 AND public.trail_fare_share(g.id) = 'taken' AND public.trail_fare_paused(h.id)));
END;
$$;

-- A permission for the same activity, from other fares, waits for this payment: this payer's own, or anybody's on
-- the trip. It still counts after its time passed or its hold ended, because this payment has to be settled all the
-- same. Not when its payer gave it up, nor when its review was replaced before this payment was started. An operator
-- who closed the case hears of it again when there is a permission from after that.
CREATE FUNCTION public.trail_fare_blocks_new(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON (h.payer = g.payer OR h.trip_id = g.trip_id)
   AND (h.quote_id <> g.quote_id OR (g.activity->'departs' = 'null' AND h.line_index <> g.line_index))
   AND public.trail_fare_same_activity(g.activity,h.activity,h.payer = g.payer)
  WHERE g.id = $1 AND (public.trail_fare_share(g.id) = 'taken' OR (g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id)))
   AND (h.withdrawn_at IS NULL OR h.operator_canceled_at IS NOT NULL) AND h.capture_claimed_at IS NULL
   AND NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = h.id AND o.captured > 0)
   AND (g.case_closed_at IS NULL OR h.created_at > g.case_closed_at)
   AND (h.created_at > g.capture_claimed_at OR EXISTS (SELECT FROM public.trail_itinerary_requests r JOIN public.trail_itinerary_quotes q ON q.request = r.id AND q.current
     JOIN public.trail_itinerary_versions v ON v.quote = q.id AND v.current WHERE r.id = h.request_id AND r.active AND v.id = h.version_id))));
END;
$$;

-- What an operator has to settle about a payment that was taken, by itself. 'others_unpaid': as above.
--   refunds_refused      the processor refused these for good, or they failed later or were taken back, and an operator has to send money by hand (trail_fare_money).
--                        Not one that ended because an operator closed the case: that is settled, until the processor says it failed
--   refunds_ended        these had no answer, and an operator recorded money for them, which ended them, but not for all of it. Only while no case was ever closed: after that any case can take it over
--   refunds_unanswered   asked for more than an hour ago, and the processor never answered. 'refunds_accepted': it did, and did not say since how it
--                        ended. 'refunds_after_close': it took one up although an operator had closed the case
--   credits_held         an operator has to say something about these first (`asks` in trail_fare_refunds). 'credits_short': what is owed for them has to go back by hand
--   credits_changed      the carrier states another amount now for a refund that was asked for already. It must never do that, so somebody has to ask the carrier
--   promise_void         an operator said that they send money, and it is not needed any more, or not certain: it went back in another way, the payer can take it, or a credit came that can be the same
--   returned_twice       more went back for these than they are. 'returned_over': more went back than was taken, with these entries. 'bank_after_return' and 'refund_after_return':
--                        the payer's bank took money, or the processor refunded some that nobody asked for here, after an operator had recorded some
--   returns_corrected    more had been recorded as gone back than has, because these entries were wrong. Somebody else may have paid in the meantime
--   refund_undone        the processor took back money that it had refunded and that nobody asked for here (trail_fare_fallen): each such refund, until as much was sent by hand for nothing in particular, or refunded in
--                        the same way, after that. Not what somebody had said was the money for a refund: that is owed again. `minor` and `at`: all of it, and the last time, so that one more is another case
-- returns_corrected not while that money is owed anyway. Both end once nothing is left that can go back. Empty: nothing.
CREATE FUNCTION public.trail_fare_to_settle(instruction_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 WITH r AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1)), m AS MATERIALIZED (SELECT * FROM public.trail_fare_money($1)),
 e AS MATERIALIZED (SELECT x.*,n.direct AS known FROM public.trail_fare_outside_returns x LEFT JOIN public.trail_fare_known($1) n ON n.entry = x.id WHERE x.instruction = $1),
 s AS MATERIALIZED (SELECT o.captured,o.refunded,public.trail_fare_gone($1) AS gone,(SELECT b.returned FROM public.trail_fare_bank($1) b) AS bank,public.trail_fare_direct($1) AS direct,
   (SELECT coalesce(sum(x.minor),0) FROM public.trail_posted_fare_movements x WHERE x.instruction = $1 AND x.kind = 'refund') AS booked,
   (SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.corrected_at IS NULL) AS sent FROM public.trail_fare_report($1) o),
 f AS MATERIALIZED (SELECT x.minor,x.at,x.rest FROM public.trail_fare_fallen($1) x WHERE x.credit IS NULL),
 -- What an operator had said that it was, by the entry: how much still counted before the refund at `at` was taken back, and how much does now.
 y AS MATERIALIZED (SELECT f.at,e.id,least(e.covers_minor,e.bank_minor+l.loose+greatest(e.direct_minor-(SELECT coalesce(sum(b.minor),0) FROM f b WHERE b.at > coalesce(e.report_at,'-infinity') AND b.at < f.at),0)) AS before,
   least(e.covers_minor,e.bank_minor+l.loose+e.known) AS now FROM (SELECT DISTINCT f.at FROM f) f CROSS JOIN e CROSS JOIN (SELECT coalesce(sum(e.amount_minor) FILTER (WHERE e.credit IS NULL AND e.corrected_at IS NULL),0) AS loose FROM e) l
  WHERE e.corrected_at IS NULL AND e.covers_minor > 0),
 -- From each of these refunds on: what was taken back, without what is owed again, what was sent by hand for nothing in particular, and what was refunded in the same way since and is not spoken for.
 lost AS MATERIALIZED (SELECT coalesce(max((SELECT sum(b.minor) FROM f b WHERE b.at >= f.at)-(SELECT coalesce(sum(y.before-y.now),0) FROM y WHERE y.at = f.at)
   -(SELECT coalesce(sum(e.amount_minor),0) FROM e WHERE e.corrected_at IS NULL AND e.credit IS NULL AND e.report_at >= f.at)-greatest(s.direct-f.rest-(SELECT coalesce(sum(y.now),0) FROM y WHERE y.at = f.at),0)),0) AS minor FROM f CROSS JOIN s),
 g AS MATERIALIZED (SELECT i.case_closed_at,i.case_closed_ref,i.held_credits FROM public.trail_fare_instructions i WHERE i.id = $1)
 SELECT jsonb_strip_nulls(jsonb_build_object('others_unpaid',CASE WHEN public.trail_fare_others_unpaid($1) THEN true END,
  'refunds_refused',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r,m WHERE r.state IN ('refused','undone') AND r.owes > 0 AND r.asks IS NULL AND m.by_hand > 0),
  'refunds_unanswered',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r WHERE r.state = 'asked' AND r.late),
  -- An entry can end a refund that had no answer. As long as nobody has closed a case, nobody could say either that they send the rest.
  'refunds_ended',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r,m,g WHERE r.state = 'ended' AND r.owes > 0 AND r.asks IS NULL AND m.by_hand > 0 AND g.case_closed_at IS NULL),
  'refunds_accepted',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r WHERE r.state = 'accepted' AND r.late),
  'refunds_after_close',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r WHERE r.state = 'accepted_after_close'),
  'credits_held',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r,m WHERE r.asks IS NOT NULL AND m.owed > 0),
  'credits_short',(SELECT jsonb_agg(r.credit ORDER BY r.credit) FROM r,m WHERE r.state = 'short' AND m.by_hand > 0),
  -- A credit does not change once it is stated. Nothing goes back for the difference by itself.
  'credits_changed',(SELECT jsonb_object_agg(x.key,x.value->'now') FROM g CROSS JOIN LATERAL jsonb_each(g.held_credits) x JOIN public.trail_fare_credit_requests c ON c.instruction = $1 AND c.credit = x.key WHERE (x.value->>'now')::bigint <> c.amount_minor),
  'promise_void',(SELECT jsonb_build_object('case',g.case_closed_ref,'minor',m.void) FROM m,g WHERE m.void > 0),
  'returned_twice',(SELECT jsonb_agg(jsonb_build_object('credit',r.credit,'over',r.over) ORDER BY r.credit) FROM r WHERE r.over > 0),
  'returned_over',(SELECT jsonb_agg(e.id ORDER BY e.id) FROM e,s WHERE e.answer = 'sent' AND e.corrected_at IS NULL AND greatest(s.refunded,s.booked) + s.sent + s.bank > s.captured),
  'bank_after_return',(SELECT max(s.bank) FROM e,s WHERE e.answer = 'sent' AND e.corrected_at IS NULL AND s.bank > e.bank_minor),
  'refund_after_return',(SELECT max(s.direct) FROM e,s WHERE e.answer = 'sent' AND e.corrected_at IS NULL AND s.direct > e.known),
  'returns_corrected',(SELECT jsonb_agg(e.id ORDER BY e.id) FROM e,s,m WHERE e.answer = 'sent' AND e.corrected_at IS NOT NULL
    AND (SELECT max(x.back_minor) FROM e x WHERE x.answer = 'sent') - s.gone > m.owed),
  'refund_undone',(SELECT jsonb_build_object('at',extract(epoch FROM max(f.at)),'minor',sum(f.minor)) FROM f HAVING (SELECT lost.minor FROM lost) > 0 AND public.trail_fare_left($1) > 0))));
END;
$$;

-- This payment was taken and cannot stay as it is, and no operator has closed the case for that. What is paused cannot be closed.
-- What has to be settled costs the most to work out, and the operators' list asks for every payment that was ever taken. Where none of these is there, it is nothing.
CREATE FUNCTION public.trail_fare_open_case(instruction_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND public.trail_fare_settled(g.id)
  AND (public.trail_fare_others_withdrawing(g.id) OR ((g.held_credits <> '{}' OR g.case_sends IS NOT NULL OR EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = g.id)
    OR EXISTS (SELECT FROM public.trail_fare_outside_returns e WHERE e.instruction = g.id) OR EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.refunded > 0)
    OR public.trail_fare_others_unpaid(g.id)) AND NOT coalesce(g.case_closed_for,'{}') @> public.trail_fare_to_settle(g.id)) OR public.trail_fare_blocks_new(g.id))));
END;
$$;

-- What an operator saw when they looked at the case, with what went back and what has to. Closing it is refused when this is not the same any more.
CREATE FUNCTION public.trail_fare_case_seen(instruction_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 SELECT encode(sha256(convert_to(jsonb_build_array(public.trail_fare_to_settle($1),public.trail_fare_blocks_new($1),public.trail_fare_gone($1),public.trail_fare_left($1),
  (SELECT to_jsonb(m) FROM public.trail_fare_money($1) m),(SELECT b.undecided FROM public.trail_fare_bank($1) b),
  (SELECT jsonb_agg(jsonb_build_array(r.credit,r.minor,r.state,r.same_as,r.asks,r.owes) ORDER BY r.credit) FROM public.trail_fare_refunds($1) r))::text,'UTF8')),'hex'));
END;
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
-- Whatever changes several payments locks them in the order of their ids, as an account deletion does (4411). Otherwise
-- the two could wait for each other.
CREATE FUNCTION public.trail_fare_pause_withdrawal(payer_id uuid, target uuid, request uuid, instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT 1 FROM public.trail_fare_instructions g WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND ($4 IS NULL OR g.id = $4) ORDER BY g.id FOR NO KEY UPDATE;
 WITH paused AS (UPDATE public.trail_fare_instructions g SET withdrawal_requested_at=coalesce(g.withdrawal_requested_at,statement_timestamp())
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND ($4 IS NULL OR g.id = $4) AND g.withdrawn_at IS NULL
   AND NOT public.trail_fare_settled(g.id) AND public.trail_fare_others_charged(g.id) RETURNING 1)
 SELECT EXISTS (SELECT FROM paused);
$$;

-- For a payment withdrawal that is being confirmed, in its transaction and under its trip lock.
CREATE FUNCTION public.trail_fare_end_permission(payer_id uuid, target uuid, request uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT 1 FROM public.trail_fare_instructions g WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 ORDER BY g.id FOR NO KEY UPDATE;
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
 UPDATE public.trail_fare_instructions i SET carrier_terms=due.terms,carrier_said_at=statement_timestamp(),carrier_until=CASE WHEN i.payer=$1 THEN coalesce(due.ends,i.carrier_until) ELSE i.carrier_until END
 FROM (SELECT g.id,said.terms,said.ends FROM public.trail_fare_instructions g, public.trail_fare_bookings b, (SELECT CASE WHEN $2?'other_terms' THEN '[]' ELSE jsonb_build_array($2->'issuer',$2->'booking',$2->'receipt',$2->'settlement') END AS terms,
   CASE WHEN NOT $2?'other_terms' THEN ($2->>'until')::bigint END AS ends) said
  WHERE b.quote_id=($2->>'quote')::uuid AND b.line_index=($2->>'line')::integer AND g.issuer=b.issuer AND g.booking=b.booking
   AND (g.carrier_terms IS DISTINCT FROM said.terms OR (g.payer=$1 AND said.ends IS DISTINCT FROM g.carrier_until)
    OR g.carrier_said_at IS NULL OR g.carrier_said_at<statement_timestamp()-interval '1 minute')
  ORDER BY g.id FOR NO KEY UPDATE OF g) due
 WHERE i.id=due.id;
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
    'returned_outside_minor',public.trail_fare_returned_outside((x.row->>'id')::uuid),
    'share_ended',public.trail_fare_share_ended(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'share_unsettled',public.trail_fare_share_unsettled(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'share_waiting',public.trail_fare_share_waiting(actor,(x.row->>'quote')::uuid,(x.row->>'line')::integer),
    'others_unpaid',public.trail_fare_others_unpaid((x.row->>'id')::uuid),
    'withdrawal_paused',public.trail_fare_paused((x.row->>'id')::uuid),
    'earlier_payment',(SELECT public.trail_fare_earlier(g.payer,g.quote_id,g.activity) FROM public.trail_fare_instructions g WHERE g.id=(x.row->>'id')::uuid),
    'terms_changed',public.trail_fare_terms_changed((x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
   INTO result FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
 ELSIF op='budget' AND result?'instructions' THEN
  -- What was sent back by hand is not spent any more. The claim compares this answer, so an entry in between is noticed.
  SELECT jsonb_set(result,'{instructions}',coalesce(jsonb_agg(x.row||jsonb_build_object('returned_outside_minor',public.trail_fare_returned_outside((x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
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
-- `not_made`: the processor has no refund for this request, and `seen` are all those that it has for this payment and that stand, as [{"refund","request","minor"}]. If it returned money that nobody asked for here,
-- somebody may have sent the refund there by themselves. If that is still a question (trail_fare_refunds), or nothing is owed for it any more, the request ends here and is not sent again.
-- What explains that money is only what the processor has: another request that it does not have either is no explanation, or two of them would each be sent because of the other one.
-- Otherwise false: that money is spoken for, and this refund can be sent. An error, and nothing is sent or changed: another worker was faster, the bank disputes the charge, `seen` is missing (a server from before
-- this also sends after false), or the processor has more that nobody asked for here than its report lets us see (trail_fare_direct), because that could just as well be a refund of ours that is on its way. Then its message has to come first.
CREATE FUNCTION public.trail_fare_credit_refused(instruction_id uuid, command text, reason text, seen jsonb DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE asked public.trail_fare_credit_requests; aside text[]; send boolean;
BEGIN
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=instruction_id FOR UPDATE;
 SELECT * INTO asked FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.command_key=command FOR UPDATE;
 IF reason='not_made' THEN
  IF NOT FOUND OR asked.operation IS NOT NULL OR jsonb_typeof(seen) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'trail_fare_refund_search_stale'; END IF;
  IF asked.no_effect_event IS NOT NULL THEN RETURN true; END IF;
  aside:=ARRAY(SELECT c.credit FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.operation IS NULL AND c.no_effect_event IS NULL
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(seen) x WHERE x->>'request'=c.command_key));
  IF asked.credit<>ALL(aside) THEN RAISE EXCEPTION 'trail_fare_refund_search_stale'; END IF;
  UPDATE public.trail_fare_credit_requests c SET no_effect_event='closed:not_made' WHERE c.instruction=instruction_id AND c.credit=ANY(aside);
  IF (SELECT coalesce(sum(coalesce((x->>'minor')::numeric,'infinity')),0) FROM jsonb_array_elements(seen) x WHERE NOT EXISTS(SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id
    AND (c.command_key=x->>'request' OR c.operation=x->>'refund')))>public.trail_fare_direct(instruction_id) THEN RAISE EXCEPTION 'trail_fare_refund_message_awaited'; END IF;
  send:=EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r JOIN public.trail_fare_refunds(instruction_id) x ON x.credit=r.stands_for WHERE r.credit=asked.credit AND x.owes>0 AND x.asks IS NULL);
  UPDATE public.trail_fare_credit_requests c SET no_effect_event=NULL WHERE c.instruction=instruction_id AND c.credit=ANY(aside) AND (send OR c.credit<>asked.credit);
  IF send AND (SELECT b.undecided OR b.returned>0 FROM public.trail_fare_bank(instruction_id) b) THEN RAISE EXCEPTION 'trail_fare_refund_search_stale'; END IF;
  RETURN NOT send;
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 IF asked.operation IS NULL AND (asked.no_effect_event IS NULL OR asked.no_effect_event LIKE 'closed:%') AND coalesce(reason ~ '^[a-z_]{1,64}$',false) THEN
  UPDATE public.trail_fare_credit_requests c SET no_effect_event='answer:'||reason WHERE c.instruction=asked.instruction AND c.credit=asked.credit;
  RETURN true;
 END IF;
 RETURN asked.no_effect_event IS NOT NULL;
END; $$;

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

-- What an operator reads about one payment. `over`: it cannot be taken any more, as trail_fare_over says. `taken`: it was. Then the reasons why somebody
-- has to settle it: the others' shares cannot follow (`others_unpaid`), somebody who shares the fare asked to
-- withdraw (`others_withdrawing`, and `withdrawal_paused` on that share), a new fare for the same activity waits
-- for the money to go back (`blocks_new_fare`), and what trail_fare_to_settle names. Those end with a refund, not
-- with a cancellation, or an operator closes them (`case_open`, and `seen` says as what). Not while `refund_waiting` or `dispute_open`: a refund may be on
-- its way, or the payer's bank has not decided yet whether it takes the money back.
-- `return_owed` is what still has to go back. Of it, `by_hand` has to be sent by an operator, `payer_can_take` is offered to the payer, and `with_processor` was
-- accepted without an end. `case_by_hand`: what the operator who closed the case said that they send, and did not record yet, and `promise_void` what is not needed any more of it. `promise_other`: how much of
-- `promise_void` is for something that nobody had credited, so that a credit that came later can be that money. `left`: the most that can still go back.
-- `unclaimed` is owed besides `return_owed`, and nobody has to do anything about it: the payer can take it and never asked for it. `bank_returned` and `refunded_directly` went back without a name. `refunds` are all of them, as trail_fare_refunds says. `maybe_replaced` names those that have to go back by hand although another one came
-- after them, and nobody has said yet whether that is the same money: before anything is sent, somebody has to know that.
-- `share_waiting` and `earlier_payment` are what the payer reads about the same payment.
-- `linked` false means that the processor's reference has not come back yet. `over` goes by the carrier's last
-- answer about the terms, and nobody asks it again for this: `carrier_answered_at` says how old that one is.
CREATE FUNCTION public.trail_fare_operator_row(instruction_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
#variable_conflict use_column
BEGIN
 RETURN (
 WITH r AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1))
 SELECT jsonb_build_object('instruction',g.id,'trip',g.trip_id,'request',g.request_id,'payer',g.payer,'provider',g.issuer,
  'amount',g.material->'amount_minor','currency',g.material->'currency','linked',l.instruction IS NOT NULL,'over',public.trail_fare_over(g.id),
  'capture_started_at',g.capture_claimed_at,'permission_ended_at',g.withdrawn_at,'cancel_requested_at',g.cancel_requested_at,
  'operator_canceled_at',g.operator_canceled_at,'operator_case',g.operator_case,'release_tries',g.release_tries,'release_tried_at',g.release_tried_at,
  'last_verified',(SELECT jsonb_build_object('at',o.provider_time,'state',o.state) FROM public.trail_fare_observations o
   WHERE o.instruction=g.id ORDER BY o.provider_time DESC,o.state_rank DESC LIMIT 1),
  'carrier_answered_at',coalesce(g.carrier_said_at,g.created_at),'taken',public.trail_fare_settled(g.id),
  'withdrawal_paused',public.trail_fare_paused(g.id),'withdrawal_requested_at',g.withdrawal_requested_at,
  'share_waiting',public.trail_fare_share_waiting(g.payer,g.quote_id,g.line_index),'earlier_payment',public.trail_fare_earlier(g.payer,g.quote_id,g.activity))
 || jsonb_build_object('others_unpaid',due.now ? 'others_unpaid','others_withdrawing',public.trail_fare_others_withdrawing(g.id),'blocks_new_fare',public.trail_fare_blocks_new(g.id),
  'refund_refused',due.now ? 'refunds_refused','refund_unanswered',due.now ? 'refunds_unanswered','refund_accepted',due.now ? 'refunds_accepted','refund_after_close',due.now ? 'refunds_after_close',
  'credit_held',due.now ? 'credits_held','credit_changed',due.now ? 'credits_changed',
  'refund_ended',EXISTS(SELECT FROM r JOIN r x ON x.credit=r.stands_for JOIN public.trail_fare_credit_requests c ON c.instruction=g.id AND c.credit=r.credit WHERE c.operation IS NULL AND c.no_effect_event LIKE 'closed:%' AND x.owes>0),'credit_short',due.now ? 'credits_short','returned_twice',due.now ?| ARRAY['returned_twice','returned_over'],'bank_after_return',due.now ? 'bank_after_return',
  'refund_after_return',due.now ? 'refund_after_return','return_corrected',due.now ? 'returns_corrected','refund_undone',due.now ? 'refund_undone','refund_waiting',public.trail_fare_refund_underway(g.id),'dispute_open',b.undecided,
  'case_open',public.trail_fare_open_case(g.id),'seen',public.trail_fare_case_seen(g.id),'case_closed_at',g.case_closed_at,'case_closed_ref',g.case_closed_ref)
 || jsonb_build_object('return_owed',m.owed,'by_hand',m.by_hand,'payer_can_take',m.offered,'with_processor',m.way,'case_by_hand',m.promised,'promise_void',m.void,'promise_other',m.loose,'unclaimed',public.trail_fare_unclaimed(g.id),'left',public.trail_fare_left(g.id),
  'returned_outside',public.trail_fare_returned_outside(g.id),'bank_returned',b.returned,'refunded_directly',public.trail_fare_direct(g.id),
  'refunds',(SELECT coalesce(jsonb_agg(jsonb_build_object('credit',r.credit,'amount',r.minor,'state',r.state,'sent',r.sent,'owes',r.owes,'same_as',r.same_as,'asks',r.asks,'guess',r.guess) ORDER BY r.since,r.credit),'[]') FROM r),
  'maybe_replaced',(SELECT coalesce(jsonb_agg(r.credit ORDER BY r.since,r.credit) FILTER (WHERE r.doubt),'[]') FROM r))
 FROM public.trail_fare_instructions g LEFT JOIN public.trail_fare_intent_links l ON l.instruction=g.id
  CROSS JOIN LATERAL (SELECT public.trail_fare_to_settle(g.id) AS now) due CROSS JOIN LATERAL public.trail_fare_money(g.id) m CROSS JOIN LATERAL public.trail_fare_bank(g.id) b
 WHERE g.id=$1);
END;
$$;

-- For operators: payments with no outcome whose capture was started, whose permission ended, or that
-- cannot be taken any more, and payments that were taken and wait for somebody to settle them, or for money to go back. While money still has to
-- go back a payment stays on the list although its case was closed: whatever keeps an account from being deleted (4411) can be found here, but for what the payer can still take by themselves and never asked for
-- (trail_fare_unclaimed): nobody has to do anything about that, and trail_fare_operator_find shows it. None of them leaves the list because time passed.
-- Inspect at most fifty instructions, even across long stretches of closed
-- cases. The extra key says whether another window exists. It is not evaluated.
CREATE FUNCTION public.trail_fare_payment_window(after_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
 WITH keys AS MATERIALIZED (
   SELECT id FROM public.trail_fare_instructions
   WHERE id >= coalesce($1,'00000000-0000-0000-0000-000000000000'::uuid)
     AND ($1 IS NULL OR id > $1)
   ORDER BY id LIMIT 51
 ), batch AS MATERIALIZED (
   SELECT id FROM keys ORDER BY id LIMIT 50
 ), pending AS MATERIALIZED (
   SELECT g.id FROM batch k CROSS JOIN LATERAL (
     SELECT id,claimed_at,capture_claimed_at,withdrawn_at
     FROM public.trail_fare_instructions WHERE id=k.id LIMIT 1
   ) g WHERE (public.trail_fare_paused(g.id) OR (g.claimed_at IS NOT NULL AND CASE WHEN public.trail_fare_settled(g.id)
    THEN public.trail_fare_open_case(g.id) OR public.trail_fare_return_owed(g.id) > public.trail_fare_unclaimed(g.id)
    ELSE g.capture_claimed_at IS NOT NULL OR g.withdrawn_at IS NOT NULL OR public.trail_fare_over(g.id) END))
 )
 SELECT jsonb_build_object(
   'payments',coalesce((SELECT jsonb_agg(public.trail_fare_operator_row(id) ORDER BY id) FROM pending),'[]'::jsonb),
   'next',CASE WHEN (SELECT count(*) FROM keys)>50 THEN (SELECT id FROM batch ORDER BY id DESC LIMIT 1) END);
$$;

-- For operators: any payment, also one that has left the list, by its identifier or by a case reference that was written down with it. Exactly as written.
CREATE FUNCTION public.trail_fare_operator_find(word text) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT public.trail_fare_operator_row(x.id) FROM (SELECT g.id FROM public.trail_fare_instructions g
  WHERE g.id=CASE WHEN $1 ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN $1::uuid END OR $1 IN (g.case_closed_ref,g.operator_case)
   OR g.id IN (SELECT r.instruction FROM public.trail_fare_outside_returns r WHERE $1 IN (r.case_ref,r.corrected_ref))
   OR g.id IN (SELECT c.instruction FROM public.trail_fare_credit_requests c WHERE c.closed_ref=$1)
  ORDER BY g.id LIMIT 50) x ORDER BY x.id;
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
DECLARE closed public.trail_fare_credit_requests; booked public.trail_fare_credit_requests;
BEGIN
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=instruction_id FOR UPDATE;
 SELECT c.* INTO booked FROM public.trail_fare_credit_requests c JOIN public.trail_posted_fare_movements m ON m.instruction=c.instruction AND m.kind='refund' AND m.operation=c.operation AND m.minor=c.amount_minor
  WHERE c.instruction=instruction_id AND c.command_key=p->>'command_key' AND c.operation=p->>'operation' AND c.amount_minor=(p->>'amount_minor')::bigint AND m.currency=p->>'currency';
 IF FOUND AND processor_id='fake' AND public.trail_fare_posting_binding(instruction_id,processor_id,handle) IS NOT NULL THEN
  IF p->>'state'='succeeded' AND booked.no_effect_event NOT LIKE 'closed:%' THEN RETURN true; END IF;
  IF p->>'state' IN ('failed','canceled') AND coalesce(length(p->>'event') BETWEEN 1 AND 256 AND p->>'event' NOT LIKE 'closed:%',false) THEN
   UPDATE public.trail_fare_credit_requests c SET no_effect_event=p->>'event' WHERE c.instruction=booked.instruction AND c.credit=booked.credit AND (c.no_effect_event IS NULL OR c.no_effect_event LIKE 'closed:%');
   RETURN true;
  END IF;
 END IF;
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
-- more ('refund_waiting'): it may be on its way. Nor while the payer's bank has not decided a dispute ('dispute_open'): it may take the same money.
-- `by_hand`: how much the operator is going to send back by hand from now on. It has to go back, and the payment stays on the list, until it is on record as sent.
-- Nought: they send nothing. Not given: what the case said before. The same case can state another amount later. No more than what is left without what the processor has accepted
-- ('too_much'), because that can still go back by itself, and nothing for a refund or credit about which something has to be said first ('unclear'). While another case says that it sends money,
-- only that one can take it back ('other_case', which names it). While money has to go back by hand and no case says that it sends it, any case can take that over, also after another one was closed.
-- `seen`: what the operator had before them. If something else has to be settled
-- by now, nothing is closed ('changed'). Closed before under another case: that one is named ('already_closed'), because two
-- operators who both think that it is theirs may both send the money. Not by the payer themselves ('own_payment').
CREATE FUNCTION public.trail_fare_operator_close(operator uuid, instruction_id uuid, case_ref text, seen text, by_hand bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; before public.trail_fare_instructions; still boolean; money record; sends bigint; answered bigint; waits boolean; takes text[];
BEGIN
 IF operator IS NULL OR by_hand<0 OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_fare_instructions i WHERE i.id=instruction_id AND i.payer=operator) THEN RETURN '{"error":"own_payment"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 SELECT * INTO before FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 -- The sweep locks only these. One that it is taking now is seen below as sent again just now.
 PERFORM 1 FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id FOR UPDATE;
 IF public.trail_fare_refund_underway(instruction_id) THEN RETURN '{"error":"refund_waiting"}'; END IF;
 still:=public.trail_fare_open_case(instruction_id);
 SELECT * INTO money FROM public.trail_fare_money(instruction_id);
 sends:=coalesce(by_hand,money.promised);
 IF NOT still THEN
  IF before.case_closed_ref IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
  IF before.case_closed_ref=case_ref THEN
   IF sends=money.promised THEN RETURN '{"closed":true}'; END IF;
  ELSIF sends=0 OR money.promised>0 OR money.by_hand=0 THEN RETURN jsonb_build_object('error','already_closed','case',before.case_closed_ref); END IF;
 ELSIF money.promised+money.void>0 AND before.case_closed_ref<>case_ref THEN RETURN jsonb_build_object('error','other_case','case',before.case_closed_ref); END IF;
 IF public.trail_fare_others_withdrawing(instruction_id) THEN RETURN '{"error":"conflict"}'; END IF;
 IF (SELECT b.undecided FROM public.trail_fare_bank(instruction_id) b) THEN RETURN '{"error":"dispute_open"}'; END IF;
 IF seen IS DISTINCT FROM public.trail_fare_case_seen(instruction_id) THEN RETURN '{"error":"changed"}'; END IF;
 IF sends>public.trail_fare_left(instruction_id)-money.way THEN RETURN '{"error":"too_much"}'; END IF;
 -- What has no answer yet ends with the case, so the operator can send it.
 SELECT coalesce(sum(CASE WHEN r.asks IS NULL OR r.asks='new' THEN r.owes END),0)+coalesce(sum(r.minor) FILTER (WHERE r.state='asked'),0),coalesce(bool_or(r.asks IN ('back','changed')),false)
  INTO answered,waits FROM public.trail_fare_refunds(instruction_id) r WHERE r.state<>'offered';
 IF waits AND sends>answered THEN RETURN '{"error":"unclear"}'; END IF;
 takes:=ARRAY(SELECT r.credit FROM public.trail_fare_refunds(instruction_id) r WHERE r.state='offered');
 IF NOT still THEN
  UPDATE public.trail_fare_instructions i SET case_sends=public.trail_fare_sends(i.id,sends,i.case_closed_at,takes),case_closed_ref=case_ref,
   case_closed_by=CASE WHEN i.case_closed_ref=case_ref THEN i.case_closed_by ELSE operator END WHERE i.id=instruction_id;
  RETURN '{"closed":true}';
 END IF;
 UPDATE public.trail_fare_credit_requests c SET no_effect_event='closed:'||case_ref,closed_ref=case_ref WHERE c.instruction=instruction_id
  AND c.operation IS NULL AND c.no_effect_event IS NULL AND c.asked_at<=statement_timestamp()-interval '1 hour';
 -- What was refused can go back by hand from now on as well.
 UPDATE public.trail_fare_credit_requests c SET closed_ref=case_ref WHERE c.instruction=instruction_id AND c.no_effect_event IS NOT NULL AND c.closed_ref IS NULL;
 UPDATE public.trail_fare_instructions i SET case_closed_at=clock_timestamp(),case_closed_by=operator,case_closed_ref=case_ref,case_sends=NULL,
  case_closed_for=public.trail_fare_to_settle(i.id) WHERE i.id=instruction_id;
 -- Both go by what the case ended: first how much is sent for which refund, then what is left to settle, if that is something else now.
 IF sends>0 THEN UPDATE public.trail_fare_instructions i SET case_sends=public.trail_fare_sends(i.id,sends,i.case_closed_at,takes) WHERE i.id=instruction_id; END IF;
 UPDATE public.trail_fare_instructions i SET case_closed_for=n.now FROM (SELECT public.trail_fare_to_settle(instruction_id) AS now) n WHERE i.id=instruction_id AND i.case_closed_for IS DISTINCT FROM n.now;
 RETURN '{"closed":true}';
END; $$;

-- An operator records money that they sent back outside the processor. No more than was taken and has not gone back yet, and
-- not while a refund has no outcome or the payer's bank has not decided a dispute: the same money can still go back that way ('refund_waiting', 'dispute_open').
-- Nor when another case said that it sends the money, or has the same amount on record and no more has to go back ('other_case', which names it), when something has to be said first about
-- what it is for ('unclear'), or when that does not need so much any more ('not_owed'). These are questions. If the money has left
-- already, the operator says so (`already_sent`) and it is recorded all the same, up to what was taken: then it may have gone back twice, and that has to be on record.
-- A refund without any answer that it is for ends with that, as with a case, because the sweep would send it again. Not within the hour, and not while it is being sent.
-- `entry` is chosen by the caller. The same entry, or the same amount once more under the same case, is the one that is on record already.
-- One transfer can be for several refunds. If it is more than this one needs, and not more than all of them do or than the case said that it sends for this one and others, it has to be recorded for each of them by itself
-- ('split', which comes before every other question, also when the money has left): otherwise the others would be sent once more. `whole`: all of it was for this one. Then it is that, and what is too much went back twice.
-- `about`: the refund or credit that the money is for. Empty: for none of them. It has to be said ('which_credit') unless there is none, or only one that waits for nothing else and needs that much.
-- Nought: nothing was sent by hand for this one, so it is still owed, or it is other money than what came back or came later. That is taken only as an answer: about one that asks for
-- it, or that a later one may stand for ('conflict' otherwise, 'which_credit' if it could be several). A credit can be taken by the payer then. Not while the processor has a refund that ended with a case, because
-- that one may be the same money, while the bank decides, when another case said that it sends it, nor when money went back for this credit as it was before the carrier changed it, or for one that was said to be
-- the same ('sent_for_it'). It ends no case and moves no money. `owed` in the answer is what is left for an operator, without what the payer can take and never asked for. Not by the payer themselves ('own_payment').
CREATE FUNCTION public.trail_fare_operator_return(operator uuid, instruction_id uuid, entry uuid, case_ref text, amount bigint, already_sent boolean DEFAULT false, about text DEFAULT NULL, whole boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; closed public.trail_fare_instructions; had public.trail_fare_outside_returns; money record; named text[]; meant record; main record; another text;
BEGIN
 IF operator IS NULL OR entry IS NULL OR already_sent IS NULL OR whole IS NULL OR (amount=0 AND about='') OR NOT coalesce(amount>=0 AND case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_fare_instructions i WHERE i.id=instruction_id AND i.payer=operator) THEN RETURN '{"error":"own_payment"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 SELECT * INTO closed FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 PERFORM 1 FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id FOR UPDATE;
 SELECT * INTO had FROM public.trail_fare_outside_returns r WHERE r.id=entry;
 IF NOT FOUND AND amount>0 THEN SELECT * INTO had FROM public.trail_fare_outside_returns r WHERE r.instruction=instruction_id AND r.case_ref=trail_fare_operator_return.case_ref AND r.corrected_at IS NULL AND r.amount_minor>0
   AND (about IS NULL OR coalesce(r.credit,'')=about) ORDER BY r.recorded_at LIMIT 1; END IF;
 IF FOUND THEN
  IF had.corrected_at IS NOT NULL OR had.answer='same' OR (had.instruction,had.case_ref,had.amount_minor) IS DISTINCT FROM (instruction_id,case_ref,amount) OR about<>coalesce(had.credit,'') THEN RETURN '{"error":"other_entry"}'; END IF;
  RETURN jsonb_build_object('entry',had.id,'owed',public.trail_fare_return_owed(instruction_id)-public.trail_fare_unclaimed(instruction_id));
 END IF;
 -- What the payer could take, and cannot since their bank took money, is there for an operator from now on. No case knew of it before.
 UPDATE public.trail_fare_instructions i SET held_credits=n.held FROM (SELECT jsonb_object_agg(x.key,CASE WHEN x.value?'open' AND NOT EXISTS(SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.credit=x.key)
    THEN (x.value-'open')||jsonb_build_object('at',clock_timestamp()) ELSE x.value END) AS held FROM jsonb_each(closed.held_credits) x) n
  WHERE i.id=instruction_id AND i.held_credits<>n.held AND (SELECT b.returned>0 FROM public.trail_fare_bank(instruction_id) b);
 SELECT * INTO money FROM public.trail_fare_money(instruction_id);
 IF amount=0 THEN
  SELECT array_agg(r.credit) INTO named FROM public.trail_fare_refunds(instruction_id) r WHERE CASE WHEN about IS NULL THEN r.asks IS NOT NULL ELSE r.credit=about AND (r.asks IS NOT NULL OR r.doubt) END;
  IF named IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
  IF cardinality(named)>1 THEN RETURN '{"error":"which_credit"}'; END IF;
  IF EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.state='accepted_after_close') THEN RETURN '{"error":"refund_waiting"}'; END IF;
  IF (SELECT b.undecided FROM public.trail_fare_bank(instruction_id) b) THEN RETURN '{"error":"dispute_open"}'; END IF;
  SELECT * INTO main FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=named[1];
  IF (main.asks='changed' OR (main.state='held' AND main.owes=main.minor)) AND public.trail_fare_sent_for(instruction_id,named[1]) THEN RETURN '{"error":"sent_for_it"}'; END IF;
  IF main.state='held' AND main.owes=main.minor THEN
   IF money.promised+money.void>0 AND closed.case_closed_ref<>case_ref AND (money.other>0 OR EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.stands_for=named[1] AND closed.case_sends->'for' ? r.credit))
    THEN RETURN jsonb_build_object('error','other_case','case',closed.case_closed_ref); END IF;
  END IF;
 ELSE
  IF about<>'' AND NOT EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=about) THEN RETURN '{"error":"conflict"}'; END IF;
  -- Not where another case promised the money: that has to be said first.
  IF NOT whole AND (already_sent OR money.promised+money.void=0 OR closed.case_closed_ref=case_ref) THEN
   IF about='' THEN
    IF closed.case_closed_ref=case_ref AND money.promised+money.void>0 AND amount>money.other THEN RETURN '{"error":"split"}'; END IF;
   ELSIF about IS NOT NULL THEN
    -- What this one needs, with what of it the processor has not finished. Others need the rest, or the case said that it sends the rest for something else.
    SELECT sum(x.owes+CASE WHEN x.state IN ('asked','accepted','accepted_after_close') THEN x.minor ELSE 0 END) AS needs,min(x.stands_for) AS root INTO main
     FROM public.trail_fare_refunds(instruction_id) x WHERE x.stands_for=(SELECT r.stands_for FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=about);
    IF amount>main.needs AND (amount<=money.owed OR (closed.case_closed_ref=case_ref AND amount<=money.promised+money.void AND (money.other>0
     OR EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.stands_for<>main.root AND closed.case_sends->'for' ? r.credit)))) THEN RETURN '{"error":"split"}'; END IF;
   END IF;
  END IF;
  IF NOT already_sent THEN
   IF EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.state IN ('asked','accepted','accepted_after_close')) THEN RETURN '{"error":"refund_waiting"}'; END IF;
   IF (SELECT b.undecided FROM public.trail_fare_bank(instruction_id) b) THEN RETURN '{"error":"dispute_open"}'; END IF;
  END IF;
  IF amount>(CASE WHEN already_sent THEN coalesce((SELECT o.captured FROM public.trail_fare_report(instruction_id) o),0) ELSE public.trail_fare_left(instruction_id) END) THEN RETURN '{"error":"too_much"}'; END IF;
  IF NOT already_sent THEN
   SELECT CASE WHEN money.promised+money.void>0 AND closed.case_closed_ref<>case_ref THEN closed.case_closed_ref ELSE (SELECT min(r.case_ref) FROM public.trail_fare_outside_returns r
     WHERE r.instruction=instruction_id AND r.corrected_at IS NULL AND r.amount_minor=amount AND amount>money.owed) END INTO another;
   IF another IS NOT NULL THEN RETURN jsonb_build_object('error','other_case','case',another); END IF;
  END IF;
  IF about<>'' THEN named:=ARRAY[about];
  ELSIF about IS NULL THEN
   SELECT array_agg(r.credit) INTO named FROM public.trail_fare_refunds(instruction_id) r;
   IF cardinality(named)>1 OR EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.state IN ('held','offered') OR (NOT already_sent AND amount>r.owes)) THEN RETURN '{"error":"which_credit"}'; END IF;
  END IF;
  IF named IS NOT NULL THEN
   SELECT * INTO meant FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=named[1];
   SELECT * INTO main FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=meant.stands_for;
   IF NOT already_sent THEN
    IF main.asks IN ('back','changed') THEN RETURN '{"error":"unclear"}'; END IF;
    IF amount>main.owes THEN RETURN '{"error":"not_owed"}'; END IF;
   ELSIF EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.stands_for=main.credit AND r.state='asked') THEN
    IF public.trail_fare_refund_underway(instruction_id) THEN RETURN '{"error":"refund_waiting"}'; END IF;
    UPDATE public.trail_fare_credit_requests c SET no_effect_event='closed:'||trail_fare_operator_return.case_ref,closed_ref=trail_fare_operator_return.case_ref WHERE c.instruction=instruction_id AND c.operation IS NULL AND c.no_effect_event IS NULL
     AND c.credit IN (SELECT r.credit FROM public.trail_fare_refunds(instruction_id) r WHERE r.stands_for=main.credit);
   END IF;
  END IF;
 END IF;
 INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,answer,credit,case_ref,credits,back_minor,bank_minor,direct_minor,report_at,recorded_by,recorded_at)
 SELECT entry,instruction_id,amount,CASE WHEN amount>0 THEN 'sent' ELSE 'nothing' END,named[1],case_ref,
  ARRAY(SELECT c.credit FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.operation IS NULL AND c.no_effect_event LIKE 'closed:%' ORDER BY c.credit),
  public.trail_fare_gone(instruction_id)+amount,b.returned,public.trail_fare_direct(instruction_id),(SELECT o.provider_time FROM public.trail_fare_report(instruction_id) o),operator,clock_timestamp() FROM public.trail_fare_bank(instruction_id) b;
 RETURN jsonb_build_object('entry',entry,'owed',public.trail_fare_return_owed(instruction_id)-public.trail_fare_unclaimed(instruction_id));
END; $$;

-- An operator says that a refund or credit is no further money. `instead` names the one that stands for it, and gives the right amount: the carrier stated the same money anew. What went back for
-- either of them went back for both, so it does not matter which of the two money was sent for. If `instead` is smaller, together with whatever else it stands for, the operator has to say that this
-- is the right amount (`smaller`, and the error of that name otherwise): the rest is not owed any more then. Money that is stated once more after that is the same as
-- the one before it, also when that one is no further money itself. It never leads back to itself.
-- Without `instead`: it is money that went back without a name, by hand for nothing in particular, through the payer's bank or as a refund that nobody asked for here. As far as there is any that
-- was not taken for another one: the rest is still owed. That is only an answer to a question (`asks`). Not while the first is on its way ('refund_waiting').
-- Nor while `instead`, or one that is the same money as that one, is still being asked for: what was sent for the first would then count for it, and it would be sent all the same. It has an outcome first, or
-- an operator closes the case, which ends it. One that the processor accepted has gone, and then the record can say that the same money went back twice.
-- It counts as an entry of nought: it is no returned money, and it can be corrected. Not by the payer themselves ('own_payment').
CREATE FUNCTION public.trail_fare_operator_replaced(operator uuid, instruction_id uuid, entry uuid, case_ref text, refused text, instead text, smaller boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE trip uuid; closed public.trail_fare_instructions; had public.trail_fare_outside_returns; money record; old record; anew record; free bigint;
BEGIN
 IF operator IS NULL OR entry IS NULL OR refused IS NULL OR smaller IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_fare_instructions i WHERE i.id=instruction_id AND i.payer=operator) THEN RETURN '{"error":"own_payment"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 SELECT * INTO closed FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 SELECT * INTO had FROM public.trail_fare_outside_returns r WHERE r.id=entry;
 IF NOT FOUND THEN SELECT a.* INTO had FROM public.trail_fare_refunds(instruction_id) r JOIN public.trail_fare_outside_returns a ON a.instruction=instruction_id AND a.credit=r.credit AND a.same_as=r.same_as AND a.corrected_at IS NULL
   WHERE r.credit=refused AND r.same_as=instead ORDER BY a.recorded_at DESC LIMIT 1; END IF;
 IF FOUND THEN
  IF had.corrected_at IS NOT NULL OR had.answer<>'same' OR (had.instruction,had.credit,had.same_as) IS DISTINCT FROM (instruction_id,refused,instead) THEN RETURN '{"error":"other_entry"}'; END IF;
  RETURN jsonb_build_object('entry',had.id,'owed',public.trail_fare_return_owed(instruction_id)-public.trail_fare_unclaimed(instruction_id));
 END IF;
 -- What the payer could take, and cannot since their bank took money, is there for an operator from now on. No case knew of it before.
 UPDATE public.trail_fare_instructions i SET held_credits=n.held FROM (SELECT jsonb_object_agg(x.key,CASE WHEN x.value?'open' AND NOT EXISTS(SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.credit=x.key)
    THEN (x.value-'open')||jsonb_build_object('at',clock_timestamp()) ELSE x.value END) AS held FROM jsonb_each(closed.held_credits) x) n
  WHERE i.id=instruction_id AND i.held_credits<>n.held AND (SELECT b.returned>0 FROM public.trail_fare_bank(instruction_id) b);
 SELECT * INTO old FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=refused;
 IF NOT FOUND OR old.same_as IS NOT NULL THEN RETURN '{"error":"conflict"}'; END IF;
 IF old.state IN ('asked','accepted','accepted_after_close') THEN RETURN '{"error":"refund_waiting"}'; END IF;
 SELECT * INTO money FROM public.trail_fare_money(instruction_id);
 IF money.promised+money.void>0 AND closed.case_closed_ref<>case_ref AND EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE closed.case_sends->'for' ? r.credit
  AND r.stands_for IN (refused,(SELECT x.stands_for FROM public.trail_fare_refunds(instruction_id) x WHERE x.credit=instead))) THEN RETURN jsonb_build_object('error','other_case','case',closed.case_closed_ref); END IF;
 IF instead IS NULL THEN
  -- What the processor took back since somebody spoke about it is not taken for anything any more.
  SELECT b.returned+public.trail_fare_direct(instruction_id)+l.loose-(SELECT coalesce(sum(least(r.covers_minor,r.bank_minor+n.direct+l.loose)),0) FROM public.trail_fare_known(instruction_id) n JOIN public.trail_fare_outside_returns r ON r.id=n.entry)
   INTO free FROM public.trail_fare_bank(instruction_id) b CROSS JOIN (SELECT coalesce(sum(r.amount_minor),0) AS loose FROM public.trail_fare_outside_returns r WHERE r.instruction=instruction_id AND r.corrected_at IS NULL AND r.credit IS NULL) l;
  IF old.asks IS NULL OR free<1 THEN RETURN '{"error":"conflict"}'; END IF;
 ELSE
  SELECT * INTO anew FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=instead AND r.credit<>refused;
  IF NOT FOUND OR anew.stands_for=refused THEN RETURN '{"error":"conflict"}'; END IF;
  IF EXISTS(SELECT FROM public.trail_fare_refunds(instruction_id) r WHERE r.stands_for=anew.stands_for AND r.state='asked') THEN RETURN '{"error":"refund_waiting"}'; END IF;
  IF NOT smaller AND anew.minor<old.minor+(SELECT coalesce(sum(r.minor),0) FROM public.trail_fare_refunds(instruction_id) r WHERE r.same_as=instead) THEN RETURN '{"error":"smaller"}'; END IF;
 END IF;
 INSERT INTO public.trail_fare_outside_returns(id,instruction,amount_minor,answer,credit,same_as,covers_minor,case_ref,credits,back_minor,bank_minor,direct_minor,report_at,recorded_by,recorded_at)
 SELECT entry,instruction_id,0,'same',refused,instead,CASE WHEN instead IS NULL THEN least(old.owes,free) ELSE 0 END,case_ref,
  ARRAY(SELECT c.credit FROM public.trail_fare_credit_requests c WHERE c.instruction=instruction_id AND c.operation IS NULL AND c.no_effect_event LIKE 'closed:%' ORDER BY c.credit),
  public.trail_fare_gone(instruction_id),b.returned,public.trail_fare_direct(instruction_id),(SELECT o.provider_time FROM public.trail_fare_report(instruction_id) o),operator,clock_timestamp() FROM public.trail_fare_bank(instruction_id) b;
 RETURN jsonb_build_object('entry',entry,'owed',public.trail_fare_return_owed(instruction_id)-public.trail_fare_unclaimed(instruction_id));
END; $$;

-- An operator says that an entry was wrong. It stays on record and counts no longer: what waited for the money waits again,
-- as far as nothing has happened since, and if something has, it is a case (trail_fare_to_settle). The right amount is a new entry.
-- `leaving`: the payer's account is being deleted already, or is gone. Then nobody can be reached there any more. Not by the payer themselves ('own_payment'), whoever made the entry.
CREATE FUNCTION public.trail_fare_operator_correct(operator uuid, entry uuid, case_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE paid uuid; trip uuid; whose uuid;
BEGIN
 IF operator IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.id,i.trip_id,i.payer INTO paid,trip,whose FROM public.trail_fare_outside_returns r JOIN public.trail_fare_instructions i ON i.id=r.instruction WHERE r.id=entry;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF whose=operator THEN RETURN '{"error":"own_payment"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions i WHERE i.id=paid FOR UPDATE;
 UPDATE public.trail_fare_outside_returns r SET corrected_by=operator,corrected_ref=trail_fare_operator_correct.case_ref,corrected_at=statement_timestamp() WHERE r.id=entry AND r.corrected_at IS NULL;
 RETURN jsonb_build_object('corrected',true,'owed',public.trail_fare_return_owed(paid)-public.trail_fare_unclaimed(paid))||CASE WHEN NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=whose)
  OR EXISTS(SELECT FROM public.user_deletion_requests d WHERE d.execution_subject_id=whose) THEN '{"leaving":true}' ELSE '{}' END::jsonb;
END; $$;

-- For operators: every entry, the newest first, also those that were corrected. `before`: the last one that was read.
CREATE FUNCTION public.trail_fare_operator_returns(before uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('entry',r.id,'instruction',g.id,'trip',g.trip_id,'payer',g.payer,'provider',g.issuer,'amount',r.amount_minor,'currency',g.material->'currency',
  'answer',r.answer,'credit',r.credit,'same_as',r.same_as,'covers',r.covers_minor,'case',r.case_ref,'recorded_at',r.recorded_at,'corrected_at',r.corrected_at,'corrected_case',r.corrected_ref)
 FROM public.trail_fare_outside_returns r JOIN public.trail_fare_instructions g ON g.id=r.instruction
 WHERE $1 IS NULL OR (r.recorded_at,r.id) < (SELECT b.recorded_at,b.id FROM public.trail_fare_outside_returns b WHERE b.id=$1)
 ORDER BY r.recorded_at DESC,r.id DESC LIMIT 50;
$$;

-- What was returned outside the processor is no longer there to be refunded, whatever the carrier credits later. A credit that
-- comes after an operator closed the case or said anything about the money, also if that was wrong, is held until an operator said that nothing was sent for it. So is one that comes after the
-- processor returned money that nobody asked for here (trail_fare_direct) or took a refund back, while its bank decides, that is more than is left, or that comes while another one is held, and one whose amount
-- the carrier changed since: that is a new question. Every other one the payer can take at once, and it is on record as `open`. If the carrier states another one before the payer took it, it does not
-- disappear: it is held, and so is the new one, because it may be the same money. An older one stays on record as `past`, because the payer is offered
-- only the one that the carrier states now, also when that is one that was asked for before. One that was asked for already never changes. If the carrier states another amount for it, that is on record as `now`,
-- and an operator hears of it. And a refund that is sent again, by its payer or by the sweep, is on record as well, so that no case is closed while it may be on its way.
-- `unsure`: it had no answer, and the processor returned money that no request here explains. It may be this refund, or somebody sent the money there by themselves, so the server looks for it before it sends it.
-- One that does not say that it does (`looks`) gets no answer then: a server from before this file would send it at once.
-- Nothing is granted or sent again while the payer's bank has not decided a dispute, or once it took money: the same money could go back twice.
DO $limit$
DECLARE body text:=pg_get_functiondef('public.trail_fare_credit(uuid,uuid,uuid,jsonb)'::regprocedure); change record;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ($old$ IF FOUND AND p->>'mode'='read' THEN$old$,
   $new$ IF FOUND AND p->>'mode'='read' THEN
  UPDATE public.trail_fare_instructions i SET held_credits=CASE WHEN due<>prior.amount_minor THEN i.held_credits||jsonb_build_object(prior.credit,coalesce(i.held_credits->prior.credit,'{}')||jsonb_build_object('now',due))
    WHEN (i.held_credits->prior.credit)-'now'='{}' THEN i.held_credits-prior.credit ELSE i.held_credits||jsonb_build_object(prior.credit,(i.held_credits->prior.credit)-'now') END
   WHERE i.id=g.id AND (i.held_credits->prior.credit->>'now')::bigint IS DISTINCT FROM CASE WHEN due<>prior.amount_minor THEN due END;
  UPDATE public.trail_fare_instructions i SET held_credits=n.held FROM (SELECT jsonb_object_agg(x.key,CASE WHEN EXISTS(SELECT FROM public.trail_fare_credit_requests r WHERE r.instruction=g.id AND r.credit=x.key) THEN x.value
     ELSE (x.value-'open')||CASE WHEN x.value?'open' THEN jsonb_build_object('at',clock_timestamp()) ELSE '{}' END||'{"past":true}' END) AS held FROM public.trail_fare_instructions h CROSS JOIN LATERAL jsonb_each(h.held_credits) x WHERE h.id=g.id) n WHERE i.id=g.id AND i.held_credits<>n.held;$new$),
  ($old$  RETURN jsonb_build_object('reserved',true,'rejected',prior.no_effect_event IS NOT NULL,$old$,
   $new$  IF NOT p?'operation' AND prior.no_effect_event IS NULL THEN
   IF (SELECT b.undecided OR b.returned>0 FROM public.trail_fare_bank(g.id) b) THEN RETURN NULL; END IF;
   IF prior.operation IS NULL AND NOT p?'looks' AND (SELECT x.direct+x.pending>0 FROM public.trail_fare_shown(g.id) x) THEN RETURN NULL; END IF;
   UPDATE public.trail_fare_credit_requests SET tried_at=statement_timestamp() WHERE instruction=g.id AND credit=prior.credit;
  END IF;
  RETURN jsonb_build_object('unsure',NOT p?'operation' AND prior.operation IS NULL AND prior.no_effect_event IS NULL AND (SELECT x.direct+x.pending>0 FROM public.trail_fare_shown(g.id) x),
   'reserved',true,'rejected',prior.no_effect_event IS NOT NULL,$new$),
  ($old$ IF greatest(obs.refunded,posted)+used+due>obs.captured THEN$old$,
   $new$ IF g.case_closed_at IS NOT NULL OR EXISTS(SELECT FROM jsonb_each(g.held_credits) x WHERE NOT x.value?'open' OR x.value?'now' OR (x.key=p->>'credit' AND (x.value->>'amount_minor')::bigint<>due)
   OR (x.key<>p->>'credit' AND NOT EXISTS(SELECT FROM public.trail_fare_credit_requests r WHERE r.instruction=g.id AND r.credit=x.key)))
  OR EXISTS(SELECT FROM public.trail_fare_outside_returns r WHERE r.instruction=g.id) OR EXISTS(SELECT FROM public.trail_fare_fallen(g.id))
  OR public.trail_fare_direct(g.id)>0 OR (SELECT b.undecided OR b.returned>0 FROM public.trail_fare_bank(g.id) b)
  OR greatest(obs.refunded,posted)+used-least(used,(SELECT x.pending FROM public.trail_fare_shown(g.id) x))+due+public.trail_fare_returned_outside(g.id)>obs.captured THEN
  UPDATE public.trail_fare_instructions i SET held_credits=n.held FROM (SELECT coalesce((SELECT jsonb_object_agg(x.key,CASE WHEN x.value?'amount_minor' THEN (x.value-'open')||'{"past":true}'
      ||CASE WHEN x.value?'open' AND NOT EXISTS(SELECT FROM public.trail_fare_credit_requests r WHERE r.instruction=g.id AND r.credit=x.key) THEN jsonb_build_object('at',clock_timestamp()) ELSE '{}' END ELSE x.value END)
     FROM jsonb_each(g.held_credits) x WHERE x.key<>p->>'credit'),'{}')
    ||jsonb_build_object(p->>'credit',CASE WHEN (g.held_credits->(p->>'credit')->>'amount_minor')::bigint=due THEN (g.held_credits->(p->>'credit'))-'past'-'open'||CASE WHEN g.held_credits->(p->>'credit')?'open' THEN jsonb_build_object('at',clock_timestamp()) ELSE '{}' END
     ELSE jsonb_build_object('amount_minor',due,'at',clock_timestamp()) END) AS held) n WHERE i.id=g.id AND i.held_credits IS DISTINCT FROM n.held;
  IF NOT EXISTS(SELECT FROM public.trail_fare_refunds(g.id) h WHERE h.credit=p->>'credit' AND h.state='offered' AND h.minor=due) THEN
   RETURN '{"state":"held"}';
  END IF;
 ELSIF NOT g.held_credits?(p->>'credit') THEN
  UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(p->>'credit',jsonb_build_object('amount_minor',due,'at',clock_timestamp(),'open',true)) WHERE i.id=g.id;
 END IF;
 IF (SELECT b.undecided OR b.returned>0 FROM public.trail_fare_bank(g.id) b) THEN RETURN NULL; END IF;
 IF greatest(obs.refunded,posted)+used-least(used,(SELECT x.pending FROM public.trail_fare_shown(g.id) x))+due+public.trail_fare_returned_outside(g.id)>obs.captured THEN$new$)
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
 SELECT 1 FROM public.trail_fare_instructions g WHERE g.trip_id=$1 AND g.payer=$2 AND g.capture_claimed_at IS NOT NULL AND g.payer_told_at IS NULL ORDER BY g.id FOR NO KEY UPDATE;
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
 public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid), public.trail_fare_operator_close(uuid,uuid,text,text,bigint), public.trail_fare_occurrence_ambiguous(text,uuid,jsonb),
 public.trail_fare_due_credits(integer), public.trail_fare_credit_refused(uuid,text,text,jsonb), public.trail_fare_late_credit(uuid,text,jsonb,jsonb), public.trail_fare_carrier_said(uuid,jsonb), public.trail_fare_to_settle(uuid),
 public.trail_fare_due_releases(integer,uuid), public.trail_fare_payment_window(uuid),
 public.trail_fare_returned_outside(uuid), public.trail_fare_report(uuid), public.trail_fare_bank(uuid), public.trail_fare_gone(uuid), public.trail_fare_direct(uuid), public.trail_fare_shown(uuid), public.trail_fare_fell(uuid), public.trail_fare_fallen(uuid), public.trail_fare_known(uuid),
 public.trail_fare_sends(uuid,bigint,timestamptz,text[]), public.trail_fare_money(uuid), public.trail_fare_unclaimed(uuid), public.trail_fare_refunds(uuid), public.trail_fare_left(uuid), public.trail_fare_sent_for(uuid,text), public.trail_fare_operator_row(uuid),
 public.trail_fare_refund_underway(uuid), public.trail_fare_case_seen(uuid),
 public.trail_fare_return_owed(uuid), public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint,boolean,text,boolean), public.trail_fare_operator_replaced(uuid,uuid,uuid,text,text,text,boolean), public.trail_fare_operator_find(text),
 public.trail_fare_operator_correct(uuid,uuid,text), public.trail_fare_operator_returns(uuid),
 public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
-- The review runs as its caller, the service role.
GRANT EXECUTE ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid), public.trail_fare_due_releases(integer,uuid),
 public.trail_fare_sent(uuid,uuid,uuid), public.trail_fare_ended(uuid,uuid), public.trail_fare_unreleased(),
 public.trail_fare_due_reads(integer), public.trail_fare_untold_news(), public.trail_fare_news_told(uuid,text),
 public.trail_fare_due_credits(integer), public.trail_fare_credit_refused(uuid,text,text,jsonb), public.trail_fare_late_credit(uuid,text,jsonb,jsonb),
 public.trail_fare_withdrawal_paused(uuid,uuid,uuid), public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid), public.trail_fare_operator_close(uuid,uuid,text,text,bigint), public.trail_fare_occurrence_ambiguous(text,uuid,jsonb),
 public.trail_fare_return_owed(uuid), public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint,boolean,text,boolean), public.trail_fare_operator_replaced(uuid,uuid,uuid,text,text,text,boolean), public.trail_fare_operator_find(text), public.trail_fare_operator_correct(uuid,uuid,text), public.trail_fare_operator_returns(uuid),
 public.trail_fare_payment_window(uuid), public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) TO service_role;

-- What was withdrawn before this file, and what each payment is for. Nobody else can use the table until this commits.
-- An earlier installation may have left the second one behind. It is worked out again wherever the review still exists.
SELECT public.trail_fare_end_withdrawn();
UPDATE public.trail_fare_instructions g SET activity=n.now
 FROM (SELECT i.id,public.trail_fare_activity(i.version_id,i.line_index,i.payer) AS now FROM public.trail_fare_instructions i) n
 WHERE n.id=g.id AND n.now IS NOT NULL AND g.activity IS DISTINCT FROM n.now;
-- While this file was off, a payer may have taken another credit. Then nobody offers them the one from before any more (trail_fare_credit), so it waits for an operator.
UPDATE public.trail_fare_instructions g SET held_credits=n.held
 FROM (SELECT i.id,jsonb_object_agg(x.key,CASE WHEN x.value?'open' AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=i.id AND c.credit=x.key)
    AND EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction=i.id AND c.asked_at>(x.value->>'at')::timestamptz)
   THEN (x.value-'open')||jsonb_build_object('at',clock_timestamp(),'past',true) ELSE x.value END) AS held
  FROM public.trail_fare_instructions i CROSS JOIN LATERAL jsonb_each(i.held_credits) x GROUP BY i.id) n
 WHERE n.id=g.id AND g.held_credits<>n.held;

DO $post$
DECLARE item record; role_name text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false, '906b94b411889bbf4e834bb08e25a0f9063c6539f8b8a5fbf0b2a780c94390fa'),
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
    ('public.trail_fare_payment_window(uuid)', true, true, NULL),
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
    ('public.trail_fare_operator_close(uuid,uuid,text,text,bigint)', true, true, NULL),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, true, 'b8cfd9f4d4b2730ab0ad9c82b5673b70ff443db49636d861664d269322c39eab'),
    ('public.trail_fare_returned_outside(uuid)', true, false, NULL),
    ('public.trail_fare_report(uuid)', true, false, NULL),
    ('public.trail_fare_bank(uuid)', true, false, NULL),
    ('public.trail_fare_gone(uuid)', true, false, NULL),
    ('public.trail_fare_direct(uuid)', true, false, NULL),
    ('public.trail_fare_shown(uuid)', true, false, NULL),
    ('public.trail_fare_fell(uuid)', true, false, NULL),
    ('public.trail_fare_fallen(uuid)', true, false, NULL),
    ('public.trail_fare_known(uuid)', true, false, NULL),
    ('public.trail_fare_sends(uuid,bigint,timestamptz,text[])', true, false, NULL),
    ('public.trail_fare_money(uuid)', true, false, NULL),
    ('public.trail_fare_unclaimed(uuid)', true, false, NULL),
    ('public.trail_fare_refunds(uuid)', true, false, NULL),
    ('public.trail_fare_left(uuid)', true, false, NULL),
    ('public.trail_fare_sent_for(uuid,text)', true, false, NULL),
    ('public.trail_fare_operator_row(uuid)', true, false, NULL),
    ('public.trail_fare_operator_replaced(uuid,uuid,uuid,text,text,text,boolean)', true, true, NULL),
    ('public.trail_fare_operator_find(text)', true, true, NULL),
    ('public.trail_fare_refund_underway(uuid)', true, false, NULL),
    ('public.trail_fare_case_seen(uuid)', true, false, NULL),
    ('public.trail_fare_return_owed(uuid)', true, true, NULL),
    ('public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint,boolean,text,boolean)', true, true, NULL),
    ('public.trail_fare_operator_correct(uuid,uuid,text)', true, true, NULL),
    ('public.trail_fare_operator_returns(uuid)', true, true, NULL),
    ('public.trail_fare_due_credits(integer)', true, true, NULL),
    ('public.trail_fare_credit_refused(uuid,text,text,jsonb)', true, true, NULL),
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
      AND (attname, atttypid) IN (('carrier_terms','jsonb'::regtype), ('carrier_until','bigint'::regtype), ('activity','jsonb'::regtype), ('news_told','text'::regtype), ('case_closed_for','jsonb'::regtype), ('held_credits','jsonb'::regtype), ('case_sends','jsonb'::regtype))) <> 7 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record what the carrier confirms, what it is for, what its payer was told, what a case was closed for, what its operator sends or which credits are held';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_credit_requests'::regclass AND NOT attisdropped
      AND (attname, atttypid) IN (('asked_at','timestamptz'::regtype), ('tried_at','timestamptz'::regtype), ('tries','integer'::regtype), ('closed_ref','text'::regtype))) <> 4 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a refund cannot record when it was asked for and sent again, or under which case it ended';
  END IF;
  -- An earlier installation may have left the table behind.
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_outside_returns'::regclass AND attnum > 0 AND NOT attisdropped
      AND (attname, atttypid) IN (('id','uuid'::regtype), ('instruction','uuid'::regtype), ('amount_minor','bigint'::regtype), ('answer','text'::regtype), ('credit','text'::regtype), ('same_as','text'::regtype),
       ('covers_minor','bigint'::regtype), ('back_minor','bigint'::regtype), ('bank_minor','bigint'::regtype), ('direct_minor','bigint'::regtype), ('report_at','timestamptz'::regtype), ('case_ref','text'::regtype), ('credits','text[]'::regtype),
       ('recorded_by','uuid'::regtype), ('recorded_at','timestamptz'::regtype), ('corrected_by','uuid'::regtype), ('corrected_ref','text'::regtype), ('corrected_at','timestamptz'::regtype))) <> 18
   OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.trail_fare_outside_returns'::regclass)
   OR has_table_privilege('service_role', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE')
   OR has_table_privilege('authenticated', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon', 'public.trail_fare_outside_returns', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): money returned outside the processor cannot be recorded, or somebody can write it directly';
  END IF;
END $post$;
COMMIT;
