-- PROPOSAL, not a migration. Unnumbered: it goes in after market_activation.sql. Nothing applies this file except its test,
-- safetyReview.db.test.ts.
--
-- Planning brief of 26 December 2026, questions 1 to 5. It replaces how 4422 meant to recognise a banned person who signs up
-- again. 4422 gave the new account a low trust score by itself. Now a match only starts a review by a person.
--
--   safety_cases             a confirmed ban that may be matched: what was found, by whom, on what authority, and until when.
--                            Only the team reads it. It has a review date and an end date from its first moment
--   safety_match_signs       what the matching reads: a case reference, the kind of match, the end, how urgent. Nothing about
--                            what the ban was for, and nobody's account
--   safety_matches           new accounts to look at. A match changes nothing for the person
--   safety_match_checks      which accounts were compared. Forgotten after 30 days
--   matching_exclusions      whose objection to the matching was accepted
--   safety_restrictions      what a person of the team decided: which features, why, until when, with a case number
--   safety_reviews           appeals and other requests, also from somebody who is signed out, with their deadlines
--   account_ending_notices   the notice before an account ends for good (Thailand: generally 30 days)
--   ban_reviews              that somebody looked again at a ban that is in force, every six months, matched or not
--
-- THE PERIODS are the pilot of the brief: 90 days for spam, one year for repeated harm, two years for severe harm. They count
-- from the day of the decision and deleting the account does not make them longer. They stand in no law.
--
-- WHEN A CASE ENDS (lifted, overturned, somebody else, run out) its signs go, its matches end and every restriction that came
-- from it is lifted, in the same transaction.
-- Rollback: safety_review.rollback.sql, and after it 4422 again if it is still wanted.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.market_feature_ready(text)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (safety_review): market_activation.sql is not applied'; END IF;
  IF to_regclass('public.ban_return_signs') IS NULL THEN
    -- Its tables are gone once this file has been applied. Then it is applied again, and nothing is left to look at.
    IF to_regclass('public.safety_match_signs') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (safety_review): 4422 is not applied'; END IF;
  -- 4422 was never switched on, so its tables are empty. If they are not, somebody has to look: nothing is converted here.
  ELSIF EXISTS (SELECT 1 FROM public.ban_return_signs) OR EXISTS (SELECT 1 FROM public.ban_return_matches) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (safety_review): 4422 holds rows. Older bans are taken over one by one, never all at once';
  END IF;
END $guard$;

-- ── What 4422 did, taken out ────────────────────────────────────────────────
DO $old$
BEGIN
  IF to_regclass('public.ban_return_signs') IS NOT NULL THEN
    DROP TABLE public.ban_return_signs, public.ban_return_matches, public.ban_return_checks;
    DROP FUNCTION public.ban_return_sign_lost_account(), public.ban_return_bans_to_sign(integer), public.ban_return_accounts_to_check(integer), public.ban_return_forget();
    DROP INDEX IF EXISTS public.trust_events_returning_once;
  END IF;
END $old$;

-- ── Cases ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.safety_case_longest(p_severity text) RETURNS interval LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
  SELECT CASE p_severity WHEN 'spam' THEN interval '90 days' WHEN 'repeated_harm' THEN interval '1 year' WHEN 'severe_harm' THEN interval '2 years' END;
