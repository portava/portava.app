-- A choice that is stored late no longer undoes a newer one: event Passport shares, the push address of a phone, who may
-- see a profile, the stamp showcase, and answers about a claim that is over. Tested by src/test/db/passportProfileDecisions.db.test.ts. Applied nowhere.
--
-- 1  Event Passport shares. The server ended the old share and stored the new one in two steps. "Stop sharing" in between
--    found nothing to stop, and the share came after it. Two shares made at once: the later one failed.
--      create_event_passport_share   does both at once. The caller names what it saw before it decided: the live share and
--                                    the newest end of an earlier one. It answers created, live (another request made one
--                                    meanwhile: that one is given back) or stopped (nothing was stored).
--      stop_event_passport_share     ends the live share and answers true. When there is none it answers false and still
--                                    leaves a mark, so that a share which is being made is not stored after it: the time
--                                    of the newest ended share moves to now, or an ended row is stored that never was a share.
-- 2  Push addresses. Two accounts that registered one phone at the same time removed each other's row, and the older
--    request could give the phone back to the account that had left it.
--      settle_push_token             the caller has stored its own registration. The newest one keeps the address. claimed:
--                                    it is this one, and nobody else has it. newer: it is not, and this account's copies
--                                    of the address are gone.
-- 3  Who may see a profile. profiles.is_private and user_privacy_settings are copies of profile_privacy_settings. The
--    server wrote them from the request and not from the stored setting, so a late "public" stayed after "private".
--      copy_profile_visibility       writes both copies from the stored setting and answers it. It takes the row of the
--                                    profile first, as the deactivation and the deletion of an account do.
-- 4  The stamp showcase. The server removed the old selection and stored the new one in two steps, and two at once were
--    mixed: more than eight stamps, and two for one place.
--      replace_stamp_showcase        replaces the selection as a whole. It answers saved (also when it is stored already),
--                                    changed (a newer selection is stored: nothing was written), not_yours or revoked.
-- 5  "Is this still true?". The server looked whether the claim is still current and then stored the answer, so an answer
--    could be stored about a claim that was replaced in between.
--      answer_intel_claim            stores the answer while it holds the claim. It answers stored, claim_over, no_claim, or
--                                    answered (this person has answered already: nothing was written).
--
-- Rows: none is changed here. A showcase that is mixed already is put right by the next save. Copies of a profile setting
-- that are wrong already are put right when the person chooses again.
-- The earlier server works on with it, as before; it does not call these functions. Safe to run again.
-- Rollback: db/rollback/2026-12-28-4484-newer-choice-stands-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regclass('public.event_passport_shares') IS NULL OR to_regclass('public.notification_devices') IS NULL
     OR to_regclass('public.profile_privacy_settings') IS NULL OR to_regclass('public.user_privacy_settings') IS NULL
     OR to_regclass('public.user_stamp_showcase') IS NULL OR to_regclass('public.rent_buddy_profiles') IS NULL
     OR to_regclass('public.intel_claims') IS NULL OR to_regclass('public.intel_confirmations') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4484): a table these functions write is not there';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  FOR known IN SELECT * FROM (VALUES
      ('public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz)','3409e1c05b79f054818fb1036e78e47f'),
      ('public.stop_event_passport_share(uuid,uuid)','c0d6f21dabf8b45a104e78fe9db9f32b'),
      ('public.settle_push_token(uuid,text,timestamptz,boolean)','af401d4cafcc0f56217dd6a3ecea1018'),
      ('public.copy_profile_visibility(uuid)','419d95da6094991f490b9e65d381a9b8'),
      ('public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz)','9eb293fdeb05cb80ab5e5481e2f982af'),
      ('public.answer_intel_claim(uuid,uuid,text,text,timestamptz)','916f45e3680188630a98ec475cf5ea69')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NOT NULL AND installed<>known.body THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4484): % is not a text this file knows (found %)',known.name,installed;
    END IF;
  END LOOP;
END
$guard$;

-- ── 1. A share of the Passport at an event ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_event_passport_share(
  p_user_id uuid,p_event_id uuid,p_token text,p_expires_at timestamptz,p_seen_live uuid,p_seen_ended timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE share public.event_passport_shares; ended timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('event_passport_share:'||p_user_id||':'||p_event_id,0));
  SELECT * INTO share FROM public.event_passport_shares WHERE user_id=p_user_id AND event_id=p_event_id AND revoked_at IS NULL FOR UPDATE;
  IF share.id IS NOT NULL AND share.id IS DISTINCT FROM p_seen_live THEN
    RETURN jsonb_build_object('outcome','live','share',to_jsonb(share));
  END IF;
  IF share.id IS NULL THEN
    SELECT max(revoked_at) INTO ended FROM public.event_passport_shares WHERE user_id=p_user_id AND event_id=p_event_id;
    IF p_seen_live IS NOT NULL OR ended IS DISTINCT FROM p_seen_ended THEN RETURN jsonb_build_object('outcome','stopped'); END IF;
  END IF;
  UPDATE public.event_passport_shares SET revoked_at=greatest(clock_timestamp(),created_at) WHERE id=share.id;
  INSERT INTO public.event_passport_shares(user_id,event_id,token,created_at,expires_at)
    VALUES(p_user_id,p_event_id,p_token,clock_timestamp(),p_expires_at) RETURNING * INTO share;
  RETURN jsonb_build_object('outcome','created','share',to_jsonb(share));
