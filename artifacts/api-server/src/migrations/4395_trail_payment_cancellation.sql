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
--     other share is paid after all or the money went back in full ('others_unpaid').
--   * Waiting holds are read again at the processor (trail_fare_due_reads), so that one that ran out is
--     noticed without a webhook. That ends its payment, and the fare for the others: nobody is charged,
--     and each of them is told (trail_fare_news).
--   * One activity is not charged twice to the same payer (the owner's decision of 2026-12-19). A charge
--     waits while another payment of theirs for it, from other fares, may still be taken or was taken and
--     did not go back in full (trail_fare_earlier). Approving and holding the new fare stay possible. A
--     share that waits for that counts as not ready, so nobody else is charged for the fare meanwhile.
--     The same activity is the same occurrence of the same issuer, whatever the booking is called. A ride is
--     the same one between the same places with the same provider when the times to leave overlap.
--   * A review notes what the carrier confirms now (carrier_terms, carrier_until). A hold for other terms
--     cannot be taken, so it is on the operators' list as well, until the carrier goes back to them. The list
--     says when the carrier last answered (carrier_said_at).
--   * trail_fare_due_releases is the list of what is still held although its permission ended.
--     It is worked out from the records, so a hold that lands late is on it too, and so is a payment
--     whose creation the processor never answered. Whoever takes a row asks the processor to cancel
--     and reads the answer back. Nothing here says it is released.
--   * trail_fare_pending_payers tells who has to hear, when a trip ends for them, that a payment
--     they started may still go through, and who has not been told yet.
--
-- Unchanged: 4385's file, its mark and its definition of pending; what each withdrawal refuses; every
-- signature, owner and grant; the budget snapshot the claim compares; disputes, refunds, the
-- journal and payouts. A payment ended here is never charged again: one payment per booking and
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
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695')
  ) AS v(owner, definer, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4395): % is not the definition 4385 left', item.owner;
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
  ADD COLUMN IF NOT EXISTS news_told text;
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
  'What this pays for, kept because the review can be deleted with its trip: a digest of issuer and occurrence, and for a ride also when it may leave. Null: it could not be worked out.';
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

-- A payment that was captured and whose money all went back: refunded, or lost in a dispute. The latest
-- report counts, so a refund that failed later is not one. Of each dispute, the state that stands.
-- `asked`: what was asked back counts as well, as long as the answer to one of those requests is not on record.
CREATE FUNCTION public.trail_fare_returned(instruction_id uuid, asked boolean DEFAULT false) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT coalesce((SELECT o.captured > 0 AND o.captured <= greatest(o.refunded,CASE WHEN $2 THEN (SELECT sum(c.amount_minor)
     + (SELECT coalesce(sum(m.minor),0) FROM public.trail_posted_fare_movements m WHERE m.instruction = $1 AND m.kind = 'refund')
    FROM public.trail_fare_credit_requests c WHERE c.instruction = $1 AND c.no_effect_event IS NULL AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m
     WHERE m.instruction = $1 AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor)) END) + coalesce((SELECT sum(d.amount_minor) FROM (
    SELECT DISTINCT ON (k.processor,k.dispute) k.state,k.amount_minor FROM public.trail_fare_disputes k WHERE k.instruction = $1
     ORDER BY k.processor,k.dispute,k.state_rank DESC,(k.state='lost') DESC,k.provider_time DESC) d WHERE d.state='lost'),0)
  FROM public.trail_fare_observations o WHERE o.instruction = $1
  ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1),false);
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
-- still refuse. Not a case of the one above, which says that a hold is of no use: this one may still be.
CREATE FUNCTION public.trail_fare_share_unsettled(payer_id uuid, quote uuid, line integer) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_bookings b JOIN public.trail_fare_instructions g ON g.issuer = b.issuer AND g.booking = b.booking
  WHERE b.quote_id = $2 AND b.line_index = $3 AND g.payer <> $1 AND g.claimed_at IS NOT NULL
   AND ((g.withdrawn_at IS NOT NULL AND NOT public.trail_fare_settled(g.id) AND NOT public.trail_fare_payment_ended(g.id))
    OR (public.trail_fare_returned(g.id,true) AND NOT public.trail_fare_returned(g.id))));
