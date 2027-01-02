-- 4394 · One safe path for monthly Buddy payouts (Payments owner, 2026-12-18).
-- THE NUMBER IS PROVISIONAL. Shared migration numbering belongs to Codex; 4394
-- was free on every branch and worktree checked on 2026-12-18. It needs 4344,
-- 4386, 4392 and 4393. It replaces rab_dispatch_guard of 4386, and lets 4386's one
-- exception in payment_post_transaction cover a payout that is paid again.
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
--   * Every payout that was closed before this file without the provider's
--     reference, or on an administrator's word, may have been paid: it needs
--     proof, and its Buddy gets no other payout until there is some.
--   * Any administrator settles a payout, from what the provider says and never
--     from what they say. A marked one waits for the 23 hours in which a worker
--     may send. Then:
--       pending, in_transit, paid, failed, canceled   exactly one payout at the
--                  provider carries this payout's reference, and that is its
--                  state, whatever was recorded here without proof. One that
--                  failed or was canceled does not count beside one that did not
--       not_sent   every payout of the account was read, none carries the
--                  reference, none without one took the same amount, and 24 hours
--                  have passed since it was last written. The payout ends as
--                  canceled, and a later month pays its charges under a new key.
--     Anything else is refused and changes nothing.
--   * No payout is sent until the database owner has enabled payouts. That is
--     refused while any dispute is not settled, and while any payout may have
--     been sent or needs proof, unless the owner sets that one aside by name.
--     One that is set aside stays blocked: it never stops the other Buddies. The
--     same goes for a charge whose loss or books do not agree with its record.
--   * A payout leaves only while the journal owes its Buddy that much.
--   * A payout that the provider paid after its money had come back is booked as
--     paid again, under a key of its own (payoutSettlement.ts).
--
-- THE RECORD. Every decision and every switch is one row, never changed and
-- never deleted. Money is not booked here: the API server books it under the
-- same journal keys as the provider's own event.
--
-- WHAT IT CANNOT DO. The server on main sends without writing here first. Stop
-- those servers, and replace the provider's key, before this is applied and again
-- before payouts are enabled. When one of them closes a payout, that payout needs
-- proof, unless it was marked less than 23 hours ago and the refusal is one that the
-- provider keeps under the key: then it had given the first request the same answer.
-- When one of them only sends, nothing here shows it until the provider's event
-- arrives: compare each account.
--
-- DEPLOY ORDER. Apply before the worker that calls it. From then on every worker
-- that writes first, an older one too, is refused and so sends nothing, until
-- payouts are enabled:
--   SELECT * FROM public.rab_payout_findings();
--   SELECT public.rab_enable_payouts('<who decided this>', '<why>');
-- Rollback: db/rollback/2026-12-18-4394-rab-single-payout-path-rollback.sql.
BEGIN;
SET LOCAL lock_timeout='3s';
-- First, so that no worker marks, claims or plans a payout while this goes in.
LOCK TABLE public.rent_buddy_monthly_payouts IN ACCESS EXCLUSIVE MODE;

DO $pre$
BEGIN
 IF to_regprocedure('public.rab_finance_record_append_only()') IS NULL OR to_regprocedure('public.rab_require_settled_disputes()') IS NULL
    OR to_regprocedure('public.rab_journal_payable(uuid,text,uuid)') IS NULL OR to_regprocedure('public.rab_loss_findings()') IS NULL
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4394): 4344, 4392 and 4393 must be applied first.'; END IF;
 -- Replaced below, so it must be the one the new one was written from.
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.rab_dispatch_guard()')) IS DISTINCT FROM 'befd9e33206cd4e562597133b18ed065'
   THEN RAISE EXCEPTION 'PRECONDITION FAILED (4394): rab_dispatch_guard is not the one 4386 made.'; END IF;
END $pre$;

ALTER TABLE public.rent_buddy_monthly_payouts ADD COLUMN proof_needed text
 CONSTRAINT rbmp_proof_needed CHECK(proof_needed IN ('closed_without_reference','closed_on_a_statement','reported_after_it_was_closed')),
 ADD COLUMN asked_at timestamptz,ADD COLUMN carried_payment_ids uuid[] NOT NULL DEFAULT '{}',ADD COLUMN refunds_counted jsonb,ADD COLUMN settled jsonb;
COMMENT ON COLUMN public.rent_buddy_monthly_payouts.proof_needed IS
 '4394: this payout was closed and nobody proved how it ended. Only what the provider says clears it. Until then its Buddy gets no other payout.';
COMMENT ON COLUMN public.rent_buddy_monthly_payouts.asked_at IS
 '4394: when a worker marked this payout as about to be sent, while the mark stands. Null for a mark that no worker wrote: nobody knows when that one was first sent.';
COMMENT ON COLUMN public.rent_buddy_monthly_payouts.carried_payment_ids IS
 '4394: the charges of a plan that was taken back. They are booking_payment_ids again if the provider says that it left after all. Empty for one taken back before 4394: nothing says what that one was to pay.';
COMMENT ON COLUMN public.rent_buddy_monthly_payouts.settled IS
 '4394: this payout''s amount, charge by charge: what each charge of the Buddy had for them when it was last marked as about to be sent, less what the payouts before it had settled for that charge. Below zero for what it held back. Null for one that no worker marked: nobody knows.';