$fn$;
CREATE TABLE IF NOT EXISTS public.safety_cases (
  case_ref text PRIMARY KEY CHECK (case_ref ~ '^SC-[0-9A-F]{12}$'),
  subject_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  offence text NOT NULL CHECK (offence IN ('spam','fake_information','harassment','scam','violence','sexual','child_safety')),
  severity text NOT NULL CHECK (severity IN ('spam','repeated_harm','severe_harm')),
  -- What was found, on what authority, and where the evidence is. Not the evidence.
  finding text CHECK (length(btrim(finding)) BETWEEN 20 AND 2000),
  authority text CHECK (length(btrim(authority)) BETWEEN 5 AND 500),
  evidence_ref text CHECK (length(btrim(evidence_ref)) BETWEEN 3 AND 300),
  notice_given_at timestamptz NOT NULL,
  appeal_status text NOT NULL CHECK (appeal_status IN ('not_appealed','appeal_rejected')),
  decided_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  proposed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  reviewed_at timestamptz,
  review_due_at timestamptz,
  -- Who looked, when, and what they wrote: at the confirmation and at every later look.
  reviews jsonb NOT NULL DEFAULT '[]',
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','active','ended')),
  ended_at timestamptz,
  ended_why text CHECK (ended_why IN ('lifted','overturned','mistaken_identity','expired','not_confirmed','not_reviewed')),
  CONSTRAINT safety_cases_offence CHECK (severity=CASE WHEN offence IN ('spam','fake_information') THEN 'spam' WHEN offence IN ('harassment','scam') THEN 'repeated_harm' ELSE 'severe_harm' END),
  CONSTRAINT safety_cases_end CHECK (expires_at > decided_at AND expires_at <= decided_at + public.safety_case_longest(severity)),
  CONSTRAINT safety_cases_active CHECK (state<>'active' OR (confirmed_at IS NOT NULL AND reviewed_at IS NOT NULL AND review_due_at <= reviewed_at + interval '6 months' AND finding IS NOT NULL AND authority IS NOT NULL AND evidence_ref IS NOT NULL)),
  CONSTRAINT safety_cases_ended CHECK ((state='ended')=(ended_at IS NOT NULL) AND (state='ended')=(ended_why IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS safety_cases_one_open ON public.safety_cases (subject_user_id) WHERE state<>'ended';
CREATE INDEX IF NOT EXISTS safety_cases_expires ON public.safety_cases (expires_at) WHERE state<>'ended';

CREATE TABLE IF NOT EXISTS public.safety_match_signs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_ref text NOT NULL REFERENCES public.safety_cases(case_ref) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email','phone')),
  code text NOT NULL CHECK (code ~ '^[0-9a-f]{64}$'),
  review_priority text NOT NULL CHECK (review_priority IN ('standard','raised','urgent')),
  expires_at timestamptz NOT NULL,
  CONSTRAINT safety_match_signs_once UNIQUE (case_ref, kind)
);
CREATE INDEX IF NOT EXISTS safety_match_signs_code ON public.safety_match_signs (code);
CREATE TABLE IF NOT EXISTS public.safety_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  case_ref text NOT NULL REFERENCES public.safety_cases(case_ref) ON DELETE CASCADE,
  matched_on text NOT NULL CHECK (matched_on IN ('email','phone')),
  review_priority text NOT NULL CHECK (review_priority IN ('standard','raised','urgent')),
  state text NOT NULL DEFAULT 'review' CHECK (state IN ('review','not_them','no_action','restricted','ended')),
  look_due_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  decided_at timestamptz,
  reasons text CHECK (length(btrim(reasons)) BETWEEN 20 AND 2000),
  -- The person's own explanation: asked by whom and when, and what they said.
  asked_at timestamptz,
  asked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  explanation text CHECK (length(btrim(explanation)) BETWEEN 2 AND 3000),
  explained_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT safety_matches_once UNIQUE (user_id, case_ref),
  CONSTRAINT safety_matches_decided CHECK (state IN ('review','ended') OR (decided_at IS NOT NULL AND reasons IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS safety_matches_state ON public.safety_matches (state, look_due_at);
CREATE TABLE IF NOT EXISTS public.safety_match_checks (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  forget_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  CONSTRAINT safety_match_checks_short CHECK (forget_at <= checked_at + interval '30 days')
);
CREATE TABLE IF NOT EXISTS public.matching_exclusions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  accepted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  accepted_at timestamptz NOT NULL DEFAULT now()
);

-- ── Restrictions, appeals, notices ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.safety_restrictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_number text NOT NULL UNIQUE CHECK (case_number ~ '^RS-[0-9A-F]{10}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  match_id uuid REFERENCES public.safety_matches(id) ON DELETE SET NULL,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  features text[] NOT NULL CHECK (cardinality(features) BETWEEN 1 AND 5 AND features <@ ARRAY['hosting','messaging','private_plan_access','location_plan_join','account']),
  reasons text NOT NULL CHECK (length(btrim(reasons)) BETWEEN 20 AND 2000),
  facts text NOT NULL CHECK (length(btrim(facts)) BETWEEN 20 AND 2000),
  automation text NOT NULL CHECK (length(btrim(automation)) BETWEEN 10 AND 1000),
  urgent boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL,
  first_end timestamptz NOT NULL,
  imposed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  extensions jsonb NOT NULL DEFAULT '[]',
  -- The secret half of the case number, as a fingerprint. With both somebody who is signed out can ask for a review.
  code_sha256 text NOT NULL CHECK (code_sha256 ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','lifted','expired')),
  ended_at timestamptz,
  -- A restriction ends by itself. It is short, and the whole account can only be held for three days and only when it is urgent.
  CONSTRAINT safety_restrictions_short CHECK (first_end > starts_at AND first_end <= starts_at + CASE WHEN 'account'=ANY(features) THEN interval '72 hours' ELSE interval '14 days' END),
  CONSTRAINT safety_restrictions_longest CHECK (ends_at >= starts_at AND ends_at <= starts_at + interval '90 days'),
  CONSTRAINT safety_restrictions_account CHECK (NOT 'account'=ANY(features) OR urgent),
  CONSTRAINT safety_restrictions_ended CHECK ((state='active')=(ended_at IS NULL))
);
CREATE INDEX IF NOT EXISTS safety_restrictions_user ON public.safety_restrictions (user_id);
CREATE INDEX IF NOT EXISTS safety_restrictions_active ON public.safety_restrictions (ends_at) WHERE state='active';

CREATE TABLE IF NOT EXISTS public.safety_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^RV-[0-9A-F]{10}$'),
  -- `urgent_check` opens by itself with an urgent restriction, so that a second person looks also when nobody objects.
  kind text NOT NULL CHECK (kind IN ('appeal','urgent_check','contact','danger')),
  restriction_id uuid REFERENCES public.safety_restrictions(id) ON DELETE CASCADE,
  -- Only for a request without a case number: how to answer. It is never compared with an account by itself.
  contact text CHECK (length(contact) BETWEEN 5 AND 200),
  statement text NOT NULL CHECK (length(btrim(statement)) BETWEEN 10 AND 3000),
  market text CHECK (market IN ('US','VN','JP','PH','TH')),
  received_at timestamptz NOT NULL DEFAULT now(),
  look_due_at timestamptz NOT NULL,
  decide_due_at timestamptz NOT NULL,
  first_look_at timestamptz,
  first_look_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  delay_reason text CHECK (length(btrim(delay_reason)) BETWEEN 20 AND 1000),
  delay_approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  outcome text CHECK (outcome IN ('lifted','kept','answered')),
  outcome_reasons text CHECK (length(btrim(outcome_reasons)) BETWEEN 20 AND 3000),
  decided_at timestamptz,
  decided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  forget_at timestamptz,
  CONSTRAINT safety_reviews_appeal CHECK ((kind IN ('appeal','urgent_check'))=(restriction_id IS NOT NULL)),
  CONSTRAINT safety_reviews_decided CHECK ((outcome IS NULL)=(decided_at IS NULL) AND (outcome IS NULL)=(outcome_reasons IS NULL) AND (outcome IS NULL OR (restriction_id IS NOT NULL)=(outcome<>'answered')))
);
CREATE UNIQUE INDEX IF NOT EXISTS safety_reviews_one_open ON public.safety_reviews (restriction_id, kind) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS safety_reviews_due ON public.safety_reviews (decide_due_at) WHERE outcome IS NULL;

CREATE TABLE IF NOT EXISTS public.account_ending_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  reasons text NOT NULL CHECK (length(btrim(reasons)) BETWEEN 20 AND 2000),
  notified_at timestamptz NOT NULL DEFAULT now(),
  effective_at timestamptz NOT NULL,
  -- Thailand, clause 13: a law or order that forbids the notice, or a repeated or serious violation that the terms name.
  exception text CHECK (length(btrim(exception)) BETWEEN 20 AND 1000),
  given_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  withdrawn_at timestamptz,
  withdrawn_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- A notice is about one decision. 30 days after its day it stands for nothing any more, and a new one is needed.
  expires_at timestamptz NOT NULL,
  CONSTRAINT account_ending_notices_end CHECK (expires_at > effective_at AND expires_at <= effective_at + interval '30 days'),
  CONSTRAINT account_ending_notices_thailand CHECK (market<>'TH' OR exception IS NOT NULL OR effective_at >= notified_at + interval '30 days'),
  CONSTRAINT account_ending_notices_order CHECK (effective_at >= notified_at)
);
-- A ban without an end is looked at again every six months. What nobody has looked at stays in force and is shown as late. The
-- owner decided on 26 December 2026 that no ban ends by a timer: a person lifts it, or it stays.
CREATE TABLE IF NOT EXISTS public.ban_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- The ban it is about, by its own day. A later ban needs looks of its own.
  banned_at timestamptz NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 20 AND 1000)
);
CREATE INDEX IF NOT EXISTS ban_reviews_latest ON public.ban_reviews (user_id, banned_at, reviewed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS account_ending_notices_one ON public.account_ending_notices (user_id) WHERE withdrawn_at IS NULL;

-- ── Rules that a column cannot say ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.safety_admin(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=p_user AND p.role='admin' AND p.account_status='active'
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=p.id AND s.state IN ('banned','suspended') AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now())));
$fn$;

