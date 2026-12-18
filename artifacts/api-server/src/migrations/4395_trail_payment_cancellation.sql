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
--   * trail_fare_due_releases is the list of what is still held although its permission ended.
--     It is worked out from the records, so a hold that lands late is on it too. Whoever takes a
--     row asks the processor to cancel and reads the answer back. Nothing here says it is released.
--   * trail_fare_pending_payers tells who has to hear, when a trip ends for them, that a payment
--     they started may still go through.
--
-- Unchanged: 4385's file, its mark and its definition of pending; what each door refuses; every
-- signature, owner and grant; the budget snapshot the claim compares; disputes, refunds, the
-- journal and payouts. A payment ended here is never charged again: one payment per booking and
-- payer, and the processor does not take a cancelled one.
--
-- Apply after 4385. Nothing between the two touches what this replaces. No drain: a process from before this file
-- keeps its answers, and what it leaves held is on the list. Roll back BEFORE 4385, whose own
-- rollback refuses while these definitions are installed.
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
  ADD COLUMN IF NOT EXISTS release_tries integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.trail_fare_instructions.cancel_requested_at IS
  'When the payer or an operator first asked to cancel a payment already sent to the processor. A request, never an outcome.';
COMMENT ON COLUMN public.trail_fare_instructions.operator_case IS
  'The operator''s opaque case reference. Never a name, a message or card details.';

-- Money was captured, or the processor cancelled the payment. The same definition as 4385's.
CREATE FUNCTION public.trail_fare_settled(instruction_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_observations o
  WHERE o.instruction = $1 AND (o.captured > 0 OR o.state = 'canceled'));
$$;