COMMENT ON COLUMN public.rent_buddy_monthly_payouts.refunds_counted IS
 '4394: for each charge, when this payout was last marked as about to be sent, what it pays for that charge, and what had been refunded and what of Portava''s fee was back by then. What went back since was paid out to the Buddy. Null for one that no worker marked: nobody knows.';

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
   -- Settling waits from the mark, so a new mark starts the wait.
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
 changed_by text NOT NULL CHECK(length(btrim(changed_by,E' \t\r\n')) BETWEEN 2 AND 200),
 reason text NOT NULL CHECK(length(btrim(reason,E' \t\r\n')) BETWEEN 5 AND 2000),
 set_aside uuid[] NOT NULL DEFAULT '{}',
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.rab_payout_switch IS
 '4394: who enabled or disabled Buddy payouts, when and why, and what the owner left unsettled. The last row counts; with none, payouts are off. Append only.';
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

-- Every payout that may have left and that nobody has settled, every charge (4393) whose share of a loss or whose books are
-- not what its row says, so that a payout with it could be too much, and every charge with an unsettled dispute (4344's
-- findings). One that the owner set aside is still listed.
CREATE FUNCTION public.rab_payout_findings() RETURNS TABLE(record uuid,state text,finding text,since timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT p.id,p.state,coalesce(p.proof_needed,'payout_outcome_unknown'),p.updated_at FROM public.rent_buddy_monthly_payouts p
  WHERE p.proof_needed IS NOT NULL OR p.state IN ('planned','held') AND p.payout_ref IS NULL
    AND (p.failure_code='no_answer_recorded' OR to_jsonb(p)->>'first_dispatch_attempted_at' IS NOT NULL)
 UNION ALL SELECT c.id,c.state::text,f.finding,c.updated_at FROM public.rab_loss_findings() f JOIN public.rent_buddy_booking_payments c ON c.id=f.record
  WHERE f.finding IN ('loss_share_not_booked','journal_differs_from_payment')
 UNION ALL SELECT d.payment_id,coalesce(c.state::text,'no_such_payment'),d.finding,c.updated_at FROM public.rab_dispute_findings() d LEFT JOIN public.rent_buddy_booking_payments c ON c.id=d.payment_id
 ORDER BY 4,1,3
$$;

-- True when this call changed it, false when it already was so. A worker that is writing its mark holds the same lock:
-- once a call has returned, every later mark sees it.
--
-- `p_set_aside` names the records that the owner leaves unsettled. A payout stays blocked, by its mark or by the proof it
-- needs. What a disputed charge holds stays held (4393). Any other charge is blocked by nothing but the journal, which no
-- payout may exceed. This call is the record of who decided that. It must name them all, and nothing else.
CREATE FUNCTION public.rab_enable_payouts(p_by text,p_reason text,p_set_aside uuid[] DEFAULT '{}') RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE open_ bigint; named bigint;
BEGIN
 -- The table first, as a worker takes the two. Nobody is writing a payout while they are counted.
 LOCK TABLE public.rent_buddy_monthly_payouts IN SHARE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_payout_switch',0));
 IF public.rab_payouts_enabled() THEN RETURN false; END IF;
 SELECT count(DISTINCT f.record) FILTER(WHERE f.record=ANY(p_set_aside)),count(DISTINCT f.record) FILTER(WHERE f.record=ANY(p_set_aside) IS NOT TRUE)
  INTO named,open_ FROM public.rab_payout_findings() f;
 IF named IS DISTINCT FROM cardinality(p_set_aside) THEN
  RAISE EXCEPTION 'Payouts stay off: a record to set aside is not one that is open, or is named twice.' USING ERRCODE='RB409';
 END IF;
 IF open_>0 THEN
  RAISE EXCEPTION 'Payouts stay off: nobody has settled % of the records that payouts depend on.',open_ USING ERRCODE='RB409',
   HINT='SELECT * FROM public.rab_payout_findings() names each one. src/scripts/reconcile-payout.md says how to settle them.';
 END IF;
 INSERT INTO public.rab_payout_switch(enabled,changed_by,reason,set_aside) VALUES(true,btrim(p_by,E' \t\r\n'),btrim(p_reason,E' \t\r\n'),p_set_aside);
 RETURN true;
END $$;

CREATE FUNCTION public.rab_disable_payouts(p_by text,p_reason text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_payout_switch',0));
 IF NOT public.rab_payouts_enabled() THEN RETURN false; END IF;
 INSERT INTO public.rab_payout_switch(enabled,changed_by,reason) VALUES(false,btrim(p_by,E' \t\r\n'),btrim(p_reason,E' \t\r\n'));
 RETURN true;
END $$;

-- ── The record of every settlement ───────────────────────────────────────────
CREATE TABLE public.rab_payout_reconciliations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 payout_id uuid NOT NULL REFERENCES public.rent_buddy_monthly_payouts(id) ON DELETE RESTRICT,
 outcome text NOT NULL CHECK(outcome IN ('pending','in_transit','paid','failed','canceled','not_sent')),
 payout_ref text,
 operator_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason,E' \t\r\n')) BETWEEN 5 AND 2000),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 previous jsonb NOT NULL CHECK(jsonb_typeof(previous)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT rpr_reference CHECK((outcome='not_sent')=(payout_ref IS NULL))
);
COMMENT ON TABLE public.rab_payout_reconciliations IS
 '4394: every settlement of a Buddy payout, with the administrator, the reason and what the provider said. Append only.';
