-- After 4402, 4403 and 4412 and after the newest change of the functions in part 4. Tested by
-- bookingRecordsWithoutPersonProposal.db.test.ts.
--
-- What the other person and the books need of a Rent-a-Buddy booking stays, without the name (owner's rulings 3 and 4,
-- OD-PAY-8). Today a booking cannot stay without its traveller, and a Buddy page cannot stay without its Buddy. So the
-- booking goes with the traveller, or, more often, nobody with an old booking can be deleted at all.
--
-- This only makes it POSSIBLE that a person is taken out. The step that does it is one of the list in
-- 4420_account_table_rulings.sql, and it runs only after the owner's yes. That file also lets each column be empty that a step
-- empties. The order of the two does not matter. Here it is about these columns, and the step for each is `clear`:
--   rent_buddy_bookings.traveler_id, rent_buddy_tips.traveler_id, rent_buddy_reviews.reviewer_id,
--   rent_buddy_profiles.user_id (the Buddy page), rab_finance_followups.owner_id, rab_staffing_cases.owner_id,
--   rab_introductions.traveler, sponsor and recipient
--
-- Without a yes nothing is different. Every key to a person stays ON DELETE CASCADE on purpose: with SET NULL a booking
-- would lose its name in any deletion from the day of this migration on. Taken out before, there is nothing left to
-- cascade from. What refuses to lose its booking or its page has nothing to refuse, because both stay.
--
-- 1. account_person_leaving: is this person leaving for good now? Everything below lets a change pass only then.
-- 2. A trigger keeps what NOT NULL kept: no row begins without its person, and only the claimed deletion of that person
--    takes them out.
-- 3. The booking and the page. A request that is still open is closed, because nobody is left to answer it. The page goes
--    if nothing refuses, and stays as an empty shell if somebody's booking still needs it.
-- 4. Fourteen functions that freeze a row, or that ask "is this the traveller?", get a line. They are changed in place and
--    not written out again, so a newer text of theirs is kept, and one that looks different stops this file. One trigger
--    listens to one column instead of all.
-- 5. What only the old booking itself held until now: an open dispute holds the Buddy as well, and money of a booking
--    that is still on its way holds both.
--
-- Rollback: db/rollback/2026-12-24-4419-booking-records-without-person-rollback.sql. It refuses once a row has lost its person.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $guard$ BEGIN
  IF to_regprocedure('public.refuse_deletion_while_held()') IS NULL OR to_regprocedure('public.refuse_buddy_booking_during_deletion()') IS NULL
    OR to_regprocedure('public.rab_refund_owed(public.rent_buddy_booking_payments)') IS NULL
    THEN RAISE EXCEPTION 'PRECONDITION FAILED (booking_records_without_person): 4402, 4403 or the refunds of Buddy bookings are not applied'; END IF;
END $guard$;

-- ── 1. Who is leaving ────────────────────────────────────────────────────────
-- Claimed and not finished, or already gone: a key that lets go of somebody runs after their profile is deleted.
CREATE OR REPLACE FUNCTION public.account_person_leaving(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS(SELECT 1 FROM public.user_deletion_requests d WHERE d.user_id=p_user AND d.status='executing')
    OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_user);
$fn$;

-- ── 2. A row may lose its person, and only that way ──────────────────────────
-- The column is the argument of the trigger. The code of the error is the one that NOT NULL has.
CREATE OR REPLACE FUNCTION public.person_leaves_only_by_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE was text;
BEGIN
  IF to_jsonb(NEW)->>TG_ARGV[0] IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    was := to_jsonb(OLD)->>TG_ARGV[0];
    IF was IS NULL OR public.account_person_leaving(was::uuid) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'null value in column "%" of relation "%": only the deletion of this person empties it',TG_ARGV[0],TG_TABLE_NAME
    USING ERRCODE='not_null_violation',TABLE=TG_TABLE_NAME,COLUMN=TG_ARGV[0];
END;$fn$;

CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF traveler_id ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('traveler_id');
CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF traveler_id ON public.rent_buddy_tips
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('traveler_id');
CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF reviewer_id ON public.rent_buddy_reviews
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('reviewer_id');
CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF user_id ON public.rent_buddy_profiles
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('user_id');
CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF owner_id ON public.rab_finance_followups
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('owner_id');
CREATE OR REPLACE TRIGGER person_leaves_only_by_deletion BEFORE INSERT OR UPDATE OF owner_id ON public.rab_staffing_cases
  FOR EACH ROW EXECUTE FUNCTION public.person_leaves_only_by_deletion('owner_id');

-- ── 3. The booking and the page ──────────────────────────────────────────────
-- What of this booking still has to be settled between its people, or NULL. The first two are the owner's rules of 4402
-- and 4403. The third is the owner's rule for Trail payments, for the same reason. It is what the payment code calls open
-- (bookingPayments/openAttempts.ts, rab_refund_position): a payment that can still be taken, one that the bank disputes,
-- money that is owed back, a refund the server still has to ask for, and a request for one that support has not answered.
-- All of these end by themselves or by our team. The last one does not: the two people report different cash for the same
-- payment (4211, 4219). Only one of them can end that, by reporting what the other one did. While neither does, both stay.
CREATE OR REPLACE FUNCTION public.buddy_booking_unsettled(b public.rent_buddy_bookings) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' SET jit=off AS $fn$
  SELECT CASE
    WHEN public.buddy_booking_underway(b.status) THEN 'buddy_booking_underway'
    WHEN b.status::text IN ('disputed','no_show_pending')
      OR EXISTS(SELECT 1 FROM public.rent_buddy_disputes d WHERE d.booking_id=b.id AND d.status::text IN ('open','reviewing')) THEN 'buddy_dispute_open'
    WHEN EXISTS(SELECT 1 FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id AND (
        p.amount_captured_minor=0 AND (p.provider_cancel_owed OR p.state<>'canceled' AND p.intent_state IS DISTINCT FROM 'canceled' AND (p.intent_ref IS NOT NULL OR p.state='creating'))
        OR p.state='disputed' OR public.rab_dispute_unsettled(p.disputes) OR public.rab_refund_owed(p)>0
        OR EXISTS(SELECT 1 FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id AND r.state IN ('requested','pending'))))
      OR EXISTS(SELECT 1 FROM public.rab_late_rescues l WHERE l.offer_id=b.id AND l.finance_state IN ('reconcile','requested'))
      OR EXISTS(SELECT 1 FROM public.rent_buddy_support_reports s WHERE s.booking_id=b.id AND s.category::text='refund_request' AND s.status::text IN ('open','in_review'))
      OR public.rab_segment_statement(b.id)->>'state'='refund_due'
      OR b.rab_settlement_hold AND EXISTS(SELECT 1 FROM (SELECT DISTINCT ON (c.transfer_id,c.actor) c.transfer_id,c.amount_minor,c.currency,c.direction
          FROM public.rab_cash_reports c WHERE c.booking_id=b.id ORDER BY c.transfer_id,c.actor,c.revision DESC) said
        GROUP BY said.transfer_id HAVING count(DISTINCT (said.amount_minor,said.currency,said.direction))>1) THEN 'buddy_payment_open' END;
$fn$;

CREATE OR REPLACE FUNCTION public.booking_lost_traveler() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE why text := public.buddy_booking_unsettled(NEW);
BEGIN
  -- Asked at the claim as well. Something can be opened between that moment and this one.
  IF why IS NOT NULL THEN RAISE EXCEPTION '%',why; END IF;
  UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now(),updated_at=now()
    WHERE id=NEW.id AND status IN ('pending','requested');
  RETURN NULL;
END;$fn$;
CREATE OR REPLACE TRIGGER booking_lost_traveler AFTER UPDATE OF traveler_id ON public.rent_buddy_bookings
  FOR EACH ROW WHEN (OLD.traveler_id IS NOT NULL AND NEW.traveler_id IS NULL) EXECUTE FUNCTION public.booking_lost_traveler();

