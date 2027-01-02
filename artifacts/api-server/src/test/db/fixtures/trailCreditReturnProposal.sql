-- PROPOSAL for review. Not a migration: whoever takes it assigns the number, adds the ledger entry and names the new functions
-- where 4395's are named (docs/qualification/rc-capture-withdrawal/README.md, "A credit goes back by itself").
--
-- A credit of the carrier goes back although its payer never asks for it (the owner's decision of 23 December 2026). 4395 knows that
-- such a credit is owed. But it only hears of one when somebody reads the payment, only its payer can take it, and no operator can
-- settle it. So it could stop the deletion of an account for good, once its payer cannot get into the app any more.
--
-- THE RULE. The sweep looks at every charged payment once a day, also when nobody opens it and when its payer's account is gone, and
-- what the carrier credits goes on record. A day after that it is asked for by itself. That is the payer's own request, under the same
-- refund id, so both at once make one refund. Until then the payer can take it as before. Only a credit without an open question goes
-- by itself: not one that an operator has to say something about first, not while the payer's bank decides, and not once another credit
-- of that payment was asked for, because the carrier may have corrected that one. The carrier has to state it at that moment.
--   * One that an operator called money of its own goes a day after that answer.
--   * One that is still there a week after its day, because the carrier or the processor cannot be read or because it does not go by itself, is a question for an operator. Before that it is tried once more.
--   * An operator can take one over. From then on neither its payer nor the sweep gets it, and the operator settles it as any other question. That case may have sent the money by then. So until it has something on record for it,
--     no other case can say that nothing was sent for it or call it the same as other money. Money that another case did send is recorded all the same, once it said that it has left already.
--   * A case says in one way at a time what it sends: for a credit that it took over, or as an amount when it closes the case (4395), which does not say what it is for. While one is not on record, there is not the other.
--   * Both count as if the money had left. Nothing else goes back, by whatever way, that does not fit into the rest of the charge.
--
-- Nothing is sent here. trail_fare_due_credits lists the request as it lists one of the payer, and the server asks the processor first.
--
-- 4395 stays as it is, and so do its functions. Because they do not know what was taken over, three of its tables ask this part (the triggers).
-- What is new is noted in the entries of held_credits beside what 4395 keeps there, which it leaves alone: `tried` (since when it should have
-- gone; what was noted before an operator said something about it counts no longer), `last` (that week is over, and it was tried once more),
-- `self` (it was asked for by itself), `taken` and `taken_at` (the case under which an operator took it over, and when) and `stuck` (it was
-- still there after that week).
--
-- ORDER: after 4395, and undone before it. Before or after 4403 and 4411 is the same. The server works with and without this: without it
-- nothing goes back by itself. The rollback is trailCreditReturnRollbackProposal.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $needs$ BEGIN
  IF to_regprocedure('public.trail_fare_unclaimed(uuid)') IS NULL OR to_regprocedure('public.trail_fare_credit(uuid,uuid,uuid,jsonb)') IS NULL
    THEN RAISE EXCEPTION 'needs the 4395 that knows a credit nobody asked for (trail_fare_unclaimed)'; END IF;
END $needs$;

-- When a payment is looked at next. One that nobody ever looked at comes first.
ALTER TABLE public.trail_fare_instructions ADD COLUMN credit_look_at timestamptz NOT NULL DEFAULT '-infinity';
CREATE INDEX trail_fare_credit_looks ON public.trail_fare_instructions (credit_look_at, id) WHERE claimed_at IS NOT NULL;

-- What the payer can take now and never asked for. `since`: when it was first on record, or when an operator said that it is money of its own.
-- `clear`: nothing else about the money of this payment is open: no question, no refund on its way, and nothing that somebody sends by hand. What can never go back, because this one needs all that is left, is not in its way. For one that nobody spoke about that is also what trail_fare_credit asks for: no closed case, no entry of an operator, and no money
-- that went back without a name or that the processor took back. That one decides again under its lock. And no other credit was asked for before: the carrier can state a corrected credit under another name, and nobody
-- can tell that from further money. Its payer can still take it. One that an operator spoke about waits until the payment has no open case.
CREATE FUNCTION public.trail_fare_takeable(instruction_id uuid) RETURNS TABLE (credit text, minor bigint, since timestamptz, clear boolean)
ROWS 1 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 WITH r AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1)),
 e AS MATERIALIZED (SELECT x.credit,x.answer,x.recorded_at,x.corrected_at FROM public.trail_fare_outside_returns x WHERE x.instruction = $1),
 c AS MATERIALIZED (SELECT x.key AS credit,(x.value->>'amount_minor')::bigint AS minor,(x.value->>'at')::timestamptz AS since,
    g.case_closed_at IS NULL AND NOT EXISTS (SELECT FROM e) AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction = $1) AND public.trail_fare_direct($1) = 0 AND NOT EXISTS (SELECT FROM public.trail_fare_fallen($1)) AS clear
   FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x WHERE g.id = $1 AND x.value ? 'open' AND NOT EXISTS (SELECT FROM r WHERE r.credit = x.key)
  UNION ALL
  SELECT r.credit,r.minor,(SELECT max(e.recorded_at) FROM e WHERE e.credit = r.credit AND e.answer = 'nothing' AND e.corrected_at IS NULL),NOT public.trail_fare_open_case($1) FROM r WHERE r.state = 'offered')
 SELECT c.credit,c.minor,c.since,c.clear AND NOT b.undecided AND m.promised+m.void+m.by_hand = 0 AND NOT EXISTS (SELECT FROM r WHERE r.asks IS NOT NULL OR r.state IN ('asked','accepted','accepted_after_close'))
  FROM c CROSS JOIN public.trail_fare_money($1) m CROSS JOIN public.trail_fare_bank($1) b;
