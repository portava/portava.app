-- 4394 · One safe path for monthly Buddy payouts (Payments owner, 2026-12-18).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4394
-- was free on every branch and worktree checked on 2026-12-18. It needs 4344,
-- 4386 and 4392, replaces rab_dispatch_guard of 4386, and nothing else.
--
-- THE GAP. Two workers can send a payout. Release writes a mark on the row
-- before it asks the provider, and never asks again on its own. Draft PR 827
-- (migration 4082) keeps a clock and asks again for 23 hours. Together they can
-- pay one month twice, and 4082 also stops release from correcting an amount
-- (finding N21). An administrator could also declare a payout paid or failed
-- with no proof of either.
--
-- THE RULE (owner, 2026-12-18).
--   * Release's worker and its 23-hour policy stay. The path of PR 827 is shut,
--     also when 4082 is applied after this file, and whoever calls it.
--   * Every payout that was planned or held before this file may have been sent:
--     it is marked, it waits from now, and nobody sends it again.
--   * Finance settles a marked payout from what the provider says, never from
--     what the operator says. After the 23 hours in which a worker may send:
--       pending, in_transit, paid, failed, canceled   exactly one payout at the
--                  provider carries this payout's reference, and that is its state
--       not_sent   every payout of the account was read, none carries the
--                  reference, none without one has the same amount, and 24 hours
--                  have passed since the mark. The payout ends as canceled, and a
--                  later month pays its charges under a new key.
--     Anything else is refused and changes nothing.
--   * No payout is sent until the database owner has enabled payouts, and that is
--     refused while any payout may have been sent or any dispute is not settled.
--
-- THE RECORD. Every decision and every switch is one row, never changed and
-- never deleted. Money is not booked here: the API server books it under the
-- same journal keys as the provider's own event.
--
-- WHAT IT CANNOT DO. A server older than release's worker sends without writing
-- here first. Stop those servers, and replace the provider's key, before this is
-- applied and again before payouts are enabled.
--
-- DEPLOY ORDER. Apply before the worker that calls it. From then on every worker
-- is refused the mark, and so sends nothing, until payouts are enabled:
--   SELECT * FROM public.rab_payout_findings();
--   SELECT public.rab_enable_payouts('<who decided this>', '<why>');
-- Rollback: db/rollback/2026-12-18-4394-rab-single-payout-path-rollback.sql.
BEGIN;
SET LOCAL lock_timeout='3s';
-- First, so that no worker marks, claims or plans a payout while this goes in.
LOCK TABLE public.rent_buddy_monthly_payouts IN ACCESS EXCLUSIVE MODE;

DO $pre$
BEGIN
 IF to_regprocedure('public.rab_finance_operator(uuid)') IS NULL OR to_regprocedure('public.rab_finance_record_append_only()') IS NULL
    OR to_regprocedure('public.rab_require_settled_disputes()') IS NULL
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4394): 4344 and 4392 must be applied first.'; END IF;
 -- Replaced below, so it must be the one the new one was written from.
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rab_dispatch_guard()')) IS DISTINCT FROM 'befd9e33206cd4e562597133b18ed065'
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4394): rab_dispatch_guard is not the one 4386 made.'; END IF;
END $pre$;

-- ── The path of PR 827 ───────────────────────────────────────────────────────
-- Its clock is read through to_jsonb, so this works whether or not the column is
-- there. The name sorts last: it has the last word after 4386's and 4082's own.
-- 4082 fills the clock itself, as the owner, and that is marked and not refused.
CREATE FUNCTION public.zz_rab_payout_clock_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE was text; clock text:=to_jsonb(NEW)->>'first_dispatch_attempted_at';
BEGIN
 IF TG_OP='UPDATE' THEN was:=to_jsonb(OLD)->>'first_dispatch_attempted_at'; END IF;
 IF clock IS NULL AND was IS NULL THEN RETURN NEW; END IF;
 IF (current_user='service_role' OR current_setting('role',true)='service_role')
    -- Its first claim moves the clock. Its next one leaves it as it is, and shows only as planned and still planned.
    AND (clock IS DISTINCT FROM was OR (NEW.state='planned' AND OLD.state='planned' AND NEW.payout_ref IS NULL)) THEN
   RAISE EXCEPTION 'payout dispatch belongs to the release worker' USING ERRCODE='23514';
 END IF;
 IF clock IS NOT NULL AND NEW.state IN ('planned','held') AND NEW.payout_ref IS NULL THEN
   -- Finance waits from the mark, so a new mark starts the wait.
   IF TG_OP='INSERT' OR OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' THEN NEW.updated_at:=clock_timestamp(); END IF;
   NEW.failure_code:='no_answer_recorded';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_rab_payout_clock_fence BEFORE INSERT OR UPDATE ON public.rent_buddy_monthly_payouts
 FOR EACH ROW EXECUTE FUNCTION public.zz_rab_payout_clock_fence();