-- The page of a Buddy who leaves. It goes with everything that hangs on it, as today. If a row that has to stay refuses,
-- which is a booking in most cases, then only the page itself stays, with nothing on it: every column as in a new row,
-- and its tours, extras, times and offers go all the same. A booking keeps its own copy of the tour and of the extras.
CREATE OR REPLACE FUNCTION public.buddy_page_lost_person() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE why text; child record;
BEGIN
  SELECT u.why INTO why FROM public.rent_buddy_bookings b CROSS JOIN LATERAL (SELECT public.buddy_booking_unsettled(b) AS why) u
    WHERE b.buddy_id=NEW.id AND u.why IS NOT NULL ORDER BY u.why LIMIT 1;
  IF why IS NOT NULL THEN RAISE EXCEPTION '%',why; END IF;
  UPDATE public.rent_buddy_bookings SET status='declined',updated_at=now() WHERE buddy_id=NEW.id AND status IN ('pending','requested');
  BEGIN
    DELETE FROM public.rent_buddy_profiles WHERE id=NEW.id; RETURN NULL;
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  UPDATE public.rent_buddy_booking_addons SET addon_id=NULL WHERE addon_id IN (SELECT a.id FROM public.rent_buddy_addons a WHERE a.buddy_id=NEW.id);
  UPDATE public.rent_buddy_bookings SET package_id=NULL WHERE package_id IN (SELECT p.id FROM public.rent_buddy_packages p WHERE p.buddy_id=NEW.id);
  -- What the keys to the page would have done if it had gone, whatever tables there are by then.
  FOR child IN SELECT c.conrelid::regclass::text AS tab,a.attname AS col,c.confdeltype AS rule FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.contype='f' AND c.confrelid='public.rent_buddy_profiles'::regclass AND c.confdeltype IN ('c','n') ORDER BY 1,2 LOOP
    EXECUTE format(CASE child.rule WHEN 'c' THEN 'DELETE FROM %1$s WHERE %2$I=$1' ELSE 'UPDATE %1$s SET %2$I=NULL WHERE %2$I=$1' END,child.tab,child.col) USING NEW.id;
  END LOOP;
  EXECUTE (SELECT 'UPDATE public.rent_buddy_profiles SET '||string_agg(format('%I=%s',a.attname,CASE WHEN a.attnotnull AND NOT a.atthasdef THEN '''''' ELSE 'DEFAULT' END),',')||' WHERE id=$1'
    FROM pg_catalog.pg_attribute a WHERE a.attrelid='public.rent_buddy_profiles'::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attname NOT IN ('id','user_id','created_at')) USING NEW.id;
  -- A new row waits for an administrator. This one waits for nobody, and nobody can book it.
  UPDATE public.rent_buddy_profiles SET status='paused' WHERE id=NEW.id;
  RETURN NULL;
END;$fn$;
CREATE OR REPLACE TRIGGER buddy_page_lost_person AFTER UPDATE OF user_id ON public.rent_buddy_profiles
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL) EXECUTE FUNCTION public.buddy_page_lost_person();

-- ── 4. The functions that would refuse, or that would let anybody in ─────────
-- Whether a change of a row is only that: somebody who is leaving is taken out of one of these columns, and what may go
-- with them is emptied. Every other column is as it was.
CREATE OR REPLACE FUNCTION public.row_only_loses_person(was jsonb,becomes jsonb,people text[],empties text[] DEFAULT '{}') RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT count(*) FILTER (WHERE c.key=ANY(people))>0 AND coalesce(bool_and(c.value::text IN ('null','[]','{}','""')
    AND CASE WHEN c.key=ANY(people) THEN public.account_person_leaving((was->>c.key)::uuid) ELSE c.key=ANY(empties) END),false)
  FROM pg_catalog.jsonb_each(becomes) c WHERE c.value IS DISTINCT FROM was->c.key;
$fn$;
-- A booking loses its traveller with what they wrote and what leads to them. Or it loses its tour, once the page has lost
-- its Buddy.
CREATE OR REPLACE FUNCTION public.booking_loses_person(was public.rent_buddy_bookings,becomes public.rent_buddy_bookings) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT public.row_only_loses_person(pg_catalog.to_jsonb(was),pg_catalog.to_jsonb(becomes),'{traveler_id}',
      '{notes,route_plan,cancellation_reason,rab_meeting_label,trip_id,rab_open_key,rab_open_digest,rab_market_offer_terms,rab_gap_receipt}')
    OR was.package_id IS NOT NULL AND becomes.package_id IS NULL AND (pg_catalog.to_jsonb(was)-'package_id')=(pg_catalog.to_jsonb(becomes)-'package_id')
      AND EXISTS(SELECT 1 FROM public.rent_buddy_profiles p WHERE p.id=was.buddy_id AND p.user_id IS NULL);