-- For a payment withdrawal that is being confirmed, in its transaction and under its trip lock.
CREATE FUNCTION public.trail_fare_end_permission(payer_id uuid, target uuid, request uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET withdrawn_at=statement_timestamp()
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND g.claimed_at IS NOT NULL AND g.withdrawn_at IS NULL
   AND g.capture_claimed_at IS NULL AND NOT public.trail_fare_settled(g.id);
$$;

CREATE OR REPLACE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb;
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
 -- A request to cancel ends the permission as a withdrawal does. Its answer is the payment's own row.
 result:=public.trail_fare_instruction_unfenced(actor,target,request_id,CASE WHEN op='request_cancel' THEN 'withdraw' ELSE op END,p);
 IF op='claim' AND NOT result?'error' AND p->>'purpose' IS DISTINCT FROM 'hold' THEN
  UPDATE public.trail_fare_instructions g SET capture_claimed_at=statement_timestamp()
   WHERE g.id=(result->>'id')::uuid AND g.capture_claimed_at IS NULL
   AND (p->>'purpose'='capture' OR EXISTS(SELECT FROM public.trail_fare_observations o
     WHERE o.instruction=g.id AND o.state='requires_capture'));
 ELSIF op IN ('history','page','withdraw','request_void','request_cancel') AND result?'instructions' THEN
  SELECT jsonb_set(result,'{instructions}',coalesce(jsonb_agg(x.row||jsonb_build_object('capture_pending',
    public.trail_fare_capture_pending(actor,target,(x.row->>'request')::uuid,(x.row->>'id')::uuid),
    'cancel_requested',(SELECT g.cancel_requested_at IS NOT NULL FROM public.trail_fare_instructions g
      WHERE g.id=(x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
   INTO result FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
 END IF;
 RETURN result;
END; $$;

-- Both review answers that confirm a payment withdrawal, and the whole review's whether or not it can confirm one.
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
 ELSE RETURN conflict; END IF;$new$)
 ) AS v(source, replacement) LOOP
  IF length(body)-length(replace(body,change.source,''))<>length(change.source) THEN
   RAISE EXCEPTION '4395: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.source,change.replacement);
 END LOOP;
 EXECUTE body;
END $patch$;

-- Payments whose permission ended and that the processor has not said it captured or cancelled.
-- Taking a row only spaces out the tries. `only_instruction` asks about one of them, at any time.
CREATE FUNCTION public.trail_fare_due_releases(most integer, only_instruction uuid) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 UPDATE public.trail_fare_instructions g SET release_tried_at=statement_timestamp(),release_tries=g.release_tries+1
 FROM (SELECT h.id FROM public.trail_fare_instructions h JOIN public.trail_fare_intent_links l ON l.instruction=h.id
  WHERE h.withdrawn_at IS NOT NULL AND ($2 IS NULL OR h.id=$2) AND NOT public.trail_fare_settled(h.id)
   AND ($2 IS NOT NULL OR h.release_tried_at IS NULL OR
    h.release_tried_at<=statement_timestamp()-least(interval '30 seconds'*power(2,least(h.release_tries,12)),interval '1 hour'))
  ORDER BY h.release_tried_at NULLS FIRST,h.withdrawn_at,h.id
  LIMIT least(greatest($1,0),100) FOR UPDATE OF h SKIP LOCKED) due
 WHERE g.id=due.id
 RETURNING jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id);
$$;

-- For operators: payments with no outcome whose capture was started or whose permission ended.
-- `linked` false means that the processor's reference never came back. Only its webhook can bring it.
CREATE FUNCTION public.trail_fare_open_payments(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('instruction',g.id,'trip',g.trip_id,'request',g.request_id,'payer',g.payer,'provider',g.issuer,
  'amount',g.material->'amount_minor','currency',g.material->'currency','linked',l.instruction IS NOT NULL,
  'capture_started_at',g.capture_claimed_at,'permission_ended_at',g.withdrawn_at,'cancel_requested_at',g.cancel_requested_at,
  'operator_canceled_at',g.operator_canceled_at,'operator_case',g.operator_case,'release_tries',g.release_tries,'release_tried_at',g.release_tried_at,
  'last_verified',(SELECT jsonb_build_object('at',o.provider_time,'state',o.state) FROM public.trail_fare_observations o
   WHERE o.instruction=g.id ORDER BY o.provider_time DESC,o.state_rank DESC LIMIT 1))
 FROM public.trail_fare_instructions g LEFT JOIN public.trail_fare_intent_links l ON l.instruction=g.id
 WHERE g.claimed_at IS NOT NULL AND (g.capture_claimed_at IS NOT NULL OR g.withdrawn_at IS NOT NULL)
  AND ($1 IS NULL OR g.id>$1) AND NOT public.trail_fare_settled(g.id)
 ORDER BY g.id LIMIT 50;
$$;

-- An operator asks to cancel one of those. It records who asked and under which case, once. It says
-- nothing about the outcome, and it refuses a payment that nobody withdrew and no capture was started for.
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
 IF g.claimed_at IS NULL OR (g.capture_claimed_at IS NULL AND g.withdrawn_at IS NULL) THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_fare_instructions i SET withdrawn_at=coalesce(i.withdrawn_at,statement_timestamp()),
  cancel_requested_at=coalesce(i.cancel_requested_at,statement_timestamp()),
  operator_canceled_at=coalesce(i.operator_canceled_at,statement_timestamp()),
  operator_case=CASE WHEN i.operator_canceled_at IS NULL THEN case_ref ELSE i.operator_case END,
  operator_canceled_by=CASE WHEN i.operator_canceled_at IS NULL THEN operator ELSE i.operator_canceled_by END WHERE i.id=g.id;
 RETURN scope;
END; $$;

-- Whose payment for this trip was started and has no outcome. For telling each of them, and only them.
CREATE FUNCTION public.trail_fare_pending_payers(target uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT DISTINCT g.payer FROM public.trail_fare_instructions g
  WHERE g.trip_id=$1 AND g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
$$;

REVOKE ALL ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid),
 public.trail_fare_due_releases(integer,uuid), public.trail_fare_open_payments(uuid),
 public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;
-- The review runs as its caller, the service role.
GRANT EXECUTE ON FUNCTION public.trail_fare_settled(uuid), public.trail_fare_end_permission(uuid,uuid,uuid), public.trail_fare_due_releases(integer,uuid),
 public.trail_fare_open_payments(uuid), public.trail_fare_operator_cancel(uuid,uuid,text), public.trail_fare_pending_payers(uuid) TO service_role;

DO $post$
DECLARE item record; role_name text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false, '99e5e2e165a7db8c965eed2862b7bf0fd7ce6d500859e5db2d3c9f68e5bbd15f'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, true, 'f6bef3d8e3fc56ba9e41ac562378ad59efb2bed85dffba0c54aa11c49e62db55'),
    ('public.trail_fare_settled(uuid)', true, true, NULL),
    ('public.trail_fare_end_permission(uuid,uuid,uuid)', true, true, NULL),
    ('public.trail_fare_due_releases(integer,uuid)', true, true, NULL),
    ('public.trail_fare_open_payments(uuid)', true, true, NULL),
    ('public.trail_fare_operator_cancel(uuid,uuid,text)', true, true, NULL),
    ('public.trail_fare_pending_payers(uuid)', true, true, NULL)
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
      AND attname IN ('capture_claimed_at','cancel_requested_at','operator_canceled_at','release_tried_at')
      AND atttypid = 'timestamptz'::regtype) <> 4 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4395): a payment cannot record its capture claim, its cancellation or its release';
  END IF;
END $post$;
COMMIT;