-- One decision for a payout as it was read, whoever makes it.
CREATE UNIQUE INDEX rpr_once ON public.rab_payout_reconciliations(payout_id,(previous->>'updatedAt'));
ALTER TABLE public.rab_payout_reconciliations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payout_reconciliations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payout_reconciliations TO service_role;
CREATE TRIGGER rpr_append_only BEFORE UPDATE OR DELETE ON public.rab_payout_reconciliations
 FOR EACH ROW EXECUTE FUNCTION public.rab_finance_record_append_only();
CREATE TRIGGER rpr_no_truncate BEFORE TRUNCATE ON public.rab_payout_reconciliations
 FOR EACH STATEMENT EXECUTE FUNCTION public.rab_finance_record_append_only();

-- ── The guard of 4386 ────────────────────────────────────────────────────────
-- As it was, and: a resolution needs the record of exactly that beside it, which is also the only thing that replaces an
-- administrator's statement; a worker writes its mark only while payouts are enabled; and no payout leaves that the journal
-- does not owe, whatever the rows add up to.
CREATE OR REPLACE FUNCTION public.rab_dispatch_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 IF NEW.resolution IS DISTINCT FROM OLD.resolution THEN
  IF OLD.resolution->>'reconciliation' IS NOT NULL THEN RAISE EXCEPTION 'payout resolution is immutable'; END IF;
  IF current_user='service_role'
     OR NOT coalesce(CASE NEW.resolution->>'outcome'
          WHEN 'not_sent' THEN NEW.state='canceled' AND NEW.payout_ref IS NULL AND NEW.resolution->>'reference' IS NULL
          ELSE NEW.resolution->>'outcome'=NEW.state AND NEW.resolution->>'reference'=NEW.payout_ref END,false)
     OR coalesce(length(trim(NEW.resolution->>'reason')),0) NOT BETWEEN 5 AND 2000
     OR coalesce(length(NEW.resolution->>'actor'),0)=0 OR NEW.resolution->>'at' IS NULL
     OR NOT EXISTS(SELECT FROM public.rab_payout_reconciliations d WHERE d.payout_id=NEW.id
          AND d.id::text=NEW.resolution->>'reconciliation' AND d.outcome=NEW.resolution->>'outcome' AND d.payout_ref IS NOT DISTINCT FROM NEW.payout_ref) THEN
   RAISE EXCEPTION 'invalid payout resolution';
  END IF;
 END IF;
 IF NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code THEN
   IF current_user='service_role' OR current_setting('role',true)='service_role' THEN
     PERFORM pg_advisory_xact_lock_shared(hashtextextended('rab_payout_switch',0));
     IF NOT public.rab_payouts_enabled() THEN RAISE EXCEPTION 'payouts_not_enabled'; END IF;
     -- Its charges were let go and may be in this payout, so it would be paid twice.
     IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts x WHERE x.recipient_party_id=NEW.recipient_party_id AND x.proof_needed IS NOT NULL)
       THEN RAISE EXCEPTION 'earlier_payout_not_settled'; END IF;
     -- Settling waits from the worker's own time, so a slow clock would shorten the wait. A fast one only makes it longer.
     IF NEW.updated_at<clock_timestamp()-interval '10 minutes' THEN RAISE EXCEPTION 'server_clock_is_slow'; END IF;
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
   IF NEW.adjustment_minor <> public.rab_payout_balance(NEW.recipient_party_id,NEW.currency,NEW.id) THEN
     RAISE EXCEPTION 'payout balance changed';
   END IF;
   IF NEW.amount_minor>public.rab_journal_payable(NEW.recipient_party_id,NEW.currency,NEW.id) THEN RAISE EXCEPTION 'journal_does_not_cover_payout'; END IF;
 END IF;
 RETURN NEW;
END $$;