$fn$;
-- An introduction has three people, and one of them is named by their page.
CREATE OR REPLACE FUNCTION public.introduction_loses_person(was public.rab_introductions,becomes public.rab_introductions) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT (becomes.recipient IS NULL OR becomes.recipient=was.recipient) AND public.row_only_loses_person(
    pg_catalog.to_jsonb(was)||pg_catalog.jsonb_build_object('recipient',(SELECT p.user_id FROM public.rent_buddy_profiles p WHERE p.id=was.recipient)),
    pg_catalog.to_jsonb(becomes)||pg_catalog.jsonb_build_object('recipient',(SELECT p.user_id FROM public.rent_buddy_profiles p WHERE p.id=becomes.recipient)),
    '{traveler,sponsor,recipient}','{shared}');
$fn$;

DO $patch$
DECLARE e record; body text;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    -- An agreed appointment is frozen: traveller, meeting place, trip and tour (4202, 4259).
    ('rab_apply_quote_guard()','  IF OLD.rab_quote_version IS NULL THEN',
      E'  IF public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n  IF OLD.rab_quote_version IS NULL THEN'),
    -- So are the accepted offer (4214) and the plan for a free afternoon (4224).
    ('rab_market_checkout()','  IF TG_OP=''UPDATE'' AND OLD.rab_market_offer_terms IS NOT NULL AND NEW.offer_id IS NULL THEN',
      E'  IF TG_OP=''UPDATE'' AND public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n  IF TG_OP=''UPDATE'' AND OLD.rab_market_offer_terms IS NOT NULL AND NEW.offer_id IS NULL THEN'),
    ('rab_gap_booking_guard()',' IF TG_OP=''UPDATE'' AND OLD.rab_gap_receipt IS DISTINCT FROM NEW.rab_gap_receipt THEN',
      E' IF TG_OP=''UPDATE'' AND public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n IF TG_OP=''UPDATE'' AND OLD.rab_gap_receipt IS DISTINCT FROM NEW.rab_gap_receipt THEN'),
    -- A booking with a copy of its tour may not lose the tour (4222), and stages of a price need one (4317).
    ('rab_save_experience_receipt()','NEW.package_id IS DISTINCT FROM OLD.package_id)','NEW.package_id IS DISTINCT FROM OLD.package_id AND NOT public.booking_loses_person(OLD,NEW))'),
    ('rab_check_settlement_quote()','IF NEW.package_id IS NULL AND NEW.offer_id IS NULL OR',
      'IF NEW.package_id IS NULL AND NEW.offer_id IS NULL AND EXISTS(SELECT FROM public.rent_buddy_profiles page WHERE page.id=NEW.buddy_id AND page.user_id IS NOT NULL) OR'),
    -- 4402 looks at both people whenever one of them changes. Nobody joins a booking by leaving it. And one that starts, or
    -- starts again, needs both.
    ('refuse_buddy_booking_during_deletion()','NEW.traveler_id=OLD.traveler_id AND','(NEW.traveler_id IS NULL OR NEW.traveler_id=OLD.traveler_id) AND'),
    ('refuse_buddy_booking_during_deletion()','WHERE id=NEW.buddy_id;',
      E'WHERE id=NEW.buddy_id;\n  IF NEW.traveler_id IS NULL OR buddy IS NULL THEN RAISE EXCEPTION ''booking_party_unavailable''; END IF;'),
    -- The layover goes with its traveller. Every later change of the booking asked for it (3894).
    ('layover_buddy_booking_guard()','IF b.category=''layover'' THEN','IF b.category=''layover'' AND b.traveler_id IS NOT NULL THEN'),
    -- An accepted introduction has to fit the traveller's request at every change (4226).
    ('rab_intro_request_guard()',' IF TG_OP=''INSERT'' OR NEW.state IN (''requested'',''introduced'') THEN',
      E' IF TG_OP=''UPDATE'' AND public.introduction_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n IF TG_OP=''INSERT'' OR NEW.state IN (''requested'',''introduced'') THEN'),
    -- Two rows whose keys let go of a person at the very end, when everything else is gone already, and a guard refuses it:
    -- a studio tour, of the administrator who approved it (4222), and the earnings line of a cancelled booking that was paid
    -- (4204).
    ('rab_protect_studio_package()',' IF EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id) THEN',
      E' IF TG_OP=''UPDATE'' AND public.row_only_loses_person(to_jsonb(OLD),to_jsonb(NEW),''{admin_reviewed_by}'') THEN RETURN NEW; END IF;\n IF EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id) THEN'),
    ('rab_fence_estimate_write()','  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR SHARE;',
      E'  IF TG_OP=''UPDATE'' AND public.row_only_loses_person(to_jsonb(OLD),to_jsonb(NEW),''{traveler_id,buddy_user_id}'') THEN RETURN NEW; END IF;\n  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR SHARE;'),
    -- The next administrator takes over a case whose owner has left (4231, 4225).
    ('rab_finance_followup(uuid,uuid,timestamptz,uuid)','DO UPDATE SET next_update=','DO UPDATE SET owner_id=coalesce(rab_finance_followups.owner_id,excluded.owner_id),next_update='),
    ('rab_staffing_action(uuid,text,text,date,text,boolean)','AND owner_id=p_actor RETURNING','AND (owner_id=p_actor OR owner_id IS NULL) RETURNING'),
    -- NOT IN (…, NULL) is not true, so whoever knew the number of the booking could report cash for it (4317), and whoever
    -- knew the number of a review could object to it, which hides it until somebody decides (4210). The other functions
    -- that ask in this way go on only for an open booking, and one without its two people is never open.
    ('rab_record_cash(uuid,uuid,uuid,integer,bigint,text,text)','p_actor NOT IN (peer,b.traveler_id)','(p_actor IS DISTINCT FROM peer AND p_actor IS DISTINCT FROM b.traveler_id)'),
    ('rab_appeal_review(uuid,uuid,text)','p_actor NOT IN (r.reviewer_id,r.reviewee_id)','(p_actor IS DISTINCT FROM r.reviewer_id AND p_actor IS DISTINCT FROM r.reviewee_id)')
  ) v(signature,old_text,new_text) LOOP
    IF to_regprocedure('public.'||e.signature) IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (booking_records_without_person): % is missing',e.signature; END IF;
    body := pg_get_functiondef(('public.'||e.signature)::regprocedure);
    CONTINUE WHEN strpos(body,e.new_text)>0; -- applied before
    IF length(body)-length(replace(body,e.old_text,''))<>length(e.old_text)
      THEN RAISE EXCEPTION 'PRECONDITION FAILED (booking_records_without_person): % is not the text this was written for: %',e.signature,e.old_text; END IF;
    EXECUTE replace(body,e.old_text,e.new_text);
  END LOOP;
