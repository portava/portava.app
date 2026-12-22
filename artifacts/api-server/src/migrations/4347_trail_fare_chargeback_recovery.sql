BEGIN;
-- 4347 · Every lost trail fare dispute reaches the journal (Payments owner, 2026-12-16).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4347
-- was free on every branch and worktree checked on 2026-12-16. It depends on
-- 3821/3822 (journal), 4278 (fares) and 4320 (disputes), and replaces nothing
-- but 4320's recorder. 4320 itself is unchanged.
--
-- THE DEFECT. 4320's worker records a lost dispute, answers 200 and marks the
-- event processed, but posts no chargeback. A redelivery of that event is a
-- duplicate and stops there, so upgrading the worker does not repair it.
--
-- THE CHANGE
--   trail_fare_losses()            every recorded loss, with what the journal
--       says about it. The journal key is computed here exactly as the worker
--       computes it, so "posted" is read from the journal, never from a flag.
--   trail_unposted_fare_losses()   the owed losses, a page at a time, for the
--       owner's recovery run (src/scripts/recoverTrailChargebacks.ts). A run
--       needs no webhook, keeps no state of its own and can be repeated.
--   trail_post_fare_chargeback()   the only way the worker books one. It takes
--       the lock the recorder takes, checks the loss again and posts it, in one
--       transaction: a report that commits first holds the loss, and one that
--       comes later finds it posted and leaves that posting alone.
--   trail_record_fare_dispute()    names the fare to charge back, or why the
--       loss is held. A worker that does not say it posts losses is refused a
--       lost dispute AFTER it is recorded, so it answers 503 and the processor
--       sends the event again: it can no longer acknowledge a loss unposted.
--
-- HELD, never posted, for a person to settle (no debit is inferred):
--   conflicting_reports  the dispute was also reported won, or lost for another amount
--   exceeds_fare         this fare's losses together exceed the fare
--   journal_differs      the journal holds something else under this dispute's key
--   fare_differs         the recorded loss no longer fits the stored instruction
-- A held or lost dispute withholds credit and refuses a refund, as under 4320.
--
-- NOT DONE HERE: no recovery from a buddy, no second refund, no payout change,
-- no future deduction. Losses older than 4320 were never recorded (that worker
-- ignored them), so nothing here can find them: compare with the processor.
--
-- SEQUENCE
--   1. Apply 4347. The previous worker may still run: its lost disputes are
--      recorded and refused from this point on.
--   2. Deploy the worker that posts losses. Ahead of 4347 the service client's
--      v2 capability check refuses its dispute writes, and nothing is acknowledged.
--   3. Wait until no previous worker runs. A call it began before step 1 can
--      still commit an unposted loss.
--   4. Run the recovery. Repeat it until it reports nothing owed.
-- Rollback: db/rollback/2026-12-16-4347-trail-fare-chargeback-recovery-rollback.sql.
-- Re-applying this file is safe: it creates functions only.

DO $pre$
BEGIN
 IF to_regclass('public.trail_fare_disputes') IS NULL OR to_regprocedure('public.trail_record_fare_dispute(text,jsonb)') IS NULL
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4347): 4320 is not applied.'; END IF;
 IF to_regprocedure('public.payment_post_transaction(jsonb)') IS NULL
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4347): the payment journal (3821, 3822) is not applied.'; END IF;
END $pre$;