-- ── What an API server may write ─────────────────────────────────────────────
-- Every server writes as service_role, the older ones too. rab_reconcile_payout runs as its owner, and checks more than this.
CREATE FUNCTION public.rab_payout_api_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 IF current_user<>'service_role' THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.state NOT IN ('planned','carried_forward') OR NEW.payout_ref IS NOT NULL OR NEW.failure_code IS NOT NULL
     OR NEW.resolution IS NOT NULL OR NEW.proof_needed IS NOT NULL OR NEW.asked_at IS NOT NULL OR NEW.carried_payment_ids<>'{}' OR NEW.refunds_counted IS NOT NULL OR NEW.settled IS NOT NULL
    THEN RAISE EXCEPTION 'a new payout is a plan and nothing else' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.proof_needed IS DISTINCT FROM OLD.proof_needed THEN RAISE EXCEPTION 'only the provider''s records prove a payout' USING ERRCODE='23514'; END IF;
 IF NEW.carried_payment_ids<>OLD.carried_payment_ids THEN RAISE EXCEPTION 'only the database says what a payout carried' USING ERRCODE='23514'; END IF;
 -- A plan that is taken back gives up its charges (takePlanBack in payouts.ts). A server may have sent it before that without
 -- writing it here, and only these charges then say what was paid twice. Kept here, so that every server's take-back keeps them.
 IF OLD.state='planned' AND NEW.state='carried_forward' AND NEW.booking_payment_ids='{}' THEN NEW.carried_payment_ids:=OLD.booking_payment_ids; END IF;
 IF NEW.state='paid' AND OLD.state<>'paid' AND NOT coalesce(NEW.last_snapshot->>'payoutRef'=NEW.payout_ref AND NEW.last_snapshot->>'state'='paid',false)
   THEN RAISE EXCEPTION 'a payout is paid only on the provider''s own report of it' USING ERRCODE='23514'; END IF;
 IF OLD.state IN ('planned','held') AND OLD.payout_ref IS NULL AND OLD.failure_code='no_answer_recorded' THEN
  -- A worker from before 4386, or PR 827's, is about to ask again. The provider may have forgotten the key and pay twice.
  -- And only the worker that wrote a mark knows that it sent nothing: one that no worker wrote does not come off.
  IF OLD.state='planned' AND NEW.state='planned' AND NEW.payout_ref IS NULL AND (NEW.failure_code='no_answer_recorded' OR NEW.failure_code IS NULL AND OLD.asked_at IS NULL)
    THEN RAISE EXCEPTION 'payout dispatch belongs to the release worker' USING ERRCODE='23514'; END IF;
  -- What may have been sent keeps its terms, and takes only the provider's answer to it: the payout, or a refusal. Or the
  -- worker that marked it knows that it sent nothing, and takes the mark back.
  IF (NEW.id,NEW.recipient_party_id,NEW.provider,NEW.recipient_ref,NEW.period,NEW.currency,NEW.amount_minor,NEW.adjustment_minor,NEW.booking_payment_ids,NEW.idempotency_key,NEW.created_at)
     IS DISTINCT FROM (OLD.id,OLD.recipient_party_id,OLD.provider,OLD.recipient_ref,OLD.period,OLD.currency,OLD.amount_minor,OLD.adjustment_minor,OLD.booking_payment_ids,OLD.idempotency_key,OLD.created_at)
     OR NOT coalesce(NEW.state='requested' AND NEW.payout_ref IS NOT NULL
       OR OLD.state='planned' AND NEW.payout_ref IS NULL AND (NEW.state='failed' AND NEW.failure_code<>'no_answer_recorded' OR NEW.state='planned' AND NEW.failure_code IS NULL),false)
    THEN RAISE EXCEPTION 'this payout may have been sent: only the answer to it can be recorded' USING ERRCODE='23514'; END IF;
  -- A refusal is the answer to the first request only while the provider still keeps that answer, and only when it is one that
  -- it keeps: the request was looked at and turned down (KEPT_REFUSALS in payouts.ts is the same list). Every other one may be
  -- the answer to a second request. `idempotency_conflict` says that the key was used before. The older servers write
  -- `invalid_request` also for a first request still being worked on and for an answer they could not read, and
  -- `provider_error` when their own key is refused. None of the three says that the first one did not take the money.
  IF NEW.state='failed' AND NOT coalesce(clock_timestamp()-OLD.asked_at<interval '23 hours'
      AND split_part(NEW.failure_code,':',1) IN ('insufficient_balance','recipient_not_eligible','payout_rejected'),false) THEN NEW.proof_needed:='closed_without_reference'; END IF;
 ELSIF OLD.state='planned' AND NEW.state='failed' AND NEW.payout_ref IS NULL THEN
  -- Release's worker fails a payout only from its mark. A server older than it does without, and may have sent it before.
  NEW.proof_needed:='closed_without_reference';
 END IF;
 -- The database says when a worker marked it, and no server.
 NEW.asked_at:=CASE WHEN NEW.failure_code IS DISTINCT FROM 'no_answer_recorded' THEN NULL WHEN OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' THEN clock_timestamp() ELSE OLD.asked_at END;
 NEW.refunds_counted:=OLD.refunds_counted;
 NEW.settled:=OLD.settled;
 IF NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' THEN
  SELECT jsonb_object_agg(p.id,jsonb_build_object('refundedMinor',p.amount_refunded_minor,'feeReturnedMinor',p.platform_fee_refunded_minor,'paidMinor',c.net_minor-c.held_minor,'at',clock_timestamp())) INTO NEW.refunds_counted
   FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.payout_id=NEW.id;
  -- The same sum as rab_payout_position, charge by charge.
  WITH sent AS (SELECT s.id,o.settled,o.booking_payment_ids FROM public.rab_sent_payouts(NEW.recipient_party_id,NEW.currency,NEW.id) s JOIN public.rent_buddy_monthly_payouts o ON o.id=s.id),
   off AS (SELECT w.payment_id,sum(w.standing) AS standing FROM public.rab_write_offs(NEW.recipient_party_id,NEW.currency,NEW.id) w GROUP BY 1)
  SELECT coalesce(jsonb_object_agg(x.id,x.minor) FILTER(WHERE x.minor<>0),'{}') INTO NEW.settled FROM (
   SELECT p.id,CASE WHEN p.payout_id=NEW.id OR p.payout_id IN (SELECT sent.id FROM sent) THEN c.net_minor-c.held_minor ELSE least(c.net_minor,0) END-c.beyond_minor+coalesce((SELECT off.standing FROM off WHERE off.payment_id=p.id),0)
     -coalesce((SELECT sum(CASE WHEN s.settled IS NOT NULL THEN coalesce((s.settled->>p.id::text)::bigint,0) WHEN p.id=ANY(s.booking_payment_ids) THEN public.rab_paid_for(p,s.id) ELSE 0 END) FROM sent s),0) AS minor
    FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.recipient_party_id=NEW.recipient_party_id AND p.currency=NEW.currency) x;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_payout_api_guard BEFORE INSERT OR UPDATE ON public.rent_buddy_monthly_payouts
 FOR EACH ROW EXECUTE FUNCTION public.rab_payout_api_guard();