END $patch$;
-- It tells the two people of a booking the new date (4406). It ran at every change of the row, so taking the administrator
-- out would have told them a date that was kept from them, and with it that somebody used the safety exit.
CREATE OR REPLACE TRIGGER rab_show_followup AFTER INSERT OR UPDATE OF next_update ON public.rab_finance_followups
  FOR EACH ROW EXECUTE FUNCTION public.rab_show_followup();

-- ── 5. What the old booking itself held until now ────────────────────────────
-- A guard of its own next to those of 4403 and 4411. They look a second time when the identity goes. This one need not: by
-- then the steps have taken the person out, and the two triggers of part 3 have looked at that moment.
CREATE OR REPLACE FUNCTION public.refuse_deletion_while_buddy_unsettled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE why text;
BEGIN
  SELECT u.why INTO why FROM public.rent_buddy_bookings b CROSS JOIN LATERAL (SELECT public.buddy_booking_unsettled(b) AS why) u
    WHERE (b.traveler_id=NEW.user_id OR b.buddy_id IN (SELECT p.id FROM public.rent_buddy_profiles p WHERE p.user_id=NEW.user_id)) AND u.why IS NOT NULL ORDER BY u.why LIMIT 1;
  IF why IS NOT NULL THEN RAISE EXCEPTION '%',why; END IF;
  RETURN NEW;
END;$fn$;
CREATE OR REPLACE TRIGGER refuse_claim_while_unsettled BEFORE UPDATE OF status ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing') EXECUTE FUNCTION public.refuse_deletion_while_buddy_unsettled();

