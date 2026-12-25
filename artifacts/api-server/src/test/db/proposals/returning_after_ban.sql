-- PROPOSAL, not a migration. Unnumbered: whoever joins this gives it a number after 4421. Nothing applies this file
-- except returningAfterBan.db.test.ts.
--
-- The owner decided on 25 December 2026: somebody who was banned and signs up again begins with a lower trust score,
-- depending on what the ban was for. The app could not do that, because nothing about a banned person outlives the
-- account. This makes three tables for the server alone. Of the others only trust_events gets an index.
--
--   ban_return_signs    how a banned person is recognised: a keyed code of the email address and one of the confirmed
--                       phone number, with the kind of offence. No name, no address, no number. The key is not in the
--                       database (BAN_RETURN_KEY), so nobody can read or work out an address from this table alone.
--                       It leads to the account while that exists. Once the account is deleted it leads to nobody, and it
--                       goes two years later. It goes at once when the ban is lifted.
--   ban_return_matches  new accounts that were recognised, what was done, and what the team decided. Goes with the account.
--   ban_return_checks   which accounts were looked at already. Goes with the account.
--
-- This is an exception to the rule that a deletion leaves no code behind that leads back to a person (2140). The owner made
-- it for banned people only. A lawyer has to agree before the switch `ban_return_enabled` is turned on. It is off here, and
-- while it is off the server neither writes nor reads any of this.
-- Rollback: returning_after_ban.rollback.sql takes everything out again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.user_account_states') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='profiles' AND column_name='phone_verified_at') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (returning_after_ban): account states or confirmed phone numbers (2142) are missing'; END IF;
END $guard$;

CREATE TABLE IF NOT EXISTS public.ban_return_signs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('email','phone')),
  code text NOT NULL CHECK (code ~ '^[0-9a-f]{64}$'),
  offence text NOT NULL CHECK (offence IN ('spam','fake_information','harassment','scam','violence','sexual','child_safety','other')),
  banned_at timestamptz NOT NULL,
  -- Empty while the account exists. Two years after it is gone.
  keep_until timestamptz,
  CONSTRAINT ban_return_signs_end CHECK (user_id IS NOT NULL OR keep_until IS NOT NULL),
  CONSTRAINT ban_return_signs_once UNIQUE (user_id, kind)
);
CREATE INDEX IF NOT EXISTS ban_return_signs_code ON public.ban_return_signs (code);
CREATE INDEX IF NOT EXISTS ban_return_signs_keep_until ON public.ban_return_signs (keep_until) WHERE keep_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ban_return_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  offence text NOT NULL CHECK (offence IN ('spam','fake_information','harassment','scam','violence','sexual','child_safety','other')),
  matched_on text NOT NULL CHECK (matched_on IN ('email','phone')),
  -- new: found, nothing done yet. started: begins with the low score. open: waits for the team. The rest is what the team said.
  state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','started','open','let_in','not_them','kept_out')),
  hold text NOT NULL DEFAULT 'none' CHECK (hold IN ('none','limited','account')),
  start_score integer CHECK (start_score BETWEEN 0 AND 50),
  trust_event_id uuid,
  -- With `open`: somebody is deciding right now.
  decided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ban_return_matches_state ON public.ban_return_matches (state, created_at);

CREATE TABLE IF NOT EXISTS public.ban_return_checks (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- Two servers can look at the same moment. One account gets one low start.
CREATE UNIQUE INDEX IF NOT EXISTS trust_events_returning_once ON public.trust_events (user_id, source_id)
  WHERE event_type='returning_after_ban' AND status<>'dismissed';

ALTER TABLE public.ban_return_signs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ban_return_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ban_return_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ban_return_signs, public.ban_return_matches, public.ban_return_checks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ban_return_signs, public.ban_return_matches, public.ban_return_checks TO service_role;

-- The two years begin when the account goes.
CREATE OR REPLACE FUNCTION public.ban_return_sign_lost_account() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  NEW.keep_until := pg_catalog.now() + interval '2 years';
  RETURN NEW;
END;$fn$;
CREATE OR REPLACE TRIGGER ban_return_sign_lost_account BEFORE UPDATE OF user_id ON public.ban_return_signs
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL) EXECUTE FUNCTION public.ban_return_sign_lost_account();