$$;

-- By its last answer, the carrier does not stand by the terms this permission is for.
CREATE FUNCTION public.trail_fare_terms_changed(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g WHERE g.id = $1 AND (g.carrier_until <> g.valid_until
  OR g.carrier_terms <> jsonb_build_array(g.issuer,g.booking,g.native_receipt,g.material->'settlement')));
$$;

-- What one fare pays for, whatever its booking is called. A service is the issuer's own name for the occurrence.
-- A ride has no such name: it is the provider, the two places and the times it may leave.
CREATE FUNCTION public.trail_fare_activity(version_id uuid, line integer, payer_id uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 WITH v AS (SELECT r.binding,q.legs,jsonb_array_length(q.legs) AS n FROM public.trail_itinerary_versions w
   JOIN public.trail_itinerary_quotes q ON q.id = w.quote JOIN public.trail_itinerary_requests r ON r.id = q.request WHERE w.id = $1),
 ride AS (SELECT l.leg, CASE WHEN l.leg->'from_stop' = v.binding->'origin_stop' THEN v.binding->'origin' ELSE
     (SELECT coalesce(s#>'{booking_service,movement,end_place}',s->'place') FROM jsonb_array_elements(v.binding->'stops') s WHERE s->'stop' = l.leg->'from_stop') END AS a,
    CASE WHEN l.leg->'to_stop' = v.binding->'return_stop' THEN v.binding->'origin' ELSE
     (SELECT s->'place' FROM jsonb_array_elements(v.binding->'stops') s WHERE s->'stop' = l.leg->'to_stop') END AS b
   FROM v CROSS JOIN LATERAL (SELECT v.legs->$2 AS leg) l WHERE $2 < v.n
  UNION ALL SELECT f.leg,f.terms->'from_place',f.terms->'to_place' FROM public.trail_private_fares($1) f WHERE f.person = $3 AND (f.leg->>'line')::integer = $2),
 named AS (SELECT jsonb_build_array('service',x.s->'issuer',x.s->'occurrence') AS name, NULL::jsonb AS departs
   FROM v CROSS JOIN LATERAL (SELECT v.binding->'stops'->($2-v.n)->'booking_service' AS s) x WHERE $2 >= v.n AND x.s ? 'occurrence'
  UNION ALL SELECT jsonb_build_array('ride',leg->'provider',leg->'mode',a,b),jsonb_build_array(leg->'depart_from',leg->'depart_until') FROM ride)
 SELECT jsonb_build_object('is',encode(sha256(convert_to(name::text,'UTF8')),'hex'),'departs',departs) FROM named LIMIT 1;
$$;

-- Another payment of this payer for the same activity, from other fares, that stands in the way of a charge:
-- 'pending' may still be taken, 'taken' was and did not go back in full. Neither is said of one that is only
-- held: without a claim it cannot be taken, and its claim asks the same question. Two fares of one review
-- were agreed to together, so they are never each other's.
CREATE FUNCTION public.trail_fare_earlier(payer_id uuid, quote uuid, activity jsonb) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN bool_or(NOT x.settled) THEN 'pending' WHEN bool_or(x.settled) THEN 'taken' END
 FROM (SELECT public.trail_fare_settled(g.id) AS settled FROM public.trail_fare_instructions g
  WHERE g.payer = $1 AND g.quote_id <> $2 AND g.activity->>'is' = $3->>'is' AND g.claimed_at IS NOT NULL
   AND ($3->'departs' = 'null' OR ((g.activity#>>'{departs,0}')::bigint <= ($3#>>'{departs,1}')::bigint AND ($3#>>'{departs,0}')::bigint <= (g.activity#>>'{departs,1}')::bigint))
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
    ELSE public.trail_fare_payment_ended(h.id) OR public.trail_fare_returned(h.id) OR public.trail_fare_over(h.id) END);
$$;

-- A permission of the same payer for the same activity, from other fares, waits for this payment.
CREATE FUNCTION public.trail_fare_blocks_new(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g JOIN public.trail_fare_instructions h ON h.payer = g.payer AND h.quote_id <> g.quote_id
   AND h.activity->>'is' = g.activity->>'is'
  WHERE g.id = $1 AND (public.trail_fare_share(g.id) = 'taken' OR (g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id)))
   AND (g.activity->'departs' = 'null' OR ((g.activity#>>'{departs,0}')::bigint <= (h.activity#>>'{departs,1}')::bigint AND (h.activity#>>'{departs,0}')::bigint <= (g.activity#>>'{departs,1}')::bigint))
   AND h.withdrawn_at IS NULL AND h.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(h.id) AND NOT public.trail_fare_over(h.id));
$$;

-- What the payer has to hear about this payment although they did nothing themselves.
--   others_unpaid  they paid, and somebody else's share cannot follow
--   hold_ended     the processor ended the payment by itself: the hold ran out. Nothing was taken
--   share_ended    their share is on hold, and somebody else's has ended, so it is not charged
--   time_over      their share is on hold, and the time to pay the shared fare passed first
CREATE FUNCTION public.trail_fare_news(instruction_id uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT CASE WHEN public.trail_fare_others_unpaid(g.id) THEN 'others_unpaid'
  WHEN g.withdrawn_at IS NOT NULL OR g.void_requested_at IS NOT NULL THEN NULL
  WHEN public.trail_fare_settled(g.id) THEN CASE WHEN public.trail_fare_payment_ended(g.id) THEN 'hold_ended' END
  WHEN g.capture_claimed_at IS NOT NULL OR NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction = g.id AND o.state = 'requires_capture') THEN NULL
  WHEN public.trail_fare_share_ended(g.payer,g.quote_id,g.line_index) THEN 'share_ended'
  WHEN g.valid_until <= extract(epoch FROM statement_timestamp()) AND (SELECT count(*) FROM public.trail_fare_bookings b CROSS JOIN LATERAL jsonb_each_text(b.invoice->'shares') s
    WHERE b.issuer = g.issuer AND b.booking = g.booking AND s.value::numeric > 0) > 1 THEN 'time_over' END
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

-- For a payment withdrawal that is being confirmed, in its transaction and under its trip lock.
CREATE FUNCTION public.trail_fare_end_permission(payer_id uuid, target uuid, request uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET withdrawn_at=statement_timestamp()
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND g.claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
   AND g.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(g.id);
$$;

-- The same for withdrawals that the text before this file confirmed. Only where the payer's last word on
-- paying for that review was a withdrawal. One whose capture was started was not confirmed.
CREATE FUNCTION public.trail_fare_end_withdrawn() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET withdrawn_at=statement_timestamp()
 FROM (SELECT h.id FROM public.trail_fare_instructions h
  WHERE h.claimed_at IS NOT NULL AND h.withdrawn_at IS NULL AND h.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(h.id)
   AND (SELECT d.action FROM public.trail_itinerary_decisions d JOIN public.trail_itinerary_versions v ON v.id=d.version
     JOIN public.trail_itinerary_quotes q ON q.id=v.quote
     WHERE q.request=h.request_id AND d.person=h.payer AND d.action IN ('approve','approve_payment','withdraw','withdraw_payment','decline_payment')
     ORDER BY d.decided_at DESC,d.revision DESC LIMIT 1) IN ('withdraw','withdraw_payment','decline_payment')
  FOR UPDATE OF h SKIP LOCKED) due
 WHERE g.id=due.id;
$$;

CREATE OR REPLACE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb; again uuid; ended timestamptz; mine public.trail_fare_instructions; earlier text;
BEGIN
 IF op IN ('withdraw','request_cancel') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  -- Also after a release was asked for: that withdrew the permission, and the capture can still land.
  IF op='withdraw' AND p->>'instruction' IS NOT NULL AND
    public.trail_fare_capture_pending(actor,target,request_id,(p->>'instruction')::uuid) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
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
 -- A charge. First nothing else of this payer's may stand in its way, then everybody's share has to be ready. Claims
 -- on two trips hold two trip locks, so every payer of the fare is locked for this activity as well, always in one order.
 IF op='claim' AND (p->>'purpose'='capture' OR (p->>'purpose' IS DISTINCT FROM 'hold' AND EXISTS(SELECT FROM public.trail_fare_observations o
   WHERE o.instruction=(p->>'instruction')::uuid AND o.state='requires_capture'))) THEN
  SELECT * INTO mine FROM public.trail_fare_instructions g WHERE g.id=(p->>'instruction')::uuid AND g.payer=actor;
  PERFORM pg_advisory_xact_lock(k.key) FROM (SELECT DISTINCT hashtextextended(g.payer::text||(g.activity->>'is'),4395) AS key FROM public.trail_fare_instructions g
   WHERE g.issuer=mine.issuer AND g.booking=mine.booking AND g.activity IS NOT NULL ORDER BY 1) k;
  earlier:=public.trail_fare_earlier(actor,mine.quote_id,mine.activity);
  IF earlier IS NOT NULL THEN RETURN jsonb_build_object('error','earlier_payment','earlier',earlier); END IF;
  IF public.trail_fare_share_waiting(NULL,mine.quote_id,mine.line_index) THEN RETURN '{"error":"share_waiting"}'; END IF;
 END IF;
 -- What the carrier confirms now, noted on every payment of the fare, also when the answer below is a conflict
 -- because of it. `other_terms`: it confirms this fare, and not for what the review says. No more to check then.
 IF op='observe' THEN
  IF public.trail_fare_context(actor,target,request_id)->>'quote' IS DISTINCT FROM p->>'quote' THEN RETURN '{"error":"conflict"}'; END IF;
  UPDATE public.trail_fare_instructions g SET carrier_terms=said.terms,carrier_said_at=statement_timestamp(),carrier_until=CASE WHEN g.payer=actor THEN coalesce(said.ends,g.carrier_until) ELSE g.carrier_until END
   FROM public.trail_fare_bookings b, (SELECT CASE WHEN p?'other_terms' THEN '[]' ELSE jsonb_build_array(p->'issuer',p->'booking',p->'receipt',p->'settlement') END AS terms,
    CASE WHEN NOT p?'other_terms' THEN (p->>'until')::bigint END AS ends) said
   WHERE b.quote_id=(p->>'quote')::uuid AND b.line_index=(p->>'line')::integer AND g.issuer=b.issuer AND g.booking=b.booking
    AND (g.carrier_terms IS DISTINCT FROM said.terms OR (g.payer=actor AND said.ends IS DISTINCT FROM g.carrier_until)
     OR g.carrier_said_at IS NULL OR g.carrier_said_at<statement_timestamp()-interval '1 minute');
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
  IF public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false$new$),
  ($old$   revision=revision+1 WHERE version=v.id AND person=actor;
 ELSE RETURN conflict; END IF;$old$,
   $new$   revision=revision+1 WHERE version=v.id AND person=actor;
  IF op IN ('withdraw_payment','decline_payment') THEN PERFORM public.trail_fare_end_permission(actor,target,r.id); END IF;
 ELSE RETURN conflict; END IF;$new$),
  ($old$  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM$old$,
   $new$  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'all')::boolean THEN
   RETURN '{"error":"payment_ended"}';
  END IF;
  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'none_left')::boolean THEN
   RETURN '{"error":"share_ended"}';
  END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM$new$),
  ($old$   'can_allocate',actor=r.viewer AND$old$,
   $new$   'payment_sent',is_payer AND public.trail_fare_sent(actor,target,r.id),
   'payment_pending',public.trail_fare_capture_pending(actor,target,r.id,NULL),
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
-- somebody to settle them: the others' shares cannot follow (`others_unpaid`), or the payer's new fare for the
-- same activity waits for the money to go back (`blocks_new_fare`). Those end with a refund, not with a cancellation.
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
  'carrier_answered_at',coalesce(g.carrier_said_at,g.created_at),'taken',public.trail_fare_settled(g.id),'others_unpaid',public.trail_fare_others_unpaid(g.id),'blocks_new_fare',public.trail_fare_blocks_new(g.id),
  'share_waiting',public.trail_fare_share_waiting(g.payer,g.quote_id,g.line_index),'earlier_payment',public.trail_fare_earlier(g.payer,g.quote_id,g.activity))
 FROM public.trail_fare_instructions g LEFT JOIN public.trail_fare_intent_links l ON l.instruction=g.id
 WHERE g.claimed_at IS NOT NULL AND ($1 IS NULL OR g.id>$1) AND CASE WHEN public.trail_fare_settled(g.id)
   THEN public.trail_fare_others_unpaid(g.id) OR public.trail_fare_blocks_new(g.id)
   ELSE g.capture_claimed_at IS NOT NULL OR g.withdrawn_at IS NOT NULL OR public.trail_fare_over(g.id) END
 ORDER BY g.id LIMIT 50;
$$;

-- An operator asks to cancel one of those. The payment keeps who asked first and under which case; the
-- admin access log has every request. It says nothing about the outcome, and it refuses a payment whose
-- permission still stands and can still be used.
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
 IF g.claimed_at IS NULL OR (g.capture_claimed_at IS NULL AND g.withdrawn_at IS NULL AND NOT public.trail_fare_over(g.id)) THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_fare_instructions i SET withdrawn_at=coalesce(i.withdrawn_at,statement_timestamp()),
  cancel_requested_at=coalesce(i.cancel_requested_at,statement_timestamp()),
  operator_canceled_at=coalesce(i.operator_canceled_at,statement_timestamp()),
  operator_case=CASE WHEN i.operator_canceled_at IS NULL THEN case_ref ELSE i.operator_case END,
  operator_canceled_by=CASE WHEN i.operator_canceled_at IS NULL THEN operator ELSE i.operator_canceled_by END WHERE i.id=g.id;
 RETURN scope;
END; $$;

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
 public.trail_fare_due_releases(integer,uuid), public.trail_fare_open_payments(uuid),
 public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
-- The review runs as its caller, the service role.
GRANT EXECUTE ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid), public.trail_fare_due_releases(integer,uuid),
 public.trail_fare_sent(uuid,uuid,uuid), public.trail_fare_ended(uuid,uuid), public.trail_fare_unreleased(),
 public.trail_fare_due_reads(integer), public.trail_fare_untold_news(), public.trail_fare_news_told(uuid,text),
 public.trail_fare_open_payments(uuid), public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid), public.trail_fare_payer_told(uuid,uuid) TO service_role;

-- What was withdrawn before this file, and what each payment is for. Nobody else can use the table until this commits.
SELECT public.trail_fare_end_withdrawn();
UPDATE public.trail_fare_instructions g SET activity=public.trail_fare_activity(g.version_id,g.line_index,g.payer) WHERE g.activity IS NULL;

DO $post$
DECLARE item record; role_name text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false, '0a2629ba061cb577ed8ba8b517353d7c8b82e1c0685905478cc46f19a4dee3b7'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, true, 'c2ece6d50e29af5f1c7643948277ea783c6e8b3987f8b1b5b062320b152a6400'),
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
    ('public.trail_fare_payer_told(uuid,uuid)', true, true, NULL)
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
      AND attname IN ('capture_claimed_at','cancel_requested_at','operator_canceled_at','release_tried_at','payer_told_at','hold_read_at','carrier_said_at')
      AND atttypid = 'timestamptz'::regtype) <> 7 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record its capture claim, its cancellation, its release, its notice, its last reading or the carrier''s last answer';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.trail_fare_instructions'::regclass AND NOT attisdropped
      AND (attname, atttypid) IN (('carrier_terms','jsonb'::regtype), ('carrier_until','bigint'::regtype), ('activity','jsonb'::regtype), ('news_told','text'::regtype))) <> 4 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record what the carrier confirms, what it is for or what its payer was told';
  END IF;
END $post$;
COMMIT;