-- ── 6. The question of the server ────────────────────────────────────────────
-- Asked before a hold is let go of (services/accountDeletion/approvedHolds.ts). False when a trigger is missing or off, or
-- when a later migration brought one of the functions back without its line: then the old booking holds, as before.
CREATE OR REPLACE FUNCTION public.account_booking_records_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT (SELECT count(*) FROM pg_catalog.pg_trigger t JOIN (VALUES ('rent_buddy_bookings','person_leaves_only_by_deletion'),('rent_buddy_bookings','booking_lost_traveler'),
        ('rent_buddy_profiles','person_leaves_only_by_deletion'),('rent_buddy_profiles','buddy_page_lost_person'),('rent_buddy_tips','person_leaves_only_by_deletion'),
        ('rent_buddy_reviews','person_leaves_only_by_deletion'),('user_deletion_requests','refuse_claim_while_unsettled')) v(tab,name) ON t.tgrelid=pg_catalog.to_regclass('public.'||v.tab) AND t.tgname=v.name
      WHERE t.tgenabled IN ('O','A'))=7
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid='public.rab_finance_followups'::regclass AND t.tgname='rab_show_followup' AND pg_catalog.cardinality(t.tgattr::int2[])=0)
    AND NOT EXISTS(SELECT 1 FROM (VALUES ('rab_apply_quote_guard','booking_loses_person('),('rab_market_checkout','booking_loses_person('),('rab_gap_booking_guard','booking_loses_person('),
        ('rab_save_experience_receipt','booking_loses_person('),('rab_check_settlement_quote','page.user_id IS NOT NULL'),('refuse_buddy_booking_during_deletion','buddy IS NULL'),
        ('layover_buddy_booking_guard','b.traveler_id IS NOT NULL'),('rab_intro_request_guard','introduction_loses_person('),('rab_protect_studio_package','row_only_loses_person('),('rab_fence_estimate_write','row_only_loses_person('),
        ('rab_record_cash','p_actor IS DISTINCT FROM b.traveler_id'),('rab_appeal_review','p_actor IS DISTINCT FROM r.reviewer_id')) v(name,line)
      WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc f WHERE f.pronamespace='public'::regnamespace AND f.proname=v.name AND pg_catalog.strpos(f.prosrc,v.line)>0))
    -- A new column of the page that needs a value and has none by itself could not be emptied.
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid='public.rent_buddy_profiles'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND a.attnotnull AND NOT a.atthasdef AND a.attname NOT IN ('id','user_id') AND a.atttypid<>'text'::regtype);
$fn$;

REVOKE ALL ON FUNCTION public.account_person_leaving(uuid),public.person_leaves_only_by_deletion(),public.buddy_booking_unsettled(public.rent_buddy_bookings),
  public.row_only_loses_person(jsonb,jsonb,text[],text[]),
  public.booking_lost_traveler(),public.buddy_page_lost_person(),public.booking_loses_person(public.rent_buddy_bookings,public.rent_buddy_bookings),
  public.introduction_loses_person(public.rab_introductions,public.rab_introductions),public.refuse_deletion_while_buddy_unsettled(),
  public.account_booking_records_ready() FROM PUBLIC,anon,authenticated,service_role;
-- The guards of part 4 run as whoever writes, and that is the server.
GRANT EXECUTE ON FUNCTION public.account_person_leaving(uuid),public.row_only_loses_person(jsonb,jsonb,text[],text[]),public.booking_loses_person(public.rent_buddy_bookings,public.rent_buddy_bookings),
  public.introduction_loses_person(public.rab_introductions,public.rab_introductions),public.account_booking_records_ready() TO service_role;

DO $check$ BEGIN
  IF public.account_booking_records_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'POSTCONDITION FAILED (booking_records_without_person): not everything is in place'; END IF;
  IF has_function_privilege('authenticated','public.account_person_leaving(uuid)','EXECUTE') OR has_function_privilege('anon','public.account_booking_records_ready()','EXECUTE')
    OR NOT has_function_privilege('service_role','public.account_booking_records_ready()','EXECUTE')
    THEN RAISE EXCEPTION 'POSTCONDITION FAILED (booking_records_without_person): the wrong roles can ask'; END IF;
END $check$;
COMMIT;