END;
$$;

-- The payments to look at now, for one server only, the one that waited longest first. Every payment that was sent is looked at once a day. One whose payer can take something is looked at again after an
-- hour, in case the carrier cannot be read now. If it can, trail_fare_credit_by_itself says when the next look is due.
-- What is still there a week after its day becomes a question for an operator, because nobody else would hear of it. The week begins with the first look after that day, so an old credit on the day this is installed is tried
-- first. Once the week is over it is tried once more, because the server may have been off for most of it. It does not run while the payer's bank decides. Of one that an operator called money of its own it begins anew after
-- that answer, and only runs while nothing else is open: otherwise the payment is on their list anyway.
CREATE FUNCTION public.trail_fare_due_looks(most integer) RETURNS SETOF jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
DECLARE due uuid[]; paid uuid; g public.trail_fare_instructions; t record; held jsonb; one jsonb; waits boolean; undecided boolean;
BEGIN
 due:=ARRAY(SELECT i.id FROM public.trail_fare_instructions i WHERE i.claimed_at IS NOT NULL AND i.credit_look_at<=statement_timestamp()
  ORDER BY i.credit_look_at,i.id LIMIT least(greatest(most,0),100) FOR UPDATE SKIP LOCKED);
 FOREACH paid IN ARRAY due LOOP
  -- Read again now that it is locked: somebody may have changed it just before.
  SELECT * INTO g FROM public.trail_fare_instructions i WHERE i.id=paid;
  held:=g.held_credits; waits:=false;
  IF held<>'{}' THEN
   undecided:=(SELECT b.undecided FROM public.trail_fare_bank(paid) b);
   FOR t IN SELECT * FROM public.trail_fare_takeable(paid) LOOP
    waits:=true; one:=held->t.credit;
    IF t.since<=clock_timestamp()-interval '1 day' THEN
     held:=held||jsonb_build_object(t.credit,CASE WHEN undecided OR NOT (t.clear OR one?'open') THEN one-'tried'
      WHEN NOT one?'tried' OR (one->>'tried')::timestamptz<t.since THEN (one-'last')||jsonb_build_object('tried',clock_timestamp())
      WHEN (one->>'tried')::timestamptz>clock_timestamp()-interval '7 days' THEN one WHEN NOT one?'last' THEN one||'{"last":true}'
      ELSE (one-'open')||jsonb_build_object('at',clock_timestamp(),'stuck',true) END);
    END IF;
   END LOOP;
  END IF;
  UPDATE public.trail_fare_instructions i SET credit_look_at=statement_timestamp()+CASE WHEN waits THEN interval '1 hour' ELSE interval '1 day' END,held_credits=held WHERE i.id=paid;
  IF g.material#>>'{settlement,processor}'='fake' AND g.material#>>'{settlement,chargeModel}'='platform' AND public.trail_fare_left(paid)>0 THEN
   RETURN NEXT jsonb_build_object('instruction',g.id,'payer',g.payer,'trip',g.trip_id,'request',g.request_id);
  END IF;
 END LOOP;
