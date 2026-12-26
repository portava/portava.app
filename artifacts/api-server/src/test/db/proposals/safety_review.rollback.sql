-- Takes safety_review.sql out again. It refuses while the switches are on, while a restriction is in force and while an appeal
-- is open: nobody would be left to lift or answer it. Afterwards the tables of 4422 are missing. Apply 4422 again if its way
-- is wanted; otherwise leave ban_return_enabled off, and the server reads none of them.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.feature_flags WHERE enabled AND flag IN ('ban_return_enabled','safety_review_enabled')) THEN RAISE EXCEPTION 'safety_review: turn the switches off first'; END IF;
  IF EXISTS (SELECT 1 FROM public.safety_restrictions WHERE state='active') OR EXISTS (SELECT 1 FROM public.safety_reviews WHERE outcome IS NULL) THEN RAISE EXCEPTION 'safety_review: a restriction is in force or an appeal is open'; END IF;
END $guard$;
DROP TRIGGER IF EXISTS safety_ban_lifted ON public.user_account_states; DROP TRIGGER IF EXISTS safety_case_appealed ON public.appeals;
DROP TABLE IF EXISTS public.ban_reviews, public.account_ending_notices, public.safety_reviews, public.safety_restrictions, public.matching_exclusions, public.safety_match_checks, public.safety_matches, public.safety_match_signs, public.safety_cases;
DROP FUNCTION IF EXISTS public.safety_ban_lifted(), public.safety_case_clock(), public.safety_case_ended(), public.safety_case_still_open(), public.safety_case_appealed(), public.bans_to_review(uuid,integer), public.ban_review_note(uuid,uuid,text), public.safety_match_ask(uuid,uuid,text,text), public.safety_match_explain(uuid,uuid,text), public.account_ending_notice_withdraw(uuid,uuid), public.safety_restriction_end(uuid,text,uuid), public.safety_case_end(text,text), public.safety_case_confirm(text,uuid,text),
  public.safety_case_propose(uuid,uuid,text,text,text,text,text,timestamptz,integer), public.safety_admin(uuid), public.safety_case_longest(text), public.safety_cases_to_sign(integer), public.safety_accounts_to_check(integer), public.safety_forget(),
  public.safety_match_decide(uuid,text,uuid,text), public.safety_restriction_impose(jsonb), public.safety_restriction_extend(uuid,integer,text,uuid,text,text), public.safety_review_decide(uuid,uuid,text,text,boolean), public.safety_review_delay(uuid,uuid,timestamptz,text), public.safety_review_numbers(), public.account_ending_notice_give(uuid,text,text,timestamptz,text,uuid);
COMMIT;