-- A case is made from a ban that is in force, with the clock of that ban. Nobody types a date.
CREATE OR REPLACE FUNCTION public.safety_case_propose(p_user uuid, p_by uuid, p_market text, p_offence text, p_finding text, p_authority text, p_evidence_ref text, p_notice_given_at timestamptz, p_days integer DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE ban record; severity text; ends timestamptz; ref text := 'SC-'||upper(substr(replace(pg_catalog.gen_random_uuid()::text,'-',''),1,12));
BEGIN
  IF NOT public.safety_admin(p_by) OR p_by=p_user THEN RAISE EXCEPTION 'safety_case_not_allowed'; END IF;
  SELECT s.created_at, s.expires_at INTO ban FROM public.user_account_states s WHERE s.user_id=p_user AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()) ORDER BY s.created_at DESC LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'safety_case_no_ban_in_force'; END IF;
  -- An appeal that is open or was accepted keeps the ban out of the matching.
  IF EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=p_user AND a.state::text IN ('submitted','under_review')) THEN RAISE EXCEPTION 'safety_case_appeal_open'; END IF;
  IF EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=p_user AND a.state::text='approved' AND a.updated_at>=ban.created_at) THEN RAISE EXCEPTION 'safety_case_appeal_accepted'; END IF;
  severity := CASE WHEN p_offence IN ('spam','fake_information') THEN 'spam' WHEN p_offence IN ('harassment','scam') THEN 'repeated_harm' WHEN p_offence IN ('violence','sexual','child_safety') THEN 'severe_harm' END;
  IF severity IS NULL THEN RAISE EXCEPTION 'safety_case_unclassified' USING HINT='What was not found out for certain is not matched.'; END IF;
  IF p_notice_given_at IS NULL OR p_notice_given_at>pg_catalog.now() THEN RAISE EXCEPTION 'safety_case_no_notice'; END IF;
  ends := least(ban.created_at+public.safety_case_longest(severity), ban.created_at+pg_catalog.make_interval(days => p_days), ban.expires_at);
  -- What turned out to be wrong is not brought up a second time.
  IF EXISTS (SELECT 1 FROM public.safety_cases c WHERE c.subject_user_id=p_user AND c.decided_at=ban.created_at AND c.ended_why IN ('overturned','mistaken_identity')) THEN RAISE EXCEPTION 'safety_case_was_wrong'; END IF;
  IF ends<=pg_catalog.now() THEN RAISE EXCEPTION 'safety_case_over' USING HINT='The clock of the ban itself has run out.'; END IF;
  INSERT INTO public.safety_cases(case_ref,subject_user_id,market,offence,severity,finding,authority,evidence_ref,notice_given_at,appeal_status,decided_at,expires_at,proposed_by)
    VALUES(ref,p_user,p_market,p_offence,severity,p_finding,p_authority,p_evidence_ref,p_notice_given_at,
      CASE WHEN EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=p_user AND a.state::text='denied') THEN 'appeal_rejected' ELSE 'not_appealed' END,ban.created_at,ends,p_by);
  RETURN ref;
END;$fn$;
-- A second person confirms it, and somebody else than who proposed it looks again at the latest every six months. Both write down
-- what they saw. An appeal that came in meanwhile stops both.
CREATE OR REPLACE FUNCTION public.safety_case_confirm(p_case text, p_by uuid, p_note text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE c public.safety_cases;
BEGIN
  SELECT * INTO c FROM public.safety_cases WHERE case_ref=p_case FOR UPDATE;
  IF NOT FOUND OR c.state='ended' OR c.expires_at<=pg_catalog.now() THEN RETURN false; END IF;
  IF NOT public.safety_admin(p_by) OR p_by IS NOT DISTINCT FROM c.subject_user_id THEN RAISE EXCEPTION 'safety_case_not_allowed'; END IF;
  IF c.proposed_by IS NOT DISTINCT FROM p_by OR (c.state='proposed' AND c.proposed_by IS NULL) THEN RAISE EXCEPTION 'safety_case_needs_second_person'; END IF;
  IF length(btrim(coalesce(p_note,''))) NOT BETWEEN 20 AND 1000 THEN RAISE EXCEPTION 'safety_case_needs_words'; END IF;
  IF EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=c.subject_user_id AND a.state::text IN ('submitted','under_review')) THEN RAISE EXCEPTION 'safety_case_appeal_open'; END IF;
  IF EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=c.subject_user_id AND a.state::text='approved' AND a.updated_at>=c.decided_at) THEN RAISE EXCEPTION 'safety_case_appeal_accepted'; END IF;
  UPDATE public.safety_cases SET state='active', confirmed_by=CASE WHEN c.state='proposed' THEN p_by ELSE confirmed_by END, confirmed_at=coalesce(confirmed_at,pg_catalog.now()),
    reviewed_at=pg_catalog.now(), review_due_at=least(pg_catalog.now()+interval '6 months', c.expires_at), reviews=reviews||pg_catalog.jsonb_build_object('by',p_by,'at',pg_catalog.now(),'note',p_note) WHERE case_ref=p_case;
  RETURN true;
END;$fn$;
CREATE OR REPLACE FUNCTION public.safety_case_end(p_case text, p_why text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  WITH done AS (UPDATE public.safety_cases SET state='ended', ended_at=pg_catalog.now(), ended_why=p_why WHERE case_ref=p_case AND state<>'ended' RETURNING 1) SELECT EXISTS (SELECT 1 FROM done);
$fn$;

-- Lifts one restriction with everything that carries it out.
CREATE OR REPLACE FUNCTION public.safety_restriction_end(p_id uuid, p_state text, p_by uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.safety_restrictions;
BEGIN
  UPDATE public.safety_restrictions SET state=p_state, ended_at=pg_catalog.now(), ends_at=least(ends_at,greatest(pg_catalog.now(),starts_at)) WHERE id=p_id AND state='active' RETURNING * INTO r;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.trust_restrictions SET lifted_at=pg_catalog.now(), lifted_by=p_by WHERE user_id=r.user_id AND reason='safety_review:'||r.case_number AND lifted_at IS NULL;
  UPDATE public.user_account_states SET expires_at=pg_catalog.now(), updated_at=pg_catalog.now() WHERE user_id=r.user_id AND state='suspended' AND reason='safety_review:'||r.case_number AND (expires_at IS NULL OR expires_at>pg_catalog.now());
  RETURN true;
END;$fn$;

CREATE OR REPLACE FUNCTION public.safety_case_ended() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  DELETE FROM public.safety_match_signs WHERE case_ref=NEW.case_ref;
  PERFORM public.safety_restriction_end(r.id,'lifted',NULL) FROM public.safety_restrictions r JOIN public.safety_matches m ON m.id=r.match_id WHERE m.case_ref=NEW.case_ref AND r.state='active';
  UPDATE public.safety_matches SET state='ended' WHERE case_ref=NEW.case_ref AND state IN ('review','restricted');
  RETURN NULL;
END;$fn$;
CREATE OR REPLACE TRIGGER safety_case_ended AFTER UPDATE OF state ON public.safety_cases FOR EACH ROW WHEN (NEW.state='ended' AND OLD.state<>'ended') EXECUTE FUNCTION public.safety_case_ended();
-- What is over stays over, and no date of a case can be moved to a later day.
CREATE OR REPLACE FUNCTION public.safety_case_clock() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  IF OLD.state='ended' AND NEW.state<>'ended' THEN RAISE EXCEPTION 'safety_case_is_over'; END IF;
  IF NEW.decided_at<>OLD.decided_at OR NEW.expires_at>OLD.expires_at THEN RAISE EXCEPTION 'safety_case_clock' USING HINT='The clock is the one of the decision and cannot be made longer.'; END IF;
  RETURN NEW;
END;$fn$;
CREATE OR REPLACE TRIGGER safety_case_clock BEFORE UPDATE ON public.safety_cases FOR EACH ROW EXECUTE FUNCTION public.safety_case_clock();
-- The moment a ban is lifted its case ends. A row that is deleted goes with its account, and that is no lifting.
CREATE OR REPLACE FUNCTION public.safety_ban_lifted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  -- The server writes its own clock into the end, and that can be a moment ahead of this one.
  IF NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=OLD.user_id AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()+interval '10 seconds')) THEN
    PERFORM public.safety_case_end(c.case_ref,'lifted') FROM public.safety_cases c WHERE c.subject_user_id=OLD.user_id AND c.state<>'ended';
  ELSIF NEW.state='banned' AND NEW.expires_at IS NOT NULL THEN
    -- A ban that was made shorter makes its case shorter, also for the time when the account is gone. Longer is never possible.
    UPDATE public.safety_cases SET expires_at=NEW.expires_at, review_due_at=least(review_due_at,NEW.expires_at) WHERE subject_user_id=NEW.user_id AND state<>'ended' AND expires_at>NEW.expires_at;
    UPDATE public.safety_match_signs g SET expires_at=c.expires_at FROM public.safety_cases c WHERE c.case_ref=g.case_ref AND c.subject_user_id=NEW.user_id AND g.expires_at>c.expires_at;
    UPDATE public.safety_matches m SET expires_at=c.expires_at FROM public.safety_cases c WHERE c.case_ref=m.case_ref AND c.subject_user_id=NEW.user_id AND m.expires_at>c.expires_at;
  END IF;
  RETURN NULL;