-- One row per dispute that any closed report calls lost. Private to this file's
-- functions: it names payers. `only_fare` NULL reads every fare.
CREATE OR REPLACE FUNCTION public.trail_fare_losses(only_fare uuid)
RETURNS TABLE(processor text,recipient text,dispute text,instruction uuid,payer uuid,trip uuid,amount_minor bigint,currency text,
 at timestamptz,journal_key text,status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH closed AS (
  SELECT d.processor,d.dispute,d.instruction,count(DISTINCT (d.state,d.amount_minor,d.currency)) AS reports,
   max(d.provider_time) FILTER (WHERE d.state='lost') AS at,
   (array_agg(d.amount_minor ORDER BY d.provider_time DESC) FILTER (WHERE d.state='lost'))[1] AS minor,
   (array_agg(d.currency ORDER BY d.provider_time DESC) FILTER (WHERE d.state='lost'))[1] AS unit
  FROM public.trail_fare_disputes d WHERE d.state IN ('won','lost') AND (only_fare IS NULL OR d.instruction=only_fare)
  GROUP BY d.processor,d.dispute,d.instruction HAVING bool_or(d.state='lost')
 ), keyed AS (
  SELECT c.*,l.recipient,g.payer,g.trip_id,(g.material->>'amount_minor')::bigint AS fare,
   l.processor=c.processor AND g.claimed_at IS NOT NULL AND g.material->>'currency'=c.unit AND c.minor<=(g.material->>'amount_minor')::bigint AS fits,
   -- rankingDigest([processor, recipient, dispute, 'chargeback']): planFareChargeback in trailFareAuthority.ts.
   encode(sha256(convert_to('['||to_json(c.processor)::text||','||coalesce(to_json(l.recipient)::text,'null')||','
     ||to_json(c.dispute)::text||',"chargeback"]','UTF8')),'hex') AS key
  FROM closed c JOIN public.trail_fare_instructions g ON g.id=c.instruction
  JOIN public.trail_fare_intent_links l ON l.instruction=c.instruction
 ), journal AS (
  SELECT k.*,t.id IS NOT NULL AS journaled,coalesce(t.kind='chargeback' AND NOT t.livemode AND t.currency=k.unit
    AND t.original_currency=k.unit AND t.original_amount_minor=k.minor AND t.cause_kind='booking' AND t.cause_id=k.instruction::text
    AND t.subject_kind='trip' AND t.subject_id=k.trip_id::text
    -- The payer's receivable took the debit and the processor's clearing gave the money up. An erased payer leaves no profile.
    AND (SELECT count(*)=2 AND count(DISTINCT a.account_type)=2 AND bool_and(CASE a.account_type
      WHEN 'user_receivable' THEN e.amount_minor=-k.minor AND (p.profile_id IS NULL OR p.profile_id=k.payer)
      WHEN 'processor_clearing' THEN e.amount_minor=k.minor AND p.label=k.processor ELSE false END)
     FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id
     JOIN public.payment_parties p ON p.id=a.owner_id WHERE e.transaction_id=t.id),false) AS same,
   (SELECT coalesce(sum(b.original_amount_minor),0) FROM public.payment_transactions b WHERE b.scope='trail_fare' AND b.kind='chargeback'
     AND b.cause_kind='booking' AND b.cause_id=k.instruction::text) AS charged_back
  FROM keyed k LEFT JOIN public.payment_transactions t ON t.scope='trail_fare' AND t.idempotency_key=k.key
 )
 SELECT j.processor,j.recipient,j.dispute,j.instruction,j.payer,j.trip_id,j.minor,j.unit,j.at,j.key,CASE
   WHEN j.reports>1 THEN 'conflicting_reports'
   WHEN j.journaled THEN CASE WHEN j.same THEN 'posted' ELSE 'journal_differs' END
   WHEN j.fits IS NOT TRUE THEN 'fare_differs'
   -- All of this fare's unposted losses are held together, so the order they arrive or post in never decides which one is booked.
   WHEN j.charged_back+sum(j.minor) FILTER (WHERE NOT j.journaled AND j.reports=1) OVER (PARTITION BY j.instruction)>j.fare THEN 'exceeds_fare'
   ELSE 'owed' END
 FROM journal j;
$$;
REVOKE ALL ON FUNCTION public.trail_fare_losses(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- What the recovery run reads. The cursor is the journal key, so a loss the
-- journal refuses does not hide the ones after it. `held` names fares, not people.
CREATE OR REPLACE FUNCTION public.trail_unposted_fare_losses(after_key text,page integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH every AS MATERIALIZED (SELECT * FROM public.trail_fare_losses(NULL)),
 owed AS (SELECT e.* FROM every e WHERE e.status='owed' AND (after_key IS NULL OR e.journal_key>after_key)
  ORDER BY e.journal_key LIMIT least(greatest(coalesce(page,100),1),200))
 SELECT jsonb_build_object(
  'losses',(SELECT coalesce(jsonb_agg(jsonb_build_object('processor',o.processor,'recipient',o.recipient,'dispute',o.dispute,
    'journal_key',o.journal_key,'amount_minor',o.amount_minor,'currency',o.currency,'at',o.at,
    'chargeback',jsonb_build_object('instruction',o.instruction,'payer',o.payer,'trip',o.trip)) ORDER BY o.journal_key),'[]') FROM owed o),
  'owed',(SELECT count(*) FROM every WHERE status='owed'),'posted',(SELECT count(*) FROM every WHERE status='posted'),
  'held',(SELECT coalesce(jsonb_agg(jsonb_build_object('fare',h.instruction,'reason',h.status) ORDER BY h.journal_key),'[]')
    FROM every h WHERE h.status NOT IN ('owed','posted')));
$$;
REVOKE ALL ON FUNCTION public.trail_unposted_fare_losses(text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_unposted_fare_losses(text,integer) TO service_role;

-- Takes what payment_post_transaction takes. The loss is read after the lock, and
-- again after the posting, which must then be exactly that loss: its fare,
-- payer, trip, processor, amount and currency. Anything else rolls back.
-- A loss already posted is a replay. A held one is answered, never booked.
CREATE OR REPLACE FUNCTION public.trail_post_fare_chargeback(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE fare uuid; trip uuid; standing text; result jsonb;
BEGIN
 IF p->>'cause_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
  SELECT g.id,g.trip_id INTO fare,trip FROM public.trail_fare_instructions g WHERE g.id=(p->>'cause_id')::uuid;
 END IF;
 IF fare IS NULL THEN RAISE EXCEPTION 'payment_invalid_request: no_such_fare' USING ERRCODE='PL422'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 PERFORM 1 FROM public.trail_fare_instructions g WHERE g.id=fare FOR UPDATE;
 SELECT x.status INTO standing FROM public.trail_fare_losses(fare) x WHERE x.journal_key=p->>'idempotency_key';
 IF standing IS NULL THEN RAISE EXCEPTION 'payment_invalid_request: no_recorded_loss' USING ERRCODE='PL422'; END IF;
 IF standing NOT IN ('owed','posted') THEN RETURN jsonb_build_object('held',standing); END IF;
 result:=public.payment_post_transaction(p);
 SELECT x.status INTO standing FROM public.trail_fare_losses(fare) x WHERE x.journal_key=p->>'idempotency_key';
 IF standing IS DISTINCT FROM 'posted' THEN RAISE EXCEPTION 'payment_invalid_request: not_the_recorded_loss' USING ERRCODE='PL422'; END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.trail_post_fare_chargeback(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_post_fare_chargeback(jsonb) TO service_role;

-- 4320's recorder: the same checks, lock and row. Only its answer to a lost dispute changes.
CREATE OR REPLACE FUNCTION public.trail_record_fare_dispute(provider text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE link public.trail_fare_intent_links; fare public.trail_fare_instructions; at timestamptz;
 claimed text:=p->>'state'; amount bigint; unit text:=p#>>'{amount,currency}'; result jsonb; loss record;
BEGIN
 IF NOT coalesce(length(trim(provider)) BETWEEN 1 AND 128 AND length(trim(p->>'disputeRef')) BETWEEN 1 AND 256
   AND length(trim(p->>'intentRef')) BETWEEN 1 AND 256 AND claimed IN ('needs_response','under_review','won','lost')
   AND jsonb_typeof(p#>'{amount,amountMinor}')='number' AND p#>>'{amount,amountMinor}' ~ '^[1-9][0-9]{0,15}$'
   AND unit ~ '^[A-Z]{3}$' AND jsonb_typeof(p->'recipientRef') IN ('null','string')
   AND jsonb_typeof(p->'updatedAt')='string',false) THEN RETURN '{"error":"invalid"}'; END IF;
 BEGIN at:=(p->>'updatedAt')::timestamptz;
 EXCEPTION WHEN others THEN RETURN '{"error":"invalid"}'; END;
 amount:=(p#>>'{amount,amountMinor}')::bigint;
 SELECT * INTO link FROM public.trail_fare_intent_links l WHERE l.processor=provider AND l.intent=p->>'intentRef'
   AND l.recipient IS NOT DISTINCT FROM p->>'recipientRef';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction;
 PERFORM pg_advisory_xact_lock(hashtextextended(fare.trip_id::text,4104));
 SELECT * INTO fare FROM public.trail_fare_instructions g WHERE g.id=link.instruction FOR UPDATE;
 IF fare.claimed_at IS NULL OR fare.material->>'currency' IS DISTINCT FROM unit
   OR amount>(fare.material->>'amount_minor')::bigint
   OR EXISTS(SELECT FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
     AND d.instruction<>link.instruction) THEN RETURN '{"error":"mismatch"}'; END IF;
 INSERT INTO public.trail_fare_disputes VALUES(link.instruction,provider,p->>'disputeRef',at,
   CASE claimed WHEN 'needs_response' THEN 0 WHEN 'under_review' THEN 1 ELSE 2 END,claimed,amount,unit) ON CONFLICT DO NOTHING;
 SELECT jsonb_build_object('state',d.state,'amount_minor',d.amount_minor,'currency',d.currency,'at',d.provider_time) INTO result
   FROM public.trail_fare_disputes d WHERE d.processor=provider AND d.dispute=p->>'disputeRef'
   ORDER BY d.state_rank DESC,(d.state='lost') DESC,d.provider_time DESC LIMIT 1;
 IF result->>'state'<>'lost' THEN RETURN result; END IF;
 -- The row above stays. The caller must not acknowledge a loss it will not post.
 IF p->'postsLoss' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"error":"worker_outdated"}'; END IF;
 SELECT x.* INTO STRICT loss FROM public.trail_fare_losses(link.instruction) x WHERE x.processor=provider AND x.dispute=p->>'disputeRef';
 RETURN result||CASE WHEN loss.status IN ('owed','posted') THEN jsonb_build_object('chargeback',
   jsonb_build_object('instruction',link.instruction,'payer',fare.payer,'trip',fare.trip_id)) ELSE jsonb_build_object('held',loss.status) END;
END; $$;
REVOKE ALL ON FUNCTION public.trail_record_fare_dispute(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_record_fare_dispute(text,jsonb) TO service_role;

DO $post$
DECLARE api text;
BEGIN
 FOREACH api IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF has_function_privilege(api,'public.trail_fare_losses(uuid)','EXECUTE') OR has_function_privilege(api,'public.trail_unposted_fare_losses(text,integer)','EXECUTE')
    OR has_function_privilege(api,'public.trail_record_fare_dispute(text,jsonb)','EXECUTE') OR has_function_privilege(api,'public.trail_post_fare_chargeback(jsonb)','EXECUTE')
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4347): % can call a fare dispute function.',api; END IF;
 END LOOP;
 IF has_function_privilege('service_role','public.trail_fare_losses(uuid)','EXECUTE')
   THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4347): service_role can read payers through trail_fare_losses.'; END IF;
 IF NOT has_function_privilege('service_role','public.trail_unposted_fare_losses(text,integer)','EXECUTE')
   OR NOT has_function_privilege('service_role','public.trail_record_fare_dispute(text,jsonb)','EXECUTE')
   OR NOT has_function_privilege('service_role','public.trail_post_fare_chargeback(jsonb)','EXECUTE')
   THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4347): service_role cannot run the recorder, the recovery read or the posting.'; END IF;
END $post$;
COMMIT;