-- Bans in force that have no sign yet, or whose offence was named later. The offence is the one the team picked with the
-- ban. A ban from before that, or without one, is `other`. Somebody whose deletion was asked for counts too, as long as the
-- sign-in user is there.
CREATE OR REPLACE FUNCTION public.ban_return_bans_to_sign(p_limit integer)
RETURNS TABLE(user_id uuid, email text, phone text, offence text, banned_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT s.user_id, u.email::text, CASE WHEN p.phone_verified_at IS NOT NULL THEN p.phone_e164 END, coalesce(said.offence,'other'), s.created_at
  FROM public.user_account_states s
  JOIN auth.users u ON u.id=s.user_id
  JOIN public.profiles p ON p.id=s.user_id
  LEFT JOIN LATERAL (SELECT m.metadata->>'offence' AS offence FROM public.moderation_actions m
    WHERE m.target_user_id=s.user_id AND m.action_type='permanent_ban'
      AND m.metadata->>'offence' IN ('spam','fake_information','harassment','scam','violence','sexual','child_safety','other')
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1) said ON true
  WHERE s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now())
    AND ((u.email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ban_return_signs g WHERE g.user_id=s.user_id AND g.kind='email'))
      OR (p.phone_verified_at IS NOT NULL AND p.phone_e164 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ban_return_signs g WHERE g.user_id=s.user_id AND g.kind='phone'))
      OR EXISTS (SELECT 1 FROM public.ban_return_signs g WHERE g.user_id=s.user_id AND said.offence IS NOT NULL AND g.offence<>said.offence))
  ORDER BY s.created_at, s.user_id LIMIT least(greatest(p_limit,1),500);
$fn$;

-- Accounts with a confirmed address that nobody has looked at yet, or not since they confirmed a phone number.
CREATE OR REPLACE FUNCTION public.ban_return_accounts_to_check(p_limit integer)
RETURNS TABLE(user_id uuid, email text, phone text, signed_up_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT u.id, u.email::text, CASE WHEN p.phone_verified_at IS NOT NULL THEN p.phone_e164 END, u.created_at
  FROM auth.users u
  JOIN public.profiles p ON p.id=u.id
  LEFT JOIN public.ban_return_checks c ON c.user_id=u.id
  WHERE u.email_confirmed_at IS NOT NULL AND p.account_status NOT IN ('pending_deletion','deleted')
    AND (c.user_id IS NULL OR p.phone_verified_at>c.checked_at)
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=u.id AND s.state='banned' AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now()))
  ORDER BY u.created_at, u.id LIMIT least(greatest(p_limit,1),500);
$fn$;

-- What must not be kept any more: a ban that was lifted, and a sign whose two years are over. A lifted ban keeps its row
-- with an end. If the row itself is gone the account is being deleted, and then the sign stays.
CREATE OR REPLACE FUNCTION public.ban_return_forget() RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
  WITH gone AS (DELETE FROM public.ban_return_signs g WHERE g.keep_until<=pg_catalog.now()
    OR (g.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=g.user_id AND s.state='banned' AND s.expires_at<=pg_catalog.now()))
    RETURNING 1) SELECT count(*)::integer FROM gone;
$fn$;

REVOKE ALL ON FUNCTION public.ban_return_sign_lost_account(), public.ban_return_bans_to_sign(integer), public.ban_return_accounts_to_check(integer), public.ban_return_forget() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ban_return_bans_to_sign(integer), public.ban_return_accounts_to_check(integer), public.ban_return_forget() TO service_role;

COMMENT ON TABLE public.ban_return_signs IS 'Keyed codes that recognise a banned person who signs up again. Outlives the account for two years, by the owner''s decision of 2026-12-25. Server only.';
COMMENT ON TABLE public.ban_return_matches IS 'New accounts recognised by ban_return_signs, what was done, and what the team decided. Server only.';
COMMENT ON TABLE public.ban_return_checks IS 'Which accounts were compared with ban_return_signs already. Server only.';

INSERT INTO public.feature_flags(flag, enabled, description) VALUES ('ban_return_enabled', false,
  'Recognise a banned person who signs up again, and begin with a lower trust score. Off until a lawyer has agreed. Also needs BAN_RETURN_KEY on the server.')
ON CONFLICT (flag) DO NOTHING;

DO $check$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ban_return_signs','ban_return_matches','ban_return_checks'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||t)::regclass) THEN RAISE EXCEPTION 'POSTCONDITION FAILED (returning_after_ban): % has no row security',t; END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_table_privilege(r,'public.'||t,'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'POSTCONDITION FAILED (returning_after_ban): % can reach %',r,t; END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('authenticated','public.ban_return_accounts_to_check(integer)','EXECUTE') OR has_function_privilege('anon','public.ban_return_bans_to_sign(integer)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (returning_after_ban): a client can read addresses'; END IF;
END $check$;
COMMIT;