-- ── Paid again after a return ────────────────────────────────────────────────
-- 4386 lets the journal book a confirmed payout although the Buddy's account goes below zero. The same payout, paid again
-- after its return was booked, has the number of that payment at the end of its key.
DO $again$
DECLARE definition text:=pg_get_functiondef('public.payment_post_transaction(jsonb)'::regprocedure); once text:='v_key=''rabpayout:''||rab_confirmed_payout.id::text||'':paid''';
BEGIN
 IF array_length(string_to_array(definition,once),1)<>2 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4394): payment_post_transaction is not the function 4386 and 4393 left.'; END IF;
 EXECUTE replace(definition,once,'v_key ~ (''^rabpayout:''||rab_confirmed_payout.id::text||'':paid(:[0-9]{1,3})?$'')');
END $again$;

-- ── What was there before ────────────────────────────────────────────────────
-- An older worker may have sent any of these. The guard would compare each with its balance, as for a payout about to be
-- sent, and a Buddy in debt would stop this file. Nothing is sent here, so it stands aside for this one statement.
ALTER TABLE public.rent_buddy_monthly_payouts DISABLE TRIGGER rab_dispatch_guard;
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=clock_timestamp()
 WHERE state IN ('planned','held') AND payout_ref IS NULL;
ALTER TABLE public.rent_buddy_monthly_payouts ENABLE TRIGGER rab_dispatch_guard;
-- An older worker could lose the first answer, ask again, take the refusal of the second request for the answer, and let
-- the charges go. Or take a plan back that it had sent: which charges that one had is on no record, so it has none here.
-- And an administrator could type any reference.
UPDATE public.rent_buddy_monthly_payouts SET proof_needed=CASE WHEN resolution IS NULL THEN 'closed_without_reference' ELSE 'closed_on_a_statement' END
 WHERE resolution IS NOT NULL OR payout_ref IS NULL AND state NOT IN ('planned','held')
   AND (state<>'carried_forward' OR idempotency_key LIKE 'taken-back:%');

