-- PROPOSAL for review. Takes back trailCreditReturnProposal.sql. Run it before 4395's rollback, which drops what these functions read.
--
-- What comes back: a credit that its payer never asks for stays where it is. It is owed all the same, stops the deletion of the account
-- and the removal of 4395, only its payer can take it, and no operator can settle it.
--
-- No money is moved or forgotten. What was asked for by itself is a refund like any other, and the sweep goes on sending it. What an
-- operator took over, or what became a question after a week, stays a question of 4395 with its answers. The marks in held_credits stay
-- as well and mean nothing to 4395. So nobody sees any more that a case has a credit, and another case can answer for it although the
-- money may have left. This names those credits as a warning and goes on. Better have the cases say before that what became of the money.
-- Lost is only when each payment is looked at next, so after installing it again all are looked at first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $taken$ DECLARE one record; BEGIN
  FOR one IN SELECT g.id, public.trail_fare_taken_elsewhere(g.id, '') AS theirs FROM public.trail_fare_instructions g WHERE g.held_credits <> '{}' ORDER BY g.id LOOP
    IF one.theirs IS NOT NULL THEN RAISE WARNING 'Payment %: case % took a credit over and has not said yet what became of the money', one.id, one.theirs; END IF;
  END LOOP;
END $taken$;
DROP TRIGGER trail_fare_keep_taken ON public.trail_fare_instructions;
DROP TRIGGER trail_fare_answer_for_taken ON public.trail_fare_instructions;
DROP TRIGGER trail_fare_answer_for_taken ON public.trail_fare_outside_returns;
DROP TRIGGER trail_fare_fits_beside ON public.trail_fare_outside_returns;
DROP TRIGGER trail_fare_fits_beside ON public.trail_fare_credit_requests;
DROP TRIGGER trail_fare_has_again ON public.trail_fare_outside_returns;
DROP FUNCTION public.trail_fare_has_again();
DROP FUNCTION public.trail_fare_fits_beside();
DROP FUNCTION public.trail_fare_keep_taken();
DROP FUNCTION public.trail_fare_answer_for_taken();
DROP FUNCTION public.trail_fare_operator_find_payer(text);
DROP FUNCTION public.trail_fare_by_itself(uuid[]);
DROP FUNCTION public.trail_fare_operator_sent(uuid,uuid,uuid,text,bigint,boolean,text,boolean);
DROP FUNCTION public.trail_fare_operator_take_over(uuid,uuid,text,text);
DROP FUNCTION public.trail_fare_beside(uuid,text);
DROP FUNCTION public.trail_fare_taken_elsewhere(uuid,text,text);
DROP FUNCTION public.trail_fare_asked_anew(uuid,text);
DROP FUNCTION public.trail_fare_taken(uuid);
DROP FUNCTION public.trail_fare_credit_by_itself(uuid,jsonb);
DROP FUNCTION public.trail_fare_due_looks(integer);
DROP FUNCTION public.trail_fare_takeable(uuid);
DROP INDEX public.trail_fare_credit_looks;
ALTER TABLE public.trail_fare_instructions DROP COLUMN credit_look_at;
NOTIFY pgrst, 'reload schema';
COMMIT;