END;$fn$;
CREATE OR REPLACE TRIGGER safety_ban_lifted AFTER UPDATE ON public.user_account_states FOR EACH ROW WHEN (OLD.state='banned') EXECUTE FUNCTION public.safety_ban_lifted();

-- The job reads codes first and writes its rows a moment later. What ended in between gets no new row: it is left out, and the
-- rest of the job goes on. The share lock lets the end of a case wait for a row that is being written, so it takes that one too.
CREATE OR REPLACE FUNCTION public.safety_case_still_open() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  PERFORM 1 FROM public.safety_cases c WHERE c.case_ref=NEW.case_ref AND c.state='active' AND c.expires_at>pg_catalog.now()
    AND NOT EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=c.subject_user_id AND a.state::text IN ('submitted','under_review')) FOR SHARE OF c;
  IF NOT FOUND THEN RETURN NULL; END IF; RETURN NEW;
END;$fn$;
-- An appeal that comes in after the confirmation pauses the matching at once: the codes go, and the job makes new ones only when
-- it was denied. One that is accepted ends the case, as it would have kept the ban out from the beginning.
CREATE OR REPLACE FUNCTION public.safety_case_appealed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF NEW.state::text IN ('submitted','under_review') THEN DELETE FROM public.safety_match_signs g USING public.safety_cases c WHERE c.case_ref=g.case_ref AND c.subject_user_id=NEW.appellant_id AND c.state='active';
  ELSIF NEW.state::text='approved' THEN PERFORM public.safety_case_end(c.case_ref,'lifted') FROM public.safety_cases c WHERE c.subject_user_id=NEW.appellant_id AND c.state<>'ended' AND c.decided_at<=pg_catalog.now(); END IF;
  RETURN NULL;
END;$fn$;
CREATE OR REPLACE TRIGGER safety_case_appealed AFTER INSERT OR UPDATE OF state ON public.appeals FOR EACH ROW WHEN (NEW.appellant_id IS NOT NULL) EXECUTE FUNCTION public.safety_case_appealed();
CREATE OR REPLACE TRIGGER safety_case_still_open BEFORE INSERT ON public.safety_match_signs FOR EACH ROW EXECUTE FUNCTION public.safety_case_still_open();
CREATE OR REPLACE TRIGGER safety_case_still_open BEFORE INSERT ON public.safety_matches FOR EACH ROW EXECUTE FUNCTION public.safety_case_still_open();

-- ── What the matching asks for ──────────────────────────────────────────────
-- Confirmed cases without signs, with the confirmed contact details that the account has now. An account that is gone has none,
-- and what was deleted is never put together again.
CREATE OR REPLACE FUNCTION public.safety_cases_to_sign(p_limit integer)
RETURNS TABLE(case_ref text, email text, phone text, review_priority text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT c.case_ref, CASE WHEN u.email_confirmed_at IS NOT NULL THEN u.email::text END, CASE WHEN p.phone_verified_at IS NOT NULL THEN p.phone_e164 END,
    CASE c.severity WHEN 'spam' THEN 'standard' WHEN 'repeated_harm' THEN 'raised' ELSE 'urgent' END, c.expires_at
  FROM public.safety_cases c JOIN auth.users u ON u.id=c.subject_user_id JOIN public.profiles p ON p.id=u.id
  WHERE c.state='active' AND c.expires_at>pg_catalog.now()
    AND NOT EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=c.subject_user_id AND a.state::text IN ('submitted','under_review'))
    AND ((u.email_confirmed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.safety_match_signs g WHERE g.case_ref=c.case_ref AND g.kind='email'))
      OR (p.phone_verified_at IS NOT NULL AND p.phone_e164 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.safety_match_signs g WHERE g.case_ref=c.case_ref AND g.kind='phone')))
  ORDER BY c.confirmed_at, c.case_ref LIMIT least(greatest(p_limit,1),500);
$fn$;
-- Accounts whose address or number was confirmed in the last 14 days and was not compared yet.
CREATE OR REPLACE FUNCTION public.safety_accounts_to_check(p_limit integer)
RETURNS TABLE(user_id uuid, email text, phone text, country_code text, home_country text, country text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT u.id, u.email::text, CASE WHEN p.phone_verified_at IS NOT NULL THEN p.phone_e164 END, p.country_code, p.home_country, p.country
  FROM auth.users u JOIN public.profiles p ON p.id=u.id LEFT JOIN public.safety_match_checks c ON c.user_id=u.id
  WHERE u.email_confirmed_at IS NOT NULL AND p.account_status NOT IN ('pending_deletion','deleted')
    AND greatest(u.email_confirmed_at,p.phone_verified_at)>pg_catalog.now()-interval '14 days'
    AND (c.user_id IS NULL OR greatest(u.email_confirmed_at,p.phone_verified_at)>c.checked_at)
    AND NOT EXISTS (SELECT 1 FROM public.matching_exclusions x WHERE x.user_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=u.id AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()))
  ORDER BY u.created_at, u.id LIMIT least(greatest(p_limit,1),500);