END;
$$;

-- The server read at the carrier what it credits (`p`, as trail_fare_credit takes it). It goes on record as if the payer had looked, and is asked for once it has been there for a day and is clear.
-- 'asked': by this call. 'waiting': the payer can take it, and it does not go by itself yet. Otherwise what trail_fare_credit says about it: 'held', 'pending', 'confirmed' or 'rejected'. NULL: it does not fit this payment,
-- or the payer's bank decides. The payer is not offered it then either, and reading it would make it a question.
CREATE FUNCTION public.trail_fare_credit_by_itself(instruction_id uuid, p jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
DECLARE g public.trail_fare_instructions; said jsonb; t record;
BEGIN
 SELECT * INTO g FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 IF NOT FOUND OR (SELECT b.undecided FROM public.trail_fare_bank(instruction_id) b) THEN RETURN NULL; END IF;
 said:=public.trail_fare_credit(g.payer,g.trip_id,g.request_id,(p-'operation')||'{"mode":"read"}');
 IF said->>'state' IS DISTINCT FROM 'available' THEN RETURN said->>'state'; END IF;
 SELECT * INTO t FROM public.trail_fare_takeable(instruction_id) x WHERE x.credit=p->>'credit';
 IF NOT coalesce(t.clear AND t.since<=clock_timestamp()-interval '1 day',false) THEN
  -- The next look is when its day is over. If something else is in its way, that is looked at every hour.
  UPDATE public.trail_fare_instructions i SET credit_look_at=greatest(t.since+interval '1 day',clock_timestamp()+interval '1 hour') WHERE i.id=instruction_id;
  RETURN 'waiting';
 END IF;
 said:=public.trail_fare_credit(g.payer,g.trip_id,g.request_id,p-'operation'-'mode');
 IF said->'reserved' IS DISTINCT FROM 'true' THEN RETURN said->>'state'; END IF;
 UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(p->>'credit',(i.held_credits->(p->>'credit'))||'{"self":true}') WHERE i.id=instruction_id;
 RETURN 'asked';
END;
$$;

-- The credits that an operator took over, and the case. A case has one until it has something on record for it: what it sent, that nothing was sent, or that it is the same as other money. If that entry is corrected, it has it again.
CREATE FUNCTION public.trail_fare_taken(instruction_id uuid) RETURNS TABLE (credit text, case_ref text, since timestamptz)
ROWS 1 LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT x.key,x.value->>'taken',(x.value->>'taken_at')::timestamptz FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x WHERE g.id=$1 AND x.value?'taken'
  AND NOT EXISTS(SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction=$1 AND q.credit=x.key)
  AND NOT EXISTS(SELECT FROM public.trail_fare_outside_returns e WHERE e.instruction=$1 AND e.credit=x.key AND e.case_ref=x.value->>'taken' AND e.corrected_at IS NULL AND e.recorded_at>=(x.value->>'taken_at')::timestamptz);
$$;

-- What is noted of a credit once a case has it, or has it again. It is a question then and not there for its payer. So what somebody said about it before, that it is money of its own or the same as another one, does not count any more, also not once
-- something else is settled that is asked about it now.
CREATE FUNCTION public.trail_fare_asked_anew(instruction_id uuid, credit text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT (i.held_credits->$2)||CASE WHEN EXISTS(SELECT FROM public.trail_fare_outside_returns e WHERE e.instruction=$1 AND e.credit=$2 AND e.answer<>'sent' AND e.corrected_at IS NULL
   AND e.recorded_at>=(i.held_credits->$2->>'at')::timestamptz AND (e.answer='same' OR e.recorded_at>=coalesce(i.case_closed_at,'-infinity'))) THEN jsonb_build_object('at',clock_timestamp()) ELSE '{}' END FROM public.trail_fare_instructions i WHERE i.id=$1;
$$;

-- The other case that has a credit, as long as money has to go back for it. Without `credit`: any credit of this payment.
CREATE FUNCTION public.trail_fare_taken_elsewhere(instruction_id uuid, case_ref text, credit text DEFAULT NULL) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
 SELECT min(t.case_ref) FROM public.trail_fare_taken($1) t JOIN public.trail_fare_refunds($1) r ON r.credit=t.credit WHERE r.owes>0 AND t.case_ref<>$2 AND t.credit=coalesce($3,t.credit);
$$;

-- What of the charge there is for one credit, and what else can still go back. `room`: what has not gone back yet and is not on its way. `taken`: what operators took over besides this one. `sends`: all that operators are about to
-- send by hand for something else: that, and what a case said when it was closed that it sends (4395), as long as it is not on record. Such an amount does not say which credit it is for. So it counts as far as the others need it
-- that nobody took over, and in full where it was for something that nobody had credited. `offered`: what the payer can take besides this one.
CREATE FUNCTION public.trail_fare_beside(instruction_id uuid, credit text) RETURNS TABLE (room bigint, taken bigint, sends bigint, offered bigint)
ROWS 1 LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
 WITH f AS MATERIALIZED (SELECT * FROM public.trail_fare_refunds($1)),
 r AS (SELECT f.owes,f.state,f.minor,f.credit IN (SELECT t.credit FROM public.trail_fare_taken($1) t) AS taken,f.stands_for=coalesce((SELECT y.stands_for FROM f y WHERE y.credit=$2),$2) AS this,
   coalesce(bool_or(i.case_sends->'for' ? f.credit) OVER (PARTITION BY f.stands_for),false) AS meant FROM f CROSS JOIN public.trail_fare_instructions i WHERE i.id=$1),
 s AS (SELECT coalesce(sum(r.minor) FILTER (WHERE r.state IN ('asked','accepted','accepted_after_close')),0) AS way,coalesce(sum(r.owes) FILTER (WHERE r.taken AND NOT r.this),0) AS taken,
   coalesce(sum(r.owes) FILTER (WHERE r.meant AND NOT r.taken AND r.state<>'offered' AND NOT r.this),0) AS meant FROM r)
 SELECT (public.trail_fare_left($1)-greatest(s.way-(SELECT x.pending FROM public.trail_fare_shown($1) x),0))::bigint,s.taken::bigint,
  (s.taken+least(m.promised+m.void-m.other,s.meant)+m.other)::bigint,
  coalesce((SELECT sum(t.minor) FROM public.trail_fare_takeable($1) t WHERE t.credit<>$2),0)::bigint FROM s CROSS JOIN public.trail_fare_money($1) m;
$$;

-- An operator takes over what the payer can take, to settle it by hand, for example because the carrier cannot be read any more. It is a question from then on, as one is after a lost dispute (4395): the
-- operator says that it was sent by hand, that it is the same money as another one, or that it is money of its own (nought), and then its payer can take it again. First it is taken over, then the money is sent, then
-- that is recorded. This waits for a press of the payer and for the sweep, and they wait for it. If one of them was first, it is on its way, and nobody sends it by hand.
-- `sends`: how much can be sent by hand now. That much would be recorded: it is tried here and undone, so the rules are those of trail_fare_operator_return. NULL: something has to be said about this one before anybody sends
-- anything (`asks` is 'back' or 'changed'). It goes by the amount that is on record, so the server reads the carrier first. One that is a question already can be taken over as well, and stays the question that it is.
-- `since`: when this same case took it over before, if it has it already. Then it may be another person who works under that case, and who sent the money by now.
-- What could not be recorded is not taken over: a refund of this payment has no end yet ('refund_waiting'), the payer's bank decides ('dispute_open'), nothing is left, or not enough beside what else can go back: another one that was taken over, or one that
-- the payer can take ('too_much'), or this case has an amount on record for it already ('other_entry'): another case can take it over then. 'promised': this case said when it was closed that it sends money, and that is not on record yet. That amount does not
-- say which credit it is for, so nobody could tell whether the money for this one has left. It is recorded first, or the case is closed once more with the amount that it really sends. 'other_case', with that case: it has this one, or said that it
-- sends money for this payment. Two operators who both think that it is theirs may both send it. 'by_hand': its payer cannot take it, and it has to be sent by hand without this, as what is missing after a part of it was sent, or a refund that was refused. A
-- case says how much of that it sends when it is closed (4395). 'conflict': there is nothing under this name that has to go back. Not by the payer themselves ('own_payment').
CREATE FUNCTION public.trail_fare_operator_take_over(operator uuid, instruction_id uuid, credit text, case_ref text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
DECLARE name text:=credit; trip uuid; had jsonb; r record; before timestamptz; sends bigint; entry uuid:=gen_random_uuid(); said jsonb;
BEGIN
 IF operator IS NULL OR name IS NULL OR NOT coalesce(case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{3,127}$',false) THEN RETURN '{"error":"invalid"}'; END IF;
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_fare_instructions i WHERE i.id=instruction_id AND i.payer=operator) THEN RETURN '{"error":"own_payment"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
 SELECT i.held_credits->name INTO had FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
 IF EXISTS(SELECT FROM public.trail_fare_takeable(instruction_id) t WHERE t.credit=name) THEN had:=had-'open'||jsonb_build_object('at',clock_timestamp());
 ELSE
  SELECT x.state,x.asks,x.owes,public.trail_fare_taken_elsewhere(instruction_id,case_ref,name) AS theirs INTO r FROM public.trail_fare_refunds(instruction_id) x WHERE x.credit=name;
  IF r.asks IS NULL OR EXISTS(SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction=instruction_id AND q.credit=name) THEN
   RETURN CASE WHEN r.state IN ('asked','accepted','accepted_after_close') THEN '{"error":"refund_waiting"}' WHEN r.owes>0 AND public.trail_fare_left(instruction_id)>0 THEN '{"error":"by_hand"}' ELSE '{"error":"conflict"}' END::jsonb;
  ELSIF r.theirs IS NOT NULL THEN RETURN jsonb_build_object('error','other_case','case',r.theirs); END IF;
  SELECT t.since INTO before FROM public.trail_fare_taken(instruction_id) t WHERE t.credit=name AND t.case_ref=trail_fare_operator_take_over.case_ref;
  had:=public.trail_fare_asked_anew(instruction_id,name);
 END IF;
 had:=had-'stuck'||CASE WHEN before IS NULL THEN jsonb_build_object('taken',case_ref,'taken_at',clock_timestamp()) ELSE '{}' END;
 BEGIN
  UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(name,had) WHERE i.id=instruction_id;
  SELECT x.owes,b.room,b.taken+b.offered AS others,m.promised+m.void AS promised INTO r
   FROM public.trail_fare_refunds(instruction_id) x CROSS JOIN public.trail_fare_beside(instruction_id,name) b CROSS JOIN public.trail_fare_money(instruction_id) m WHERE x.credit=name;
  sends:=least(r.owes,r.room);
  said:=CASE WHEN sends<1 THEN '{"error":"too_much"}' ELSE public.trail_fare_operator_return(operator,instruction_id,entry,case_ref,sends,false,name) END;
  IF coalesce(said->>'error','unclear')='unclear' THEN
   said:=CASE WHEN r.promised>0 THEN '{"error":"promised"}' WHEN r.others>0 AND r.owes+r.others>r.room THEN '{"error":"too_much"}' ELSE said END;
  END IF;
  RAISE EXCEPTION USING ERRCODE='TF001',MESSAGE='only tried';
 EXCEPTION WHEN SQLSTATE 'TF001' THEN NULL; END;
 IF said->>'error'='unclear' THEN sends:=NULL; ELSIF said?'error' THEN RETURN said; ELSIF said->>'entry'<>entry::text THEN RETURN '{"error":"other_entry"}'; END IF;
 UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(name,had) WHERE i.id=instruction_id;
 RETURN jsonb_build_object('taken',true,'sends',sends,'since',before);
END;
$$;

-- An operator records money that they sent by hand. That is trail_fare_operator_return (4395), and it answers. 4395 asks whether the money has left already where another case said that it sends it. This asks the same where another case took that credit over
-- ('other_case', with that case), and where the amount does not fit beside another credit that was taken over ('too_much'). With `already_sent` it is recorded. That is said only with the request, so no trigger can ask it. It is under the lock of the one that answers.
CREATE FUNCTION public.trail_fare_operator_sent(operator uuid, instruction_id uuid, entry uuid, case_ref text, amount bigint, already_sent boolean DEFAULT false, about text DEFAULT NULL, whole boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
DECLARE trip uuid; theirs text; b record;
BEGIN
 SELECT i.trip_id INTO trip FROM public.trail_fare_instructions i WHERE i.id=instruction_id AND i.payer<>operator;
 IF FOUND AND amount>0 AND NOT already_sent AND about IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(trip::text,4104));
  PERFORM FROM public.trail_fare_instructions i WHERE i.id=instruction_id FOR UPDATE;
  -- The same request once more gets the answer that it had.
  IF NOT EXISTS(SELECT FROM public.trail_fare_outside_returns e WHERE e.id=entry) THEN
   theirs:=public.trail_fare_taken_elsewhere(instruction_id,case_ref,coalesce((SELECT r.stands_for FROM public.trail_fare_refunds(instruction_id) r WHERE r.credit=about),about));
   IF theirs IS NOT NULL THEN RETURN jsonb_build_object('error','other_case','case',theirs); END IF;
   SELECT * INTO b FROM public.trail_fare_beside(instruction_id,about);
   IF b.taken>0 AND amount+b.taken>b.room THEN RETURN '{"error":"too_much"}'; END IF;
  END IF;
 END IF;
 RETURN public.trail_fare_operator_return(operator,instruction_id,entry,case_ref,amount,already_sent,about,whole);
END;
$$;

-- 4395's functions do not know that a credit was taken over, so its tables ask here, under the lock that those functions hold. A trigger can only answer with an error, and the server reads that as the answer.
-- Another case hears what 4395 tells it where a case said that it sends the money: 'other_case', with that case (TF409, and the case is its detail).
CREATE FUNCTION public.trail_fare_answer_for_taken() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE theirs text;
BEGIN
 IF TG_TABLE_NAME='trail_fare_outside_returns' THEN theirs:=(SELECT min(t.case_ref) FROM public.trail_fare_taken(NEW.instruction) t WHERE t.credit=NEW.credit AND t.case_ref<>NEW.case_ref);
 ELSIF (SELECT m.promised+m.void>0 FROM public.trail_fare_money(NEW.id) m) THEN theirs:=public.trail_fare_taken_elsewhere(NEW.id,''); END IF;
 IF theirs IS NOT NULL THEN RAISE EXCEPTION 'case % took this credit over',theirs USING ERRCODE='TF409',DETAIL=theirs; END IF;
 RETURN NEW;
END;
$$;
-- Somebody says that nothing was sent for a credit, or that it is the same money as something else. Also where nothing is owed for it right now, because of money that somebody else recorded or that the processor returned: that can turn out to be wrong or come back.
CREATE TRIGGER trail_fare_answer_for_taken BEFORE INSERT ON public.trail_fare_outside_returns FOR EACH ROW WHEN (NEW.answer<>'sent') EXECUTE FUNCTION public.trail_fare_answer_for_taken();
-- Somebody closes the case and says how much they send by hand. That amount does not say which credit it is for. So the case that took one over does not say it either before that one is on record: then nobody could tell what may have left.
CREATE TRIGGER trail_fare_answer_for_taken AFTER UPDATE OF case_sends ON public.trail_fare_instructions FOR EACH ROW WHEN (NEW.case_sends IS NOT NULL) EXECUTE FUNCTION public.trail_fare_answer_for_taken();

-- What a case took over, or said when it was closed that it sends, may have left already, and nothing here says so yet. So nothing goes back beside it that does not fit into the rest of the charge ('too_much', TF413).
CREATE FUNCTION public.trail_fare_fits_beside() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE fits boolean:=true;
BEGIN
 IF TG_TABLE_NAME='trail_fare_outside_returns' THEN
  fits:=NOT EXISTS(SELECT FROM public.trail_fare_refunds(NEW.instruction) r CROSS JOIN public.trail_fare_beside(NEW.instruction,NEW.credit) b WHERE r.credit=NEW.credit AND r.state='offered' AND b.sends>0 AND r.owes+b.sends>b.room);
 ELSE
  fits:=(SELECT b.sends=0 OR NEW.amount_minor+b.sends<=b.room FROM public.trail_fare_beside(NEW.instruction,NEW.credit) b);
 END IF;
 IF NOT fits THEN RAISE EXCEPTION 'more than what is left beside what an operator sends by hand' USING ERRCODE='TF413'; END IF;
 RETURN NEW;
END;
$$;
-- Somebody says that a credit is money of its own, and its payer could take it from then on.
CREATE TRIGGER trail_fare_fits_beside AFTER INSERT ON public.trail_fare_outside_returns FOR EACH ROW WHEN (NEW.answer='nothing') EXECUTE FUNCTION public.trail_fare_fits_beside();
-- The payer presses, or a credit goes by itself. This is the last moment, for whatever offered it meanwhile, as an entry that was corrected, or a credit that the carrier states again.
CREATE TRIGGER trail_fare_fits_beside BEFORE INSERT ON public.trail_fare_credit_requests FOR EACH ROW EXECUTE FUNCTION public.trail_fare_fits_beside();

-- An entry of the case that took a credit over was wrong, so that case has it again, and may have sent the money. Another case may have said something about it meanwhile.
CREATE FUNCTION public.trail_fare_has_again() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(NEW.credit,public.trail_fare_asked_anew(i.id,NEW.credit))
  WHERE i.id=NEW.instruction AND EXISTS(SELECT FROM public.trail_fare_taken(i.id) t WHERE t.credit=NEW.credit);
 RETURN NULL;
END;
$$;
CREATE TRIGGER trail_fare_has_again AFTER UPDATE OF corrected_at ON public.trail_fare_outside_returns FOR EACH ROW WHEN (NEW.corrected_at IS NOT NULL AND NEW.credit IS NOT NULL) EXECUTE FUNCTION public.trail_fare_has_again();

-- 4395 writes a credit anew when the carrier states another amount for it. Which case took it over, and when, stays with it: that case may have sent the money by then.
CREATE FUNCTION public.trail_fare_keep_taken() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 NEW.held_credits:=NEW.held_credits||coalesce((SELECT jsonb_object_agg(x.key,(NEW.held_credits->x.key)||jsonb_build_object('taken',x.value->'taken','taken_at',x.value->'taken_at')) FROM jsonb_each(OLD.held_credits) x
  WHERE x.value?'taken' AND NEW.held_credits->x.key->'amount_minor'<>x.value->'amount_minor'),'{}');
 RETURN NEW;
END;
$$;
CREATE TRIGGER trail_fare_keep_taken BEFORE UPDATE OF held_credits ON public.trail_fare_instructions FOR EACH ROW WHEN (OLD.held_credits<>NEW.held_credits) EXECUTE FUNCTION public.trail_fare_keep_taken();

-- For operators, beside trail_fare_operator_row: what becomes of a credit without its payer. `waits`: it is there for the payer, and `from` is when it goes back by itself. Without `from` something else has to be settled first,
-- or their bank decides. `asked`: nobody pressed for it, it was asked for by itself. `taken`: an operator took it over, `since` then, and `case` has nothing on record for it yet. `stuck`: it was still there after a week, also once it is settled.
CREATE FUNCTION public.trail_fare_by_itself(instruction_ids uuid[]) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
 SELECT jsonb_build_object('instruction',g.id,'credit',x.credit,'amount',x.minor,'how',x.how,'from',x.due,'case',x.taken,'since',x.since)
 FROM public.trail_fare_instructions g CROSS JOIN LATERAL (
  WITH t AS MATERIALIZED (SELECT * FROM public.trail_fare_takeable(g.id)),
  h AS (SELECT e.key AS credit,e.value AS had,o.case_ref AS taken,o.since,EXISTS(SELECT FROM public.trail_fare_credit_requests q WHERE q.instruction=g.id AND q.credit=e.key) AS asked
   FROM jsonb_each(g.held_credits) e LEFT JOIN public.trail_fare_taken(g.id) o ON o.credit=e.key WHERE e.key NOT IN (SELECT t.credit FROM t))
  SELECT t.credit,t.minor,'waits' AS how,CASE WHEN t.clear THEN t.since+interval '1 day' END AS due,NULL::text AS taken,NULL::timestamptz AS since FROM t
  UNION ALL SELECT h.credit,(h.had->>'amount_minor')::bigint,'asked',NULL,NULL,NULL FROM h WHERE h.asked AND h.had?'self'
  UNION ALL SELECT h.credit,(h.had->>'amount_minor')::bigint,CASE WHEN h.taken IS NULL THEN 'stuck' ELSE 'taken' END,NULL,h.taken,h.since FROM h WHERE h.taken IS NOT NULL OR (NOT h.asked AND h.had?'stuck')) x
 WHERE g.id=ANY($1) AND g.held_credits<>'{}' ORDER BY g.id,x.credit;
$$;

-- For operators: the payments of one payer, by that person's id, those first of which money still has to go back. A deletion that waits names the person and not the payment. Also by the case under which a credit was taken over.
CREATE FUNCTION public.trail_fare_operator_find_payer(word text) RETURNS SETOF jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET jit = off AS $$
 SELECT public.trail_fare_operator_row(x.id) FROM (SELECT g.id,g.created_at,public.trail_fare_return_owed(g.id)>0 AS owes FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND (g.payer=CASE WHEN $1 ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN $1::uuid END
    OR (g.held_credits<>'{}' AND EXISTS(SELECT FROM jsonb_each(g.held_credits) h WHERE h.value->>'taken'=$1)))
   ORDER BY owes DESC,g.created_at DESC,g.id LIMIT 50) x ORDER BY x.owes DESC,x.created_at DESC,x.id;
$$;

REVOKE ALL ON FUNCTION public.trail_fare_takeable(uuid), public.trail_fare_due_looks(integer), public.trail_fare_credit_by_itself(uuid,jsonb), public.trail_fare_taken(uuid), public.trail_fare_taken_elsewhere(uuid,text,text), public.trail_fare_beside(uuid,text),
 public.trail_fare_operator_take_over(uuid,uuid,text,text), public.trail_fare_operator_sent(uuid,uuid,uuid,text,bigint,boolean,text,boolean), public.trail_fare_asked_anew(uuid,text),
 public.trail_fare_answer_for_taken(), public.trail_fare_fits_beside(), public.trail_fare_has_again(), public.trail_fare_keep_taken(),
 public.trail_fare_by_itself(uuid[]), public.trail_fare_operator_find_payer(text)
 FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.trail_fare_due_looks(integer), public.trail_fare_credit_by_itself(uuid,jsonb), public.trail_fare_operator_take_over(uuid,uuid,text,text),
 public.trail_fare_operator_sent(uuid,uuid,uuid,text,bigint,boolean,text,boolean), public.trail_fare_by_itself(uuid[]), public.trail_fare_operator_find_payer(text) TO service_role;

DO $post$
DECLARE item record; role_name text; nobody constant uuid:='00000000-0000-0000-0000-000000000000';
BEGIN
  FOR item IN SELECT * FROM (VALUES ('public.trail_fare_takeable(uuid)', false), ('public.trail_fare_due_looks(integer)', true), ('public.trail_fare_credit_by_itself(uuid,jsonb)', true),
    ('public.trail_fare_taken(uuid)', false), ('public.trail_fare_taken_elsewhere(uuid,text,text)', false), ('public.trail_fare_operator_take_over(uuid,uuid,text,text)', true), ('public.trail_fare_answer_for_taken()', false), ('public.trail_fare_keep_taken()', false),
    ('public.trail_fare_asked_anew(uuid,text)', false), ('public.trail_fare_has_again()', false),
    ('public.trail_fare_beside(uuid,text)', false), ('public.trail_fare_operator_sent(uuid,uuid,uuid,text,bigint,boolean,text,boolean)', true), ('public.trail_fare_fits_beside()', false),
    ('public.trail_fare_by_itself(uuid[])', true), ('public.trail_fare_operator_find_payer(text)', true)) AS v(owner, service) LOOP
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(role_name, item.owner, 'EXECUTE') IS DISTINCT FROM (item.service AND role_name = 'service_role') THEN
        RAISE EXCEPTION 'POSTCONDITION FAILED: % has the wrong access to %', role_name, item.owner;
      END IF;
    END LOOP;
  END LOOP;
  -- The text of a function is only read when it runs, so each one runs once here, for nobody.
  IF EXISTS(SELECT FROM public.trail_fare_takeable(nobody)) OR EXISTS(SELECT FROM public.trail_fare_due_looks(0)) OR public.trail_fare_credit_by_itself(nobody,'{}') IS NOT NULL
    OR public.trail_fare_taken_elsewhere(nobody,'CASE-0') IS NOT NULL OR public.trail_fare_operator_take_over(nobody,nobody,'none','CASE-0') IS DISTINCT FROM '{"error":"not_found"}'
    OR public.trail_fare_operator_sent(nobody,nobody,nobody,'CASE-0',1) IS DISTINCT FROM '{"error":"not_found"}' OR EXISTS(SELECT FROM public.trail_fare_beside(nobody,'none')) OR public.trail_fare_asked_anew(nobody,'none') IS NOT NULL
    OR EXISTS(SELECT FROM public.trail_fare_by_itself(ARRAY[nobody])) OR EXISTS(SELECT FROM public.trail_fare_operator_find_payer(nobody::text)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED: a payment that nobody made is looked at';
  END IF;
END $post$;

NOTIFY pgrst, 'reload schema';
COMMIT;