END;
$$;
REVOKE ALL ON FUNCTION public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.stop_event_passport_share(p_user_id uuid,p_event_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('event_passport_share:'||p_user_id||':'||p_event_id,0));
  at := clock_timestamp();
  UPDATE public.event_passport_shares SET revoked_at=greatest(at,created_at) WHERE user_id=p_user_id AND event_id=p_event_id AND revoked_at IS NULL;
  IF FOUND THEN RETURN true; END IF;
  UPDATE public.event_passport_shares SET revoked_at=greatest(at,revoked_at+interval '1 microsecond') WHERE id=(
    SELECT id FROM public.event_passport_shares WHERE user_id=p_user_id AND event_id=p_event_id ORDER BY revoked_at DESC,id LIMIT 1);
  IF NOT FOUND THEN
    INSERT INTO public.event_passport_shares(user_id,event_id,token,created_at,expires_at,revoked_at)
      SELECT p.id,e.id,replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),at,at+interval '1 minute',at
        FROM public.profiles p CROSS JOIN public.events e WHERE p.id=p_user_id AND e.id=p_event_id;
  END IF;
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.stop_event_passport_share(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.stop_event_passport_share(uuid,uuid) TO service_role;

-- ── 2. A phone belongs to the account that registered it last ────────────────
-- p_registered_at is last_used_at of the caller's own row. p_profile: the address is also kept on the profile (Expo).
CREATE OR REPLACE FUNCTION public.settle_push_token(p_user_id uuid,p_push_token text,p_registered_at timestamptz,p_profile boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('push_token:'||p_push_token,0));
  -- Two phones may change hands between two accounts at once: every profile concerned is taken first, in the order of its id.
  IF p_profile THEN
    PERFORM 1 FROM public.profiles WHERE id=p_user_id OR expo_push_token=p_push_token
      OR id IN (SELECT user_id FROM public.rent_buddy_profiles WHERE expo_push_token=p_push_token) ORDER BY id FOR NO KEY UPDATE;
  END IF;
  -- Without the own row a later registration has already taken the address, or the phone was signed out since.
  IF NOT EXISTS (SELECT FROM public.notification_devices WHERE push_token=p_push_token AND user_id=p_user_id)
     OR EXISTS (SELECT FROM public.notification_devices WHERE push_token=p_push_token AND user_id<>p_user_id AND last_used_at>p_registered_at) THEN
    DELETE FROM public.notification_devices WHERE push_token=p_push_token AND user_id=p_user_id AND last_used_at<=p_registered_at;
    UPDATE public.profiles SET expo_push_token=NULL WHERE id=p_user_id AND expo_push_token=p_push_token;
    UPDATE public.rent_buddy_profiles SET expo_push_token=NULL WHERE user_id=p_user_id AND expo_push_token=p_push_token;
    RETURN 'newer';
  END IF;
  -- A later registration may be stored at any moment, and only its function waits here: its row stays.
  DELETE FROM public.notification_devices WHERE push_token=p_push_token AND user_id<>p_user_id AND last_used_at<=p_registered_at;
  IF p_profile THEN
    UPDATE public.profiles SET expo_push_token=NULL WHERE expo_push_token=p_push_token AND id<>p_user_id;
    UPDATE public.rent_buddy_profiles SET expo_push_token=NULL WHERE expo_push_token=p_push_token AND user_id<>p_user_id;
    UPDATE public.profiles SET expo_push_token=p_push_token WHERE id=p_user_id;
    UPDATE public.rent_buddy_profiles SET expo_push_token=p_push_token WHERE user_id=p_user_id;
  END IF;
  RETURN 'claimed';
END;
$$;
REVOKE ALL ON FUNCTION public.settle_push_token(uuid,text,timestamptz,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.settle_push_token(uuid,text,timestamptz,boolean) TO service_role;

-- ── 3. The copies of "who can see my profile" follow the setting ─────────────
CREATE OR REPLACE FUNCTION public.copy_profile_visibility(p_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE chosen text;
BEGIN
  -- One after the other, and the setting is read after that: whoever stores a newer one copies it afterwards, behind this one.
  -- NO KEY: a new row that names the profile, such as the first one of the older table, does not wait for this one.
  PERFORM 1 FROM public.profiles WHERE id=p_user_id FOR NO KEY UPDATE;
  SELECT profile_visibility INTO chosen FROM public.profile_privacy_settings WHERE user_id=p_user_id;
  IF chosen IS NULL THEN RETURN NULL; END IF;
  UPDATE public.profiles SET is_private=(chosen='private'),updated_at=clock_timestamp() WHERE id=p_user_id;
  -- "followers_only" is no word of the older table: it stands there as nothing chosen.
  INSERT INTO public.user_privacy_settings(user_id,profile_visibility,updated_at) VALUES(p_user_id,nullif(chosen,'followers_only'),clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE SET profile_visibility=EXCLUDED.profile_visibility,updated_at=EXCLUDED.updated_at;
  RETURN chosen;
END;
$$;
REVOKE ALL ON FUNCTION public.copy_profile_visibility(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.copy_profile_visibility(uuid) TO service_role;

-- ── 4. The stamp showcase is replaced as a whole ─────────────────────────────
-- p_asked_at is when the person saved; it is stored as created_at. p_seen is the newest created_at when the request began,
-- NULL when nothing was shown. What was there then may be replaced; of what came since, only an older save.
CREATE OR REPLACE FUNCTION public.replace_stamp_showcase(p_user_id uuid,p_stamp_ids uuid[],p_asked_at timestamptz,p_seen timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE stored uuid[]; newest timestamptz; mine integer; ended integer;
BEGIN
  IF cardinality(p_stamp_ids)>8 THEN RAISE EXCEPTION 'a showcase has at most eight stamps' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('stamp_showcase:'||p_user_id,0));
  SELECT coalesce(array_agg(user_stamp_id ORDER BY rank,id),'{}'),max(created_at) INTO stored,newest FROM public.user_stamp_showcase WHERE user_id=p_user_id;
  IF stored=p_stamp_ids THEN RETURN 'saved'; END IF;
  IF newest IS DISTINCT FROM p_seen AND (newest IS NULL OR newest>p_asked_at) THEN RETURN 'changed'; END IF;
  SELECT count(*),count(*) FILTER (WHERE is_revoked) INTO mine,ended FROM (
    SELECT is_revoked FROM public.user_stamps WHERE id=ANY(p_stamp_ids) AND user_id=p_user_id FOR SHARE) s;
  IF mine<>cardinality(p_stamp_ids) THEN RETURN 'not_yours'; END IF;
  IF ended>0 THEN RETURN 'revoked'; END IF;
  DELETE FROM public.user_stamp_showcase WHERE user_id=p_user_id;
  INSERT INTO public.user_stamp_showcase(user_id,user_stamp_id,rank,created_at)
    SELECT p_user_id,s.id,s.place-1,p_asked_at FROM unnest(p_stamp_ids) WITH ORDINALITY s(id,place);
  RETURN 'saved';
END;
$$;
REVOKE ALL ON FUNCTION public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz) TO service_role;

-- ── 5. An answer about a claim that is still current ─────────────────────────
CREATE OR REPLACE FUNCTION public.answer_intel_claim(p_claim_id uuid,p_actor_id uuid,p_stance text,p_presence_level text,p_observed_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE claim record;
BEGIN
  SELECT status,expires_at INTO claim FROM public.intel_claims WHERE id=p_claim_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'no_claim'; END IF;
  IF claim.status NOT IN ('active','conflicting') OR claim.expires_at<=clock_timestamp() THEN RETURN 'claim_over'; END IF;
  INSERT INTO public.intel_confirmations(claim_id,actor_id,stance,presence_level,observed_at)
    VALUES(p_claim_id,p_actor_id,p_stance,p_presence_level,p_observed_at) ON CONFLICT (claim_id,actor_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'answered'; END IF;
  RETURN 'stored';
END;
$$;
REVOKE ALL ON FUNCTION public.answer_intel_claim(uuid,uuid,text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.answer_intel_claim(uuid,uuid,text,text,timestamptz) TO service_role;

DO $post$
DECLARE known record;
BEGIN
  FOR known IN SELECT * FROM (VALUES
      ('public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz)','3409e1c05b79f054818fb1036e78e47f'),
      ('public.stop_event_passport_share(uuid,uuid)','c0d6f21dabf8b45a104e78fe9db9f32b'),
      ('public.settle_push_token(uuid,text,timestamptz,boolean)','af401d4cafcc0f56217dd6a3ecea1018'),
      ('public.copy_profile_visibility(uuid)','419d95da6094991f490b9e65d381a9b8'),
      ('public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz)','9eb293fdeb05cb80ab5e5481e2f982af'),
      ('public.answer_intel_claim(uuid,uuid,text,text,timestamptz)','916f45e3680188630a98ec475cf5ea69')) v(name,body) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure(known.name)) IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4484): % was not written as expected',known.name;
    END IF;
    IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
         WHERE f.oid=to_regprocedure(known.name) AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4484): only the server may run %',known.name;
    END IF;
  END LOOP;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