$fn$;
-- What ends by itself. A case that nobody looked at again in time ends as well: silence is no reason to go on.
CREATE OR REPLACE FUNCTION public.safety_forget() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE gone integer := 0; n integer;
BEGIN
  SELECT count(*) INTO n FROM (SELECT public.safety_case_end(c.case_ref, CASE WHEN c.expires_at<=pg_catalog.now() THEN 'expired' WHEN c.state='proposed' THEN 'not_confirmed' ELSE 'not_reviewed' END)
    FROM public.safety_cases c WHERE c.state<>'ended' AND (c.expires_at<=pg_catalog.now() OR (c.state='active' AND c.review_due_at<=pg_catalog.now()) OR (c.state='proposed' AND c.proposed_at<=pg_catalog.now()-interval '30 days'))) x; gone := gone+n;
  SELECT count(*) INTO n FROM (SELECT public.safety_case_end(c.case_ref,'lifted') FROM public.safety_cases c WHERE c.state<>'ended' AND c.subject_user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=c.subject_user_id AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()))) x; gone := gone+n;
  -- A net under the triggers: nothing may hang on a case that is over.
  DELETE FROM public.safety_match_signs g USING public.safety_cases c WHERE c.case_ref=g.case_ref AND c.state='ended'; GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  SELECT count(*) INTO n FROM (SELECT public.safety_restriction_end(r.id,'lifted',NULL) FROM public.safety_restrictions r JOIN public.safety_matches m ON m.id=r.match_id JOIN public.safety_cases c ON c.case_ref=m.case_ref WHERE r.state='active' AND c.state='ended') x; gone := gone+n;
  UPDATE public.safety_matches m SET state='ended' FROM public.safety_cases c WHERE c.case_ref=m.case_ref AND c.state='ended' AND m.state IN ('review','restricted'); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  SELECT count(*) INTO n FROM (SELECT public.safety_restriction_end(r.id,'expired',NULL) FROM public.safety_restrictions r WHERE r.state='active' AND r.ends_at<=pg_catalog.now()) x; gone := gone+n;
  -- Ending is done always. Taking words and rows out is done only while one of the two features is confirmed and commanded.
  IF public.market_feature_ready('returning_review') IS DISTINCT FROM true AND public.market_feature_ready('safety_review') IS DISTINCT FROM true THEN RETURN gone; END IF;
  DELETE FROM public.safety_match_checks WHERE forget_at<=pg_catalog.now(); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  -- 30 days after its end a case keeps no words, and after 180 days it is gone. An appeal that is open keeps what it is about.
  UPDATE public.safety_cases c SET finding=NULL, authority=NULL, evidence_ref=NULL, reviews='[]' WHERE c.state='ended' AND c.finding IS NOT NULL AND c.ended_at<=pg_catalog.now()-interval '30 days'
    AND NOT EXISTS (SELECT 1 FROM public.safety_matches m JOIN public.safety_restrictions r ON r.match_id=m.id JOIN public.safety_reviews v ON v.restriction_id=r.id WHERE m.case_ref=c.case_ref AND v.outcome IS NULL); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  -- That a ban was wrong is remembered as long as the ban could have been matched, without a word about it.
  DELETE FROM public.safety_cases c WHERE c.state='ended' AND c.ended_at<=pg_catalog.now()-interval '180 days' AND (c.ended_why NOT IN ('overturned','mistaken_identity') OR c.expires_at<=pg_catalog.now())
    AND NOT EXISTS (SELECT 1 FROM public.safety_matches m JOIN public.safety_restrictions r ON r.match_id=m.id JOIN public.safety_reviews v ON v.restriction_id=r.id WHERE m.case_ref=c.case_ref AND v.outcome IS NULL); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  DELETE FROM public.safety_reviews WHERE forget_at<=pg_catalog.now(); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  -- A restriction goes 180 days after its end, and not while something about it is open.
  DELETE FROM public.safety_restrictions r WHERE r.state<>'active' AND r.ended_at<=pg_catalog.now()-interval '180 days' AND NOT EXISTS (SELECT 1 FROM public.safety_reviews v WHERE v.restriction_id=r.id AND (v.outcome IS NULL OR v.forget_at>pg_catalog.now())); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  DELETE FROM public.account_ending_notices WHERE coalesce(withdrawn_at,expires_at)<=pg_catalog.now()-interval '180 days'; GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  RETURN gone;
END;$fn$;