-- The provider's own event says that a payout left although it was closed here. Its charges were let go and may be paid again,
-- so it needs proof, and its Buddy gets no other payout until somebody has read the provider (rab_reconcile_payout). Only the
-- code that has checked the event's signature calls this. It settles nothing and clears nothing.
CREATE FUNCTION public.rab_payout_reported(p_payout uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH u AS (UPDATE public.rent_buddy_monthly_payouts SET proof_needed='reported_after_it_was_closed',updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
   WHERE id=p_payout AND proof_needed IS NULL AND state IN ('failed','returned','canceled','carried_forward') RETURNING id)
 SELECT EXISTS(SELECT FROM u)
$$;

-- ── Refunds made by hand after the payout ────────────────────────────────────
-- Somebody can refund a charge in the provider's dashboard after its Buddy was paid for it. That comes off the Buddy's next
-- payouts like a lost dispute (owner, 2026-12-18): the Buddy bears their part, and Portava returns its part of the fee.
-- This lists the charges where it has not, with the fee that has to be back in all (returnRefundFeesOwed in
-- webhookProcessor.ts sends it): what was back for the refunds from before it, and the part for what was refunded since. What
-- had been refunded before that was not paid out, so its fee is not in this, unless that refund failed since.
-- Nothing while it is not known whether the payout arrived: the owner's report names the fee until then.
CREATE FUNCTION public.rab_refund_fees_owed(p_party uuid,p_currency text) RETURNS TABLE(payment_id uuid,intent_ref text,total_minor bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET jit=off AS $$
 SELECT p.id,p.intent_ref,x.total FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_monthly_payouts o ON o.id=p.payout_id
  CROSS JOIN LATERAL (SELECT o.refunds_counted->p.id::text AS c) w CROSS JOIN LATERAL public.rab_refunded_low(p,(w.c->>'at')::timestamptz,(w.c->>'refundedMinor')::bigint,(w.c->>'feeReturnedMinor')::bigint) l
  CROSS JOIN LATERAL public.rab_loss_share(p) n
  CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',l.refunded_minor))) b
  CROSS JOIN LATERAL public.rab_loss_share(jsonb_populate_record(p,jsonb_build_object('amount_refunded_minor',(w.c->>'refundedMinor')::bigint))) m
  -- What was missing when the payout left, less what came back for it since: Finance still has to return that.
  CROSS JOIN LATERAL (SELECT n.fee_target_minor-greatest(0,least(greatest(0,m.fee_target_minor-(w.c->>'feeReturnedMinor')::bigint),b.fee_target_minor)-greatest(0,l.fee_back_minor-(w.c->>'feeReturnedMinor')::bigint)) AS total) x
  WHERE p.recipient_party_id=p_party AND p.currency=p_currency AND p.state IN ('partially_refunded','refunded') AND o.state='paid' AND o.proof_needed IS NULL
   AND w.c IS NOT NULL AND p.amount_refunded_minor>l.refunded_minor AND x.total>p.platform_fee_refunded_minor
$$;

-- ── A charge that two payouts had ────────────────────────────────────────────
-- A payout that is not sent, or that comes back, lets its charges go. One that another payout paid goes back to that one: it
-- was closed here, its charge was planned again, and then it was found to have left after all. Without it nobody could say
-- which charge the Buddy was paid for, and a refund of it would not be told from one made before its payout.
CREATE FUNCTION public.rab_charge_released() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
BEGIN
 SELECT o.id INTO NEW.payout_id FROM public.rab_sent_payouts(NEW.recipient_party_id,NEW.currency,OLD.payout_id) s JOIN public.rent_buddy_monthly_payouts o ON o.id=s.id
  WHERE o.state IN ('requested','pending','in_transit','paid') AND NEW.id=ANY(o.booking_payment_ids) ORDER BY o.created_at,o.id LIMIT 1;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_charge_released BEFORE UPDATE OF payout_id ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (OLD.payout_id IS NOT NULL AND NEW.payout_id IS NULL) EXECUTE FUNCTION public.rab_charge_released();

-- ── An administrator settles a payout ────────────────────────────────────────
-- Answers {"outcome",…} when the payout now says what the provider says, and {"refused": why} when nothing was changed.
-- `p_seen` is the payout's updated_at from before the provider was read: a payout written since then is read again by the
-- caller, never overwritten with an older answer.
--
-- `p_evidence` is the reading itself, and the outcome is worked out here from it: provider, account, payoutId, livemode,
-- since, matches and unlabelled [{ref,state,amountMinor,currency}], complete, requestIds, checkedAt. `matches` carry this
-- payout's reference; `unlabelled` carry no reference of the platform's. The administrator supplies none of it.
-- `p_snapshot` is the provider's payout that settles this one, in the form the server stores.
--
-- Of several that carry the reference, the one that did not fail and was not canceled settles it: the others moved no money.
-- Two such ones settle nothing. When every one failed or was canceled, the one recorded here settles it, or else the first,
-- and only 24 hours after the payout was last written: somebody sent it more than once, and may have sent it again.
--
-- A payout that was closed and then found at the provider takes its true state back. Its charges that are in no other
-- payout come back to it. One that is in another payout was paid twice, and rab_payout_balance then says what the Buddy owes.
--
-- A reference that an administrator typed gives way to the provider's, on this payout and on any other that has it. The other
-- one still needs its proof. A reference that the provider gave never gives way to another record's payout.
CREATE FUNCTION public.rab_reconcile_payout(p_operator uuid,p_payout uuid,p_reason text,p_seen timestamptz,p_evidence jsonb,p_snapshot jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET jit=off AS $$
DECLARE
 r public.rent_buddy_monthly_payouts; done public.rab_payout_reconciliations; reason_ text:=btrim(p_reason,E' \t\r\n');
 matches_ jsonb:=p_evidence->'matches'; unlabelled_ jsonb:=p_evidence->'unlabelled'; ours jsonb; ref text; result text; next_state text;
 unanswered boolean; replayed boolean; live bigint; taken uuid;
 iso constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$';
BEGIN
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=p_operator AND role='admin' AND account_status='active') THEN RETURN '{"refused":"not_an_administrator"}'; END IF;
 IF p_payout IS NULL OR p_seen IS NULL OR coalesce(length(reason_),0) NOT BETWEEN 5 AND 2000 THEN RETURN '{"refused":"invalid_request"}'; END IF;
 -- Two payouts with each other's typed references may be settled at the same moment, and each writes the other one. Locked in
 -- one order, the second waits for the first.
 PERFORM FROM public.rent_buddy_monthly_payouts x WHERE x.id=p_payout OR x.payout_ref IN (SELECT q#>>'{}' FROM jsonb_path_query(p_evidence,'$.matches[*].ref') q) ORDER BY x.id FOR UPDATE;
 SELECT * INTO r FROM public.rent_buddy_monthly_payouts WHERE id=p_payout FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"refused":"not_found"}'; END IF;
 IF r.updated_at IS DISTINCT FROM p_seen THEN RETURN '{"refused":"payout_changed"}'; END IF;
 -- A worker may still send, and the provider still answer it, until 23 hours after the mark (KEY_KEPT_MS in payouts.ts).
 unanswered:=r.state IN ('planned','held') AND r.payout_ref IS NULL AND r.failure_code IS NOT DISTINCT FROM 'no_answer_recorded';
 IF unanswered AND clock_timestamp()-r.updated_at<interval '23 hours' THEN RETURN '{"refused":"too_early"}'; END IF;

 -- What was read must be this payout's account, from before it was planned.
 IF NOT coalesce(jsonb_typeof(p_evidence)='object'
   AND p_evidence->>'provider'=r.provider AND p_evidence->>'account'=r.recipient_ref AND p_evidence->>'payoutId'=r.id::text
   AND p_evidence->'livemode'=to_jsonb(r.livemode) AND p_evidence->>'checkedAt' ~ iso AND p_evidence->>'since' ~ iso
   AND jsonb_typeof(p_evidence->'requestIds')='array' AND jsonb_array_length(p_evidence->'requestIds')>0
   AND jsonb_typeof(matches_)='array' AND jsonb_typeof(unlabelled_)='array',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 IF (p_evidence->>'since')::timestamptz>r.created_at
   OR EXISTS(SELECT FROM jsonb_array_elements(p_evidence->'requestIds') q WHERE jsonb_typeof(q)<>'string' OR btrim(q#>>'{}')='')
   OR EXISTS(SELECT FROM jsonb_array_elements(matches_||unlabelled_) e WHERE NOT coalesce(length(e->>'ref') BETWEEN 1 AND 255
     AND e->>'state' IN ('pending','in_transit','paid','failed','canceled') AND jsonb_typeof(e->'amountMinor')='number' AND e->>'amountMinor' ~ '^-?[0-9]{1,15}$'
     AND e->>'currency' ~ '^[A-Z]{3}$',false))
   OR (SELECT count(*)<>count(DISTINCT e->>'ref') FROM jsonb_array_elements(matches_||unlabelled_) e) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 -- A reading proves something only while it is fresh and whole.
 IF abs(extract(epoch FROM clock_timestamp()-(p_evidence->>'checkedAt')::timestamptz))>600 THEN RETURN '{"refused":"not_conclusive","why":"old_reading"}'; END IF;
 IF p_evidence->'complete' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"refused":"not_conclusive","why":"list_incomplete"}'; END IF;
 SELECT count(*) INTO live FROM jsonb_array_elements(matches_) e WHERE e->>'state' NOT IN ('failed','canceled');
 IF live>1 THEN RETURN '{"refused":"not_conclusive","why":"two_payouts_for_one_record"}'; END IF;

 -- settling() in payoutReconciliation.ts picks by the same rule.
 SELECT e INTO ours FROM jsonb_array_elements(matches_) WITH ORDINALITY q(e,n) ORDER BY e->>'state' IN ('failed','canceled'),(e->>'ref'=r.payout_ref) IS TRUE DESC,n LIMIT 1;
 IF ours IS NOT NULL THEN
  ref:=ours->>'ref'; result:=ours->>'state'; next_state:=result;
  -- A reference that the provider gave is kept, unless that payout ended and this is the other one for the same record.
  IF r.payout_ref<>ref AND r.proof_needed IS NULL AND NOT EXISTS(SELECT FROM jsonb_array_elements(matches_) e WHERE e->>'ref'=r.payout_ref) THEN RETURN '{"refused":"other_payout_recorded"}'; END IF;
  IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts x WHERE x.payout_ref=ref AND x.id<>r.id
     AND NOT coalesce(x.proof_needed='closed_on_a_statement' AND x.last_snapshot->>'payoutRef' IS DISTINCT FROM ref,false)) THEN RETURN '{"refused":"belongs_to_another_payout"}'; END IF;
  -- An older server may have sent the plan before it was recalculated. One that failed or was canceled moved no money at all.
  IF result NOT IN ('failed','canceled') AND (ours->>'amountMinor'<>r.amount_minor::text OR ours->>'currency'<>r.currency) THEN RETURN '{"refused":"amount_differs"}'; END IF;
  IF NOT coalesce(p_snapshot->>'payoutRef'=ref AND p_snapshot->>'state'=result AND p_snapshot->>'kind'='payout' AND p_snapshot->>'recipientRef'=r.recipient_ref
    AND p_snapshot#>>'{reference,kind}'='rab_monthly_payout' AND p_snapshot#>>'{reference,id}'=r.id::text
    AND p_snapshot#>>'{amount,amountMinor}'=ours->>'amountMinor' AND p_snapshot#>>'{amount,currency}'=ours->>'currency'
    AND p_snapshot->'livemode'=p_evidence->'livemode',false) THEN RETURN '{"refused":"evidence_does_not_match"}'; END IF;
 ELSE
  result:='not_sent'; next_state:='canceled';
  IF r.payout_ref IS NOT NULL AND r.proof_needed IS NULL THEN
   RETURN jsonb_build_object('refused','not_conclusive','why',CASE WHEN unlabelled_ @> jsonb_build_array(jsonb_build_object('ref',r.payout_ref))
     THEN 'recorded_payout_not_labelled' ELSE 'recorded_payout_not_found' END);
  END IF;
  IF NOT EXISTS(SELECT FROM public.rab_payout_reconciliations d WHERE d.payout_id=r.id AND d.outcome='not_sent') THEN
   IF NOT unanswered AND r.proof_needed IS NULL THEN
    RETURN jsonb_build_object('refused',CASE WHEN r.state IN ('planned','held','carried_forward') THEN 'nothing_was_sent' ELSE 'already_closed' END,'state',r.state);
   END IF;
   -- The hour after the 23 is for a request already on its way and for clocks that differ. The reading itself is that late.
   IF least(clock_timestamp(),(p_evidence->>'checkedAt')::timestamptz)-r.updated_at<interval '24 hours' THEN RETURN '{"refused":"not_conclusive","why":"window_open"}'; END IF;
   -- It may be this one, made by hand or with its reference taken off. One that failed or was canceled moved no money.
   IF EXISTS(SELECT FROM jsonb_array_elements(unlabelled_) e WHERE (e->>'amountMinor'=r.amount_minor::text AND e->>'currency'=r.currency OR e->>'ref'=r.payout_ref)
      AND e->>'state' IN ('pending','in_transit','paid')) THEN RETURN '{"refused":"not_conclusive","why":"unexplained_payout"}'; END IF;
  END IF;
 END IF;

 SELECT * INTO done FROM public.rab_payout_reconciliations WHERE payout_id=r.id AND outcome=result ORDER BY recorded_at DESC LIMIT 1;
 -- Already so, by the provider's event or by an earlier run. Nothing is decided, so nothing is added to the history.
 replayed:=r.state=next_state AND r.payout_ref IS NOT DISTINCT FROM ref AND r.proof_needed IS NULL;
 -- A plan that was taken back and left after all paid the charges it had given up.
 IF next_state IN ('pending','in_transit','paid') AND r.booking_payment_ids='{}' THEN r.booking_payment_ids:=r.carried_payment_ids; r.carried_payment_ids:='{}'; END IF;
 IF NOT replayed THEN
  -- What the provider itself ended stays ended, and a paid one does not go back to being on its way.
  IF r.payout_ref=ref AND r.proof_needed IS NULL AND r.state IN ('failed','returned','canceled') OR r.state='paid' AND next_state IN ('pending','in_transit')
   THEN RETURN jsonb_build_object('refused','provider_disagrees','state',r.state,'providerState',next_state); END IF;
  -- The provider may report another payout of it after the decision, and the payout then needs a new one. Not when the
  -- provider lists none: that contradicts its report.
  IF done.id IS NOT NULL AND (r.proof_needed IS NULL OR result='not_sent') THEN RETURN jsonb_build_object('refused','already_decided','reconciliationId',done.id); END IF;
  IF live=0 AND jsonb_array_length(matches_)>1 AND least(clock_timestamp(),(p_evidence->>'checkedAt')::timestamptz)-r.updated_at<interval '24 hours'
   THEN RETURN '{"refused":"not_conclusive","why":"sent_more_than_once"}'; END IF;
  -- Its own 24 hours go on from where they were.
  UPDATE public.rent_buddy_monthly_payouts x SET payout_ref=NULL,updated_at=x.updated_at+interval '1 millisecond' WHERE x.payout_ref=ref AND x.id<>r.id RETURNING x.id INTO taken;
  INSERT INTO public.rab_payout_reconciliations(payout_id,outcome,payout_ref,operator_id,reason,evidence,previous)
  VALUES(r.id,result,ref,p_operator,reason_,p_evidence,
    jsonb_strip_nulls(jsonb_build_object('firstDispatchAttemptedAt',to_jsonb(r)->>'first_dispatch_attempted_at','proofNeeded',r.proof_needed,'resolution',r.resolution,
      'referenceTakenFrom',taken))
    ||jsonb_build_object('state',r.state,'payoutRef',r.payout_ref,'failureCode',r.failure_code,'updatedAt',r.updated_at)) RETURNING * INTO done;
  UPDATE public.rent_buddy_monthly_payouts SET state=next_state,payout_ref=ref,proof_needed=NULL,asked_at=NULL,
    failure_code=CASE WHEN result='not_sent' THEN 'not_sent' ELSE p_snapshot->>'failureCode' END,
    last_snapshot=CASE WHEN result='not_sent' THEN last_snapshot ELSE p_snapshot END,
    booking_payment_ids=r.booking_payment_ids,carried_payment_ids=r.carried_payment_ids,
    -- Written once, for the payout whose end nobody could prove. Later decisions are in the record only.
    resolution=CASE WHEN r.resolution->>'reconciliation' IS NULL AND (r.payout_ref IS NULL OR r.proof_needed IS NOT NULL)
      THEN jsonb_build_object('outcome',result,'reference',ref,'reason',done.reason,'actor',p_operator,
        'at',to_char(done.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'reconciliation',done.id) ELSE resolution END,
    updated_at=greatest(clock_timestamp(),r.updated_at+interval '1 millisecond') WHERE id=r.id;
 END IF;
 IF next_state IN ('pending','in_transit','paid') THEN
  UPDATE public.rent_buddy_booking_payments SET payout_id=r.id,updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
   WHERE id=ANY(r.booking_payment_ids) AND payout_id IS NULL;
 END IF;
 RETURN jsonb_build_object('outcome',result,'state',next_state,'reconciliationId',done.id,'replayed',replayed);
END $$;

REVOKE ALL ON FUNCTION public.zz_rab_payout_clock_fence(),public.rab_payouts_enabled(),public.rab_payout_findings(),
 public.rab_payout_api_guard(),public.rab_charge_released(),public.rab_payout_reported(uuid),public.rab_refund_fees_owed(uuid,text),public.rab_enable_payouts(text,text,uuid[]),public.rab_disable_payouts(text,text),
 public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_payouts_enabled(),public.rab_payout_reported(uuid),public.rab_refund_fees_owed(uuid,text),public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb) TO service_role;

DO $post$
DECLARE api text; t text; f text;
BEGIN
 IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts WHERE state IN ('planned','held') AND payout_ref IS NULL AND failure_code IS DISTINCT FROM 'no_answer_recorded')
   THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): a payout planned before this file is not marked.'; END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass AND tgenabled='O'
      AND tgname IN ('rab_dispatch_guard','rab_payout_api_guard','zz_rab_payout_clock_fence'))<>3 THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): a payout trigger is not on.'; END IF;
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
  FOREACH f IN ARRAY ARRAY['public.rab_enable_payouts(text,text,uuid[])','public.rab_disable_payouts(text,text)','public.rab_payout_findings()'] LOOP
   IF has_function_privilege(api,f,'EXECUTE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % can call %.',api,f; END IF;
  END LOOP;
  IF api<>'service_role' AND (has_function_privilege(api,'public.rab_payouts_enabled()','EXECUTE') OR has_function_privilege(api,'public.rab_payout_reported(uuid)','EXECUTE')
    OR has_function_privilege(api,'public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb)','EXECUTE'))
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4394): % can settle a payout.',api; END IF;
 END LOOP;
END $post$;
COMMIT;