DO $claim$
BEGIN
 IF to_regprocedure('public.claim_rent_buddy_payout_dispatch(uuid,timestamp with time zone)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $claim$;

-- ── The switch ───────────────────────────────────────────────────────────────
CREATE TABLE public.rab_payout_switch (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 enabled boolean NOT NULL,
 changed_by text NOT NULL CHECK(length(trim(changed_by)) BETWEEN 2 AND 200),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 2000),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.rab_payout_switch IS
 '4394: who enabled or disabled Buddy payouts, when and why. The last row counts; with none, payouts are off. Append only.';
ALTER TABLE public.rab_payout_switch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payout_switch FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.rab_payout_switch_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rps_append_only BEFORE UPDATE OR DELETE ON public.rab_payout_switch
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rps_no_truncate BEFORE TRUNCATE ON public.rab_payout_switch
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

CREATE FUNCTION public.rab_payouts_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT s.enabled FROM public.rab_payout_switch s ORDER BY s.id DESC LIMIT 1),false)
$$;

-- Every payout that may have left and that nobody has settled.
CREATE FUNCTION public.rab_payout_findings() RETURNS TABLE(payout_id uuid,state text,finding text,since timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT p.id,p.state,'payout_outcome_unknown',p.updated_at FROM public.rent_buddy_monthly_payouts p
  WHERE p.state IN ('planned','held') AND p.payout_ref IS NULL
    AND (p.failure_code='no_answer_recorded' OR to_jsonb(p)->>'first_dispatch_attempted_at' IS NOT NULL)
  ORDER BY p.updated_at,p.id
$$;

-- True when this call changed it, false when it already was so. A worker that is writing its mark holds the same lock:
-- once a call has returned, every later mark sees it.
CREATE FUNCTION public.rab_enable_payouts(p_by text,p_reason text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE open_ bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_payout_switch',0));
 IF public.rab_payouts_enabled() THEN RETURN false; END IF;
 PERFORM public.rab_require_settled_disputes();
 SELECT count(*) INTO open_ FROM public.rab_payout_findings();
 IF open_>0 THEN
  RAISE EXCEPTION 'Payouts stay off: % may have been sent and nobody has settled it.',open_ USING ERRCODE='RB409',
   HINT='SELECT * FROM public.rab_payout_findings() names each one. Settle them with src/scripts/reconcile-payout.';
 END IF;
 INSERT INTO public.rab_payout_switch(enabled,changed_by,reason) VALUES(true,trim(p_by),trim(p_reason));
 RETURN true;
END $$;

CREATE FUNCTION public.rab_disable_payouts(p_by text,p_reason text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_payout_switch',0));
 IF NOT public.rab_payouts_enabled() THEN RETURN false; END IF;
 INSERT INTO public.rab_payout_switch(enabled,changed_by,reason) VALUES(false,trim(p_by),trim(p_reason));
 RETURN true;
END $$;

-- ── The record of Finance's decisions ────────────────────────────────────────
CREATE TABLE public.rab_payout_reconciliations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 payout_id uuid NOT NULL REFERENCES public.rent_buddy_monthly_payouts(id) ON DELETE RESTRICT,
 outcome text NOT NULL CHECK(outcome IN ('pending','in_transit','paid','failed','canceled','not_sent')),
 payout_ref text,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 2000),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 previous jsonb NOT NULL CHECK(jsonb_typeof(previous)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT rpr_once UNIQUE(payout_id,outcome),
 CONSTRAINT rpr_reference CHECK((outcome='not_sent')=(payout_ref IS NULL))
);
COMMENT ON TABLE public.rab_payout_reconciliations IS
 '4394: every Finance settlement of a Buddy payout, with the operator, the reason and what the provider said. Append only.';
ALTER TABLE public.rab_payout_reconciliations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payout_reconciliations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payout_reconciliations TO service_role;
CREATE TRIGGER rpr_append_only BEFORE UPDATE OR DELETE ON public.rab_payout_reconciliations
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rpr_no_truncate BEFORE TRUNCATE ON public.rab_payout_reconciliations
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

-- ── The guard of 4386 ────────────────────────────────────────────────────────
-- As it was, and: a resolution needs Finance's record beside it, a held payout can be resolved, a payout can be found
-- not to have been sent, and a worker writes its mark only while payouts are enabled.
CREATE OR REPLACE FUNCTION public.rab_dispatch_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.resolution IS NOT NULL AND OLD.resolution IS NULL AND
    (current_user='service_role'
     OR OLD.state NOT IN ('planned','held') OR OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' OR OLD.payout_ref IS NOT NULL
     OR NOT coalesce(CASE NEW.resolution->>'outcome'
          WHEN 'not_sent' THEN NEW.state='canceled' AND NEW.payout_ref IS NULL AND NEW.resolution->>'reference' IS NULL
          ELSE NEW.resolution->>'outcome'=NEW.state AND NEW.resolution->>'reference'=NEW.payout_ref END,false)
     OR coalesce(length(trim(NEW.resolution->>'reason')),0) NOT BETWEEN 5 AND 2000
     OR coalesce(length(NEW.resolution->>'actor'),0)=0 OR NEW.resolution->>'at' IS NULL
     OR NOT EXISTS(SELECT FROM public.rab_payout_reconciliations d WHERE d.payout_id=NEW.id
          AND d.id::text=NEW.resolution->>'reconciliation' AND d.outcome=NEW.resolution->>'outcome' AND d.payout_ref IS NOT DISTINCT FROM NEW.payout_ref)) THEN
   RAISE EXCEPTION 'invalid payout resolution';
 END IF;
 IF OLD.resolution IS NOT NULL AND NEW.resolution IS DISTINCT FROM OLD.resolution THEN
   RAISE EXCEPTION 'payout resolution is immutable';
 END IF;
 IF NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code THEN
   IF current_user='service_role' OR current_setting('role',true)='service_role' THEN
     PERFORM pg_advisory_xact_lock_shared(hashtextextended('rab_payout_switch',0));
     IF NOT public.rab_payouts_enabled() THEN RAISE EXCEPTION 'payouts_not_enabled'; END IF;
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
   IF NEW.adjustment_minor <> public.rab_payout_balance(NEW.recipient_party_id,NEW.currency,NEW.id) THEN
     RAISE EXCEPTION 'payout balance changed';
   END IF;
 END IF;
 RETURN NEW;
END $$;

-- ── What was planned before ──────────────────────────────────────────────────
-- An older worker may have sent any of these. The guard would compare each with its balance, as for a payout about to be
-- sent, and a Buddy in debt would stop this file. Nothing is sent here, so it stands aside for this one statement.
ALTER TABLE public.rent_buddy_monthly_payouts DISABLE TRIGGER rab_dispatch_guard;
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=clock_timestamp()
 WHERE state IN ('planned','held') AND payout_ref IS NULL;
ALTER TABLE public.rent_buddy_monthly_payouts ENABLE TRIGGER rab_dispatch_guard;

-- ── Finance settles a payout ─────────────────────────────────────────────────
-- Answers {"outcome",…} when the payout now says what the provider says, and {"refused": why} when nothing was changed.
-- `p_seen` is the payout's updated_at from before the provider was read: a payout written since then is read again by the
-- caller, never overwritten with an older answer.
--
-- `p_evidence` is the reading itself, and the outcome is worked out here from it: provider, account, payoutId, livemode,
-- since, matches and unlabelled [{ref,state,amountMinor,currency}], complete, requestIds, checkedAt. `matches` carry this
-- payout's reference; `unlabelled` carry no reference of the platform's. The operator supplies none of it.
-- `p_snapshot` is the provider's payout in the form the server stores, when exactly one carries the reference.
CREATE FUNCTION public.rab_reconcile_payout(p_operator uuid,p_payout uuid,p_reason text,p_seen timestamptz,p_evidence jsonb,p_snapshot jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
 r public.rent_buddy_monthly_payouts; done public.rab_payout_reconciliations; unsent public.rab_payout_reconciliations;
 matches_ jsonb:=p_evidence->'matches'; unlabelled_ jsonb:=p_evidence->'unlabelled'; ours jsonb; ref text; said text; result text; next_state text;
 unanswered boolean; waited interval; written timestamptz;
 iso constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$';
BEGIN
 IF NOT public.rab_finance_operator(p_operator) THEN RETURN '{"refused":"not_a_finance_operator"}'; END IF;
 IF p_payout IS NULL OR p_seen IS NULL OR coalesce(length(trim(p_reason)),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 SELECT * INTO r FROM public.rent_buddy_monthly_payouts WHERE id=p_payout FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF r.updated_at IS DISTINCT FROM p_seen THEN RETURN '{"refused":"payout_changed"}'; END IF;
 SELECT * INTO unsent FROM public.rab_payout_reconciliations WHERE payout_id=r.id AND outcome='not_sent';
 unanswered:=r.state IN ('planned','held') AND r.payout_ref IS NULL AND r.failure_code IS NOT DISTINCT FROM 'no_answer_recorded';
 IF r.state IN ('planned','held','carried_forward') AND NOT unanswered THEN RETURN jsonb_build_object('refused','nothing_was_sent','state',r.state); END IF;
 -- A worker may still send, and the provider still answer it, until 23 hours after the mark (KEY_KEPT_MS in payouts.ts).
 waited:=clock_timestamp()-r.updated_at;
 IF unanswered AND waited<interval '23 hours' THEN RETURN '{"refused":"too_early"}'; END IF;

 -- What was read must be this payout's account, from before it was planned.
 IF NOT coalesce(jsonb_typeof(p_evidence)='object'
   AND p_evidence->>'provider'=r.provider AND p_evidence->>'account'=r.recipient_ref AND p_evidence->>'payoutId'=r.id::text
   AND p_evidence->'livemode'=to_jsonb(r.livemode) AND p_evidence->>'checkedAt' ~ iso AND p_evidence->>'since' ~ iso
   AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0
   AND jsonb_typeof(matches_)='array' AND jsonb_typeof(unlabelled_)='array',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 IF (p_evidence->>'since')::timestamptz>r.created_at
   OR EXISTS(SELECT FROM jsonb_array_elements(matches_||unlabelled_) e WHERE NOT coalesce(length(e->>'ref') BETWEEN 1 AND 255
     AND e->>'state' IN ('pending','in_transit','paid','failed','canceled') AND e->>'amountMinor' ~ '^-?[0-9]{1,15}$'
     AND e->>'currency' ~ '^[A-Z]{3}$',false))
   OR (SELECT count(*)<>count(DISTINCT e->>'ref') FROM jsonb_array_elements(matches_||unlabelled_) e) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 -- A reading proves something only while it is fresh and whole.
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF p_evidence->'complete' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"refused":"not_conclusive","why":"list_incomplete"}'; END IF;
 IF jsonb_array_length(matches_)>1 THEN RETURN '{"refused":"not_conclusive","why":"two_payouts_for_one_record"}'; END IF;

 ours:=matches_->0;
 IF ours IS NOT NULL THEN
  ref:=ours->>'ref'; said:=ours->>'state';
  -- Its charges were let go and may be in another payout by now, so this row cannot take it back.
  IF r.payout_ref IS NULL AND NOT unanswered THEN RETURN jsonb_build_object('refused','found_after_it_was_closed','state',r.state); END IF;
  IF r.payout_ref<>ref THEN RETURN '{"refused":"other_payout_recorded"}'; END IF;
  IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts x WHERE x.payout_ref=ref AND x.id<>r.id) THEN RETURN '{"refused":"belongs_to_another_payout"}'; END IF;
  IF ours->>'amountMinor'<>r.amount_minor::text OR ours->>'currency'<>r.currency THEN RETURN '{"refused":"amount_differs"}'; END IF;
  IF NOT coalesce(p_snapshot->>'payoutRef'=ref AND p_snapshot->>'state'=said AND p_snapshot->>'kind'='payout' AND p_snapshot->>'recipientRef'=r.recipient_ref
    AND p_snapshot#>>'{reference,kind}'='rab_monthly_payout' AND p_snapshot#>>'{reference,id}'=r.id::text
    AND p_snapshot#>>'{amount,amountMinor}'=r.amount_minor::text AND p_snapshot#>>'{amount,currency}'=r.currency
    AND p_snapshot->'livemode'=p_evidence->'livemode',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
  result:=said; next_state:=said;
 ELSE
  IF r.payout_ref IS NOT NULL THEN RETURN '{"refused":"not_conclusive","why":"recorded_payout_not_found"}'; END IF;
  IF unsent.id IS NULL THEN
   IF NOT unanswered THEN RETURN jsonb_build_object('refused','already_closed','state',r.state); END IF;
   -- The hour after the 23 is for a request already on its way and for clocks that differ.
   IF waited<interval '24 hours' THEN RETURN '{"refused":"not_conclusive","why":"window_open"}'; END IF;
   -- It may be this one, made by hand or with its reference taken off.
   IF EXISTS(SELECT FROM jsonb_array_elements(unlabelled_) e WHERE e->>'amountMinor'=r.amount_minor::text AND e->>'currency'=r.currency)
     THEN RETURN '{"refused":"not_conclusive","why":"unexplained_payout"}'; END IF;
  END IF;
  result:='not_sent'; next_state:='canceled';
 END IF;

 SELECT * INTO done FROM public.rab_payout_reconciliations WHERE payout_id=r.id AND outcome=result;
 IF r.state=next_state AND r.payout_ref IS NOT DISTINCT FROM ref THEN
  -- Already so, by the provider's event or by an earlier run. Nothing is decided, so nothing is added to the history.
  RETURN jsonb_build_object('outcome',result,'state',r.state,'reconciliationId',done.id,'replayed',true);
 END IF;
 -- An ended payout let its charges go, and a paid one does not go back to being on its way.
 IF r.state IN ('failed','returned','canceled') OR r.state='paid' AND next_state IN ('pending','in_transit')
  THEN RETURN jsonb_build_object('refused','already_closed','state',r.state); END IF;
 IF done.id IS NOT NULL THEN RETURN jsonb_build_object('refused','already_decided','reconciliationId',done.id); END IF;

 INSERT INTO public.rab_payout_reconciliations(payout_id,outcome,payout_ref,operator_id,reason,evidence,previous)
 VALUES(r.id,result,ref,p_operator,trim(p_reason),p_evidence,
   jsonb_strip_nulls(jsonb_build_object('firstDispatchAttemptedAt',to_jsonb(r)->>'first_dispatch_attempted_at'))
   ||jsonb_build_object('state',r.state,'payoutRef',r.payout_ref,'failureCode',r.failure_code,'updatedAt',r.updated_at)) RETURNING * INTO done;
 written:=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond');
 UPDATE public.rent_buddy_monthly_payouts SET state=next_state,payout_ref=ref,
   failure_code=CASE WHEN result='not_sent' THEN 'not_sent' ELSE p_snapshot->>'failureCode' END,
   last_snapshot=CASE WHEN result='not_sent' THEN last_snapshot ELSE p_snapshot END,
   -- Written once, for the payout nobody had an answer to. Later decisions are in the record only.
   resolution=CASE WHEN unanswered THEN jsonb_build_object('outcome',result,'reference',ref,'reason',done.reason,'actor',p_operator,
     'at',to_char(done.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'reconciliation',done.id) ELSE resolution END,
   updated_at=written WHERE id=r.id;
 RETURN jsonb_build_object('outcome',result,'state',next_state,'reconciliationId',done.id,'replayed',false);
END $$;

REVOKE ALL ON FUNCTION public.zz_rab_payout_clock_fence(),public.rab_payouts_enabled(),public.rab_payout_findings(),
 public.rab_enable_payouts(text,text),public.rab_disable_payouts(text,text),
 public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_payouts_enabled(),public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb) TO service_role;

DO $post$
DECLARE api text; t text; f text;
BEGIN
 IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts WHERE state IN ('planned','held') AND payout_ref IS NULL AND failure_code IS DISTINCT FROM 'no_answer_recorded')
   THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): a payout planned before this file is not marked.'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass AND tgenabled='O'
      AND tgname IN ('rab_dispatch_guard','zz_rab_payout_clock_fence'))<>2 THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): a payout trigger is not on.'; END IF;
 IF (SELECT max(tgname COLLATE "C") FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass AND NOT tgisinternal)<>'zz_rab_payout_clock_fence'
   THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): the fence does not run last.'; END IF;
 IF public.rab_payouts_enabled() THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): payouts are on.'; END IF;
 FOREACH t IN ARRAY ARRAY['public.rab_payout_switch','public.rab_payout_reconciliations'] LOOP
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=t::regclass) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % has no row security.',t; END IF;
  FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF has_table_privilege(api,t,'INSERT') OR has_table_privilege(api,t,'UPDATE') OR has_table_privilege(api,t,'DELETE') OR has_table_privilege(api,t,'TRUNCATE')
     THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % can write %.',api,t; END IF;
  END LOOP;
 END LOOP;
 FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  FOREACH f IN ARRAY ARRAY['public.rab_enable_payouts(text,text)','public.rab_disable_payouts(text,text)','public.rab_payout_findings()'] LOOP
   IF has_function_privilege(api,f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % can call %.',api,f; END IF;
  END LOOP;
  IF api<>'service_role' AND (has_function_privilege(api,'public.rab_payouts_enabled()','EXECUTE')
    OR has_function_privilege(api,'public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb)','EXECUTE'))
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % can call a Finance function.',api; END IF;
 END LOOP;
END $post$;
COMMIT;