-- ── What the team does ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.safety_match_decide(p_match uuid, p_state text, p_by uuid, p_reasons text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE m public.safety_matches;
BEGIN
  IF p_state NOT IN ('not_them','no_action') THEN RAISE EXCEPTION 'match_decision_unknown'; END IF;
  SELECT * INTO m FROM public.safety_matches WHERE id=p_match FOR UPDATE;
  IF NOT FOUND OR m.state<>'review' THEN RETURN false; END IF;
  IF NOT public.safety_admin(p_by) OR p_by=m.user_id THEN RAISE EXCEPTION 'match_not_allowed'; END IF;
  UPDATE public.safety_matches SET state=p_state, decided_by=p_by, decided_at=pg_catalog.now(), reasons=p_reasons WHERE id=p_match; RETURN true;
END;$fn$;

-- Before anything is restricted the person is asked. They have 72 hours, and nothing changes for them meanwhile.
CREATE OR REPLACE FUNCTION public.safety_match_ask(p_match uuid, p_by uuid, p_title text, p_body text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE m public.safety_matches;
BEGIN
  SELECT * INTO m FROM public.safety_matches WHERE id=p_match FOR UPDATE;
  IF NOT FOUND OR m.state<>'review' OR m.asked_at IS NOT NULL THEN RETURN false; END IF;
  IF NOT public.safety_admin(p_by) OR p_by=m.user_id THEN RAISE EXCEPTION 'match_not_allowed'; END IF;
  UPDATE public.safety_matches SET asked_at=pg_catalog.now(), asked_by=p_by WHERE id=p_match;
  INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(m.user_id,'account','admin.account_notice','urgent',p_title,p_body,'/safety-review?question='||m.id,'safety_match',m.id::text,'{}');
  RETURN true;
END;$fn$;
CREATE OR REPLACE FUNCTION public.safety_match_explain(p_match uuid, p_user uuid, p_words text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  WITH done AS (UPDATE public.safety_matches SET explanation=p_words, explained_at=pg_catalog.now() WHERE id=p_match AND user_id=p_user AND state='review' AND asked_at IS NOT NULL RETURNING 1) SELECT EXISTS (SELECT 1 FROM done);
$fn$;

-- One transaction: the decision, what carries it out, and the notice with the reasons. So nobody is ever restricted without
-- having been told why, and Thailand's rule about reasons by the time of the suspension is kept by the same step.
CREATE OR REPLACE FUNCTION public.safety_restriction_impose(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.safety_restrictions; m public.safety_matches; who uuid := (p->>'user_id')::uuid; staff uuid := (p->>'imposed_by')::uuid; feature text; ref text; urgent boolean := coalesce((p->>'urgent')::boolean,false);
  wanted text[] := (SELECT array_agg(DISTINCT f ORDER BY f) FROM pg_catalog.jsonb_array_elements_text(p->'features') f); hours interval := pg_catalog.make_interval(hours => (p->>'hours')::integer); before interval;
BEGIN
  IF public.market_feature_ready('safety_review') IS DISTINCT FROM true THEN RAISE EXCEPTION 'market_feature_not_ready: safety_review'; END IF;
  IF NOT public.safety_admin(staff) OR staff=who THEN RAISE EXCEPTION 'restriction_not_allowed'; END IF;
  -- One decision about a person after the other, so that two at once cannot both miss each other below.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_restriction:'||who::text,0));
  IF p->>'match_id' IS NOT NULL THEN
    -- First the case and then the match, as the end of a case does it. A case that has ended carries nothing any more.
    SELECT case_ref INTO ref FROM public.safety_matches WHERE id=(p->>'match_id')::uuid;
    PERFORM 1 FROM public.safety_cases c WHERE c.case_ref=ref AND c.state='active' AND c.expires_at>pg_catalog.now() AND NOT EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id=c.subject_user_id AND a.state::text IN ('submitted','under_review')) FOR SHARE OF c; IF NOT FOUND THEN RAISE EXCEPTION 'match_not_open'; END IF;
    SELECT * INTO m FROM public.safety_matches WHERE id=(p->>'match_id')::uuid FOR UPDATE;
    IF NOT FOUND OR m.user_id<>who OR m.state<>'review' THEN RAISE EXCEPTION 'match_not_open'; END IF;
    -- A match says who has the address or the number today, and not who had it before.
    IF length(btrim(coalesce(p->>'corroboration','')))<20 OR (p->>'earlier_ruling_read')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'match_is_not_enough' USING HINT='It needs something that supports it, and the earlier ruling.'; END IF;
    -- Heard is somebody who answered, or who was asked and had 72 hours. Nobody can only tick a box for it.
    IF NOT urgent AND m.explained_at IS NULL AND (m.asked_at IS NULL OR m.asked_at>pg_catalog.now()-interval '72 hours') THEN RAISE EXCEPTION 'match_person_not_heard'; END IF;
  END IF;
  -- Whoever knows of an open match has to name it. Otherwise the question to the person and the earlier ruling would be left out, and
  -- the notice would say that no machine was involved.
  IF p->>'match_id' IS NULL AND EXISTS (SELECT 1 FROM public.safety_matches x JOIN public.safety_cases c ON c.case_ref=x.case_ref WHERE x.user_id=who AND x.state='review' AND c.state='active') THEN RAISE EXCEPTION 'match_has_to_be_named'; END IF;
  -- After it was lifted on a second look nobody goes on as before for 30 days, whoever it is. Only what is urgent can still be
  -- done, by somebody else than who decided it the first time, and then another person looks at it within a day.
  IF NOT urgent AND EXISTS (SELECT 1 FROM public.safety_restrictions x JOIN public.safety_reviews v ON v.restriction_id=x.id WHERE x.user_id=who AND x.features && wanted AND v.outcome='lifted' AND v.decided_at>pg_catalog.now()-interval '30 days') THEN RAISE EXCEPTION 'restriction_was_lifted'; END IF;
  -- The same person cannot make it longer by deciding it again.
  IF EXISTS (SELECT 1 FROM public.safety_restrictions x WHERE x.user_id=who AND x.features && wanted AND x.imposed_by=staff AND (x.state='active' OR x.ended_at>pg_catalog.now()-interval '30 days')) THEN RAISE EXCEPTION 'restriction_needs_second_person'; END IF;
  SELECT coalesce(sum(x.ends_at-x.starts_at),interval '0') INTO before FROM public.safety_restrictions x WHERE x.user_id=who AND x.features && wanted AND x.starts_at>pg_catalog.now()-interval '180 days';
  IF before+hours>(CASE WHEN 'account'=ANY(wanted) THEN interval '14 days' ELSE interval '90 days' END) THEN RAISE EXCEPTION 'restriction_too_long_in_all'; END IF;
  INSERT INTO public.safety_restrictions(case_number,user_id,match_id,market,features,reasons,facts,automation,urgent,ends_at,first_end,imposed_by,code_sha256)
    VALUES(p->>'case_number',who,(p->>'match_id')::uuid,p->>'market',wanted,p->>'reasons',p->>'facts',p->>'automation',urgent,pg_catalog.now()+hours,pg_catalog.now()+hours,staff,p->>'code_sha256') RETURNING * INTO r;
  FOREACH feature IN ARRAY r.features LOOP
    IF feature='account' THEN
      -- One row for each state. One that is over is written over, and one that is in force belongs to somebody else's decision.
      INSERT INTO public.user_account_states(user_id,state,reason,expires_at,set_by) VALUES(who,'suspended','safety_review:'||r.case_number,r.ends_at,staff)
        ON CONFLICT (user_id,state) DO UPDATE SET reason=excluded.reason, expires_at=excluded.expires_at, set_by=excluded.set_by, created_at=pg_catalog.now(), updated_at=pg_catalog.now() WHERE user_account_states.expires_at<=pg_catalog.now();
      IF NOT FOUND THEN RAISE EXCEPTION 'account_already_held'; END IF;
    ELSE INSERT INTO public.trust_restrictions(user_id,restriction_type,reason,expires_at) VALUES(who,feature,'safety_review:'||r.case_number,r.ends_at); END IF;
  END LOOP;
  INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(who,'account','admin.account_notice','urgent',p->>'title',p->>'notice','/safety-review?case='||r.case_number,'safety_restriction',r.id::text,'{}');
  INSERT INTO public.moderation_actions(target_user_id,action_type,reason,performed_by,metadata) VALUES(who,'safety_restriction',r.reasons,staff,pg_catalog.jsonb_build_object('case_number',r.case_number,'features',r.features,'ends_at',r.ends_at));
  -- An urgent one is looked at by a second person within 24 hours, also when nobody objects.
  IF urgent THEN INSERT INTO public.safety_reviews(reference,kind,restriction_id,statement,market,look_due_at,decide_due_at)
    VALUES('RV-'||upper(substr(replace(pg_catalog.gen_random_uuid()::text,'-',''),1,10)),'urgent_check',r.id,'An urgent restriction. A second person looks whether it was right.',r.market,pg_catalog.now()+interval '24 hours',pg_catalog.now()+interval '72 hours'); END IF;
  IF m.id IS NOT NULL THEN UPDATE public.safety_matches SET state='restricted', decided_by=staff, decided_at=pg_catalog.now(), reasons=p->>'corroboration' WHERE id=m.id; END IF;
  RETURN pg_catalog.jsonb_build_object('id',r.id,'case_number',r.case_number,'ends_at',r.ends_at);
END;$fn$;
-- Longer only with a second person, a reason, and at most 14 days at a time (the whole account: three). The person hears of it in
-- the same transaction. What somebody ended in another way does not come back by it.
CREATE OR REPLACE FUNCTION public.safety_restriction_extend(p_id uuid, p_hours integer, p_reason text, p_by uuid, p_title text, p_notice text) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.safety_restrictions; until timestamptz;
BEGIN
  SELECT * INTO r FROM public.safety_restrictions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR r.state<>'active' OR r.ends_at<=pg_catalog.now() THEN RETURN NULL; END IF;
  IF NOT public.safety_admin(p_by) OR p_by=r.user_id OR p_by IS NOT DISTINCT FROM r.imposed_by OR r.extensions @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('by',p_by)) THEN RAISE EXCEPTION 'restriction_needs_second_person'; END IF;
  IF length(btrim(coalesce(p_reason,'')))<20 OR p_hours IS NULL OR p_hours<1 OR p_hours>(CASE WHEN 'account'=ANY(r.features) THEN 72 ELSE 336 END) THEN RAISE EXCEPTION 'restriction_extension_refused'; END IF;
  until := r.ends_at+pg_catalog.make_interval(hours => p_hours);
  IF until>r.starts_at+(CASE WHEN 'account'=ANY(r.features) THEN interval '14 days' ELSE interval '90 days' END) THEN RAISE EXCEPTION 'restriction_too_long_in_all'; END IF;
  UPDATE public.user_account_states SET expires_at=until, updated_at=pg_catalog.now() WHERE user_id=r.user_id AND reason='safety_review:'||r.case_number AND state='suspended' AND expires_at>pg_catalog.now();
  IF NOT FOUND AND 'account'=ANY(r.features) THEN RAISE EXCEPTION 'restriction_was_ended'; END IF;
  UPDATE public.trust_restrictions SET expires_at=until WHERE user_id=r.user_id AND reason='safety_review:'||r.case_number AND lifted_at IS NULL AND expires_at>pg_catalog.now();
  IF NOT FOUND AND r.features<>ARRAY['account'] THEN RAISE EXCEPTION 'restriction_was_ended'; END IF;
  UPDATE public.safety_restrictions SET ends_at=until, extensions=extensions||pg_catalog.jsonb_build_object('by',p_by,'at',pg_catalog.now(),'until',until,'reason',p_reason) WHERE id=p_id;
  INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(r.user_id,'account','admin.account_notice','urgent',p_title,p_notice,'/safety-review?case='||r.case_number,'safety_restriction',r.id::text,'{}');
  RETURN until;
END;$fn$;

-- Somebody else than who imposed it, or made it longer, decides about it. `mistaken`: the match was about another person.
CREATE OR REPLACE FUNCTION public.safety_review_decide(p_review uuid, p_by uuid, p_outcome text, p_reasons text, p_mistaken boolean DEFAULT false) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v public.safety_reviews; r public.safety_restrictions;
BEGIN
  SELECT * INTO v FROM public.safety_reviews WHERE id=p_review FOR UPDATE;
  IF NOT FOUND OR v.outcome IS NOT NULL THEN RETURN false; END IF;
  IF NOT public.safety_admin(p_by) THEN RAISE EXCEPTION 'review_not_allowed'; END IF;
  IF v.restriction_id IS NOT NULL THEN
    SELECT * INTO r FROM public.safety_restrictions WHERE id=v.restriction_id FOR UPDATE;
    IF p_by=r.user_id OR p_by IS NOT DISTINCT FROM r.imposed_by OR r.extensions @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('by',p_by)) THEN RAISE EXCEPTION 'review_needs_second_person'; END IF;
  END IF;
  -- When it is lifted, everything that is open about the same restriction is answered with it.
  UPDATE public.safety_reviews SET outcome=p_outcome, outcome_reasons=p_reasons, decided_by=p_by, decided_at=pg_catalog.now(), first_look_at=coalesce(first_look_at,pg_catalog.now()), first_look_by=coalesce(first_look_by,p_by),
    forget_at=pg_catalog.now()+interval '180 days' WHERE id=p_review OR (p_outcome='lifted' AND restriction_id=v.restriction_id AND outcome IS NULL);
  IF v.restriction_id IS NOT NULL THEN
    IF p_outcome='lifted' THEN
      PERFORM public.safety_restriction_end(r.id,'lifted',p_by);
      IF p_mistaken AND r.match_id IS NOT NULL THEN UPDATE public.safety_matches SET state='not_them', reasons=p_reasons, decided_by=p_by, decided_at=pg_catalog.now() WHERE id=r.match_id; END IF;
    END IF;
    -- That a second person agreed is no news for somebody who did not ask. That it was lifted is.
    IF v.kind='appeal' OR p_outcome='lifted' THEN INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
      VALUES(r.user_id,'account','admin.account_notice','urgent','Your review '||v.reference,p_reasons,'/safety-review?case='||r.case_number,'safety_review',v.id::text,'{}'); END IF;
  END IF;
  RETURN true;
END;$fn$;
CREATE OR REPLACE FUNCTION public.safety_review_delay(p_review uuid, p_by uuid, p_until timestamptz, p_reason text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v public.safety_reviews; r public.safety_restrictions;
BEGIN
  SELECT * INTO v FROM public.safety_reviews WHERE id=p_review FOR UPDATE;
  IF NOT FOUND OR v.outcome IS NOT NULL THEN RETURN false; END IF;
  SELECT * INTO r FROM public.safety_restrictions x WHERE x.id=v.restriction_id;
  -- Somebody has to have looked already, and somebody else than that person agrees to the new date.
  IF v.first_look_at IS NULL THEN RAISE EXCEPTION 'review_not_looked_at'; END IF;
  IF NOT public.safety_admin(p_by) OR p_by IS NOT DISTINCT FROM v.first_look_by OR p_by=r.imposed_by OR p_by=r.user_id THEN RAISE EXCEPTION 'review_needs_second_person'; END IF;
  -- Seven days at a time, and never more than 17 after it was received. Whatever takes longer is decided for the person.
  IF p_until<=v.decide_due_at OR p_until>v.decide_due_at+interval '7 days' OR p_until>v.received_at+interval '17 days' OR length(btrim(coalesce(p_reason,'')))<20 THEN RAISE EXCEPTION 'review_delay_refused'; END IF;
  UPDATE public.safety_reviews SET decide_due_at=p_until, delay_reason=p_reason, delay_approved_by=p_by WHERE id=p_review;
  IF v.kind='appeal' THEN INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(r.user_id,'account','admin.account_notice','urgent','Your review '||v.reference||' takes longer','We now aim to decide by '||to_char(p_until AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')||' UTC. Why: '||p_reason,'/safety-review?case='||r.case_number,'safety_review',v.id::text,'{}'); END IF;
  RETURN true;
END;$fn$;

-- The notice before an account ends for good, and the person hears of it in the same transaction. The server gives the country of
-- the profile, and nobody types one: with another country the 30 days of Thailand would be gone.
CREATE OR REPLACE FUNCTION public.account_ending_notice_give(p_user uuid, p_market text, p_reasons text, p_effective_at timestamptz, p_exception text, p_by uuid) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF public.market_feature_ready('safety_review') IS DISTINCT FROM true THEN RAISE EXCEPTION 'market_feature_not_ready: safety_review'; END IF;
  IF NOT public.safety_admin(p_by) OR p_by=p_user THEN RAISE EXCEPTION 'restriction_not_allowed'; END IF;
  UPDATE public.account_ending_notices SET withdrawn_at=pg_catalog.now() WHERE user_id=p_user AND withdrawn_at IS NULL AND expires_at<=pg_catalog.now();
  IF EXISTS (SELECT 1 FROM public.account_ending_notices WHERE user_id=p_user AND withdrawn_at IS NULL) THEN RAISE EXCEPTION 'account_ending_notice_stands'; END IF;
  INSERT INTO public.account_ending_notices(user_id,market,reasons,effective_at,exception,given_by,expires_at) VALUES(p_user,p_market,p_reasons,p_effective_at,p_exception,p_by,p_effective_at+interval '30 days');
  INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(p_user,'account','admin.account_notice','urgent','Your account will end','Your account ends on '||to_char(p_effective_at AT TIME ZONE 'UTC','YYYY-MM-DD')||'. Why: '||p_reasons||' If this is wrong, you can object.','/appeals','account_ending_notice',p_user::text,'{}');
  RETURN p_effective_at;
END;$fn$;
CREATE OR REPLACE FUNCTION public.account_ending_notice_withdraw(p_user uuid, p_by uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF NOT public.safety_admin(p_by) OR p_by=p_user THEN RAISE EXCEPTION 'restriction_not_allowed'; END IF;
  UPDATE public.account_ending_notices SET withdrawn_at=pg_catalog.now(), withdrawn_by=p_by WHERE user_id=p_user AND withdrawn_at IS NULL; IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
    VALUES(p_user,'account','admin.account_notice','urgent','Your account will not end','We took back the notice that your account will end.','/appeals','account_ending_notice',p_user::text,'{}');
  RETURN true;
END;$fn$;

-- The bans that somebody has to look at again. The longest wait comes first.
CREATE OR REPLACE FUNCTION public.bans_to_review(p_by uuid, p_limit integer) RETURNS TABLE(user_id uuid, handle text, reason text, banned_at timestamptz, ends_at timestamptz, last_look timestamptz, last_note text, due_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT s.user_id,p.handle::text,s.reason,s.created_at,s.expires_at,r.reviewed_at,r.note,coalesce(r.reviewed_at,s.created_at)+interval '6 months'
  FROM public.user_account_states s JOIN public.profiles p ON p.id=s.user_id LEFT JOIN LATERAL (SELECT b.reviewed_at,b.note FROM public.ban_reviews b WHERE b.user_id=s.user_id AND b.banned_at=s.created_at ORDER BY b.reviewed_at DESC LIMIT 1) r ON true
  WHERE s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()) AND s.user_id<>p_by AND coalesce(r.reviewed_at,s.created_at)<=pg_catalog.now()-interval '6 months'
  ORDER BY coalesce(r.reviewed_at,s.created_at), s.user_id LIMIT least(greatest(p_limit,1),200);
$fn$;
-- It is still right. If it is not, the ban is lifted in the ordinary way, and then there is nothing to note here.
CREATE OR REPLACE FUNCTION public.ban_review_note(p_user uuid, p_by uuid, p_note text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE banned timestamptz;
BEGIN
  IF public.market_feature_ready('safety_review') IS DISTINCT FROM true THEN RAISE EXCEPTION 'market_feature_not_ready: safety_review'; END IF;
  IF NOT public.safety_admin(p_by) OR p_by=p_user THEN RAISE EXCEPTION 'safety_case_not_allowed'; END IF;
  SELECT s.created_at INTO banned FROM public.user_account_states s WHERE s.user_id=p_user AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()) FOR SHARE; IF NOT FOUND THEN RETURN false; END IF;
  -- Whoever set it does not confirm it alone.
  IF EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=p_user AND s.state='banned' AND s.set_by=p_by) THEN RAISE EXCEPTION 'ban_needs_second_person'; END IF;
  INSERT INTO public.ban_reviews(user_id,banned_at,reviewed_by,note) VALUES(p_user,banned,p_by,p_note); RETURN true;
END;$fn$;

-- What the brief asks to be measured. Numbers only, nobody by name.
CREATE OR REPLACE FUNCTION public.safety_review_numbers() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT pg_catalog.jsonb_build_object(
    'matches',(SELECT count(*) FROM public.safety_matches),
    'wrong_matches',(SELECT count(*) FROM public.safety_matches WHERE state='not_them'),
    'matches_overdue',(SELECT count(*) FROM public.safety_matches WHERE state='review' AND look_due_at<=pg_catalog.now()),
    'restrictions',(SELECT count(*) FROM public.safety_restrictions),
    'appeals_reversed',(SELECT count(*) FROM public.safety_reviews WHERE outcome='lifted'),
    'appeals_decided',(SELECT count(*) FROM public.safety_reviews WHERE kind='appeal' AND outcome IS NOT NULL),
    'bans_overdue',(SELECT count(*) FROM public.user_account_states s WHERE s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()) AND s.created_at<=pg_catalog.now()-interval '6 months'
      AND NOT EXISTS (SELECT 1 FROM public.ban_reviews b WHERE b.user_id=s.user_id AND b.banned_at=s.created_at AND b.reviewed_at>pg_catalog.now()-interval '6 months')),
    'reviews_overdue',(SELECT count(*) FROM public.safety_reviews WHERE outcome IS NULL AND (decide_due_at<=pg_catalog.now() OR (first_look_at IS NULL AND look_due_at<=pg_catalog.now()))),
    'ran_out_without_decision',(SELECT count(*) FROM public.safety_restrictions r JOIN public.safety_reviews v ON v.restriction_id=r.id WHERE r.state='expired' AND (v.outcome IS NULL OR v.decided_at>r.ended_at)));
$fn$;

DO $rights$
DECLARE t text; f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['safety_cases','safety_match_signs','safety_matches','safety_match_checks','matching_exclusions','safety_restrictions','safety_reviews','account_ending_notices','ban_reviews'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t); EXECUTE format('GRANT SELECT ON public.%I TO service_role',t);
  END LOOP;
  -- The server writes signs, matches, checks and requests itself. Cases and restrictions change through the functions only.
  GRANT INSERT, UPDATE ON public.safety_match_signs, public.safety_match_checks, public.matching_exclusions TO service_role;
  GRANT INSERT ON public.safety_matches, public.safety_reviews TO service_role;
  GRANT UPDATE (first_look_at, first_look_by) ON public.safety_reviews TO service_role;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY(ARRAY['safety_case_longest','safety_admin','safety_case_propose','safety_case_confirm','safety_case_end','safety_restriction_end','safety_case_ended','safety_case_clock','safety_ban_lifted','safety_case_still_open','safety_case_appealed','safety_match_ask','safety_match_explain','bans_to_review','ban_review_note','account_ending_notice_withdraw',
      'safety_cases_to_sign','safety_accounts_to_check','safety_forget','safety_match_decide','safety_restriction_impose','safety_restriction_extend','safety_review_decide','safety_review_delay','safety_review_numbers','account_ending_notice_give']) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
    IF f::text !~ '(safety_case_ended|safety_case_clock|safety_ban_lifted|safety_case_still_open|safety_case_appealed|safety_admin|safety_restriction_end)\(' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f); END IF;
  END LOOP;
END $rights$;
COMMENT ON TABLE public.safety_cases IS 'Confirmed bans that may be matched, each with a review date and an end. Team only; the matching never reads what a ban was for.';
COMMENT ON TABLE public.safety_match_signs IS 'What the matching reads: a case reference, keyed codes, the end and how urgent. Server only.';
COMMENT ON TABLE public.safety_restrictions IS 'Time-limited restrictions that a person of the team decided, with their reasons. Server only.';
COMMIT;
