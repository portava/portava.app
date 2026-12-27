-- PROPOSAL, not a migration. Takes back the words of location_preference_words.sql.
--
-- It refuses while somebody has chosen one of them: the old table has no word for that choice, and any other word would
-- show the person differently from what they chose. The three column defaults stay as they are: the earlier ones shared
-- the place of a new person without having asked, and no server depends on them.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.location_preferences IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.location_preferences
              WHERE pulse_visibility NOT IN ('everyone', 'circle', 'trip_members', 'nobody')
                 OR discovery_visibility NOT IN ('everyone', 'circle', 'trip_members', 'nobody')) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (location_preference_words): somebody has chosen a word that the old table cannot hold'; END IF;
END $guard$;
ALTER TABLE public.location_preferences
  DROP CONSTRAINT location_preferences_pulse_visibility_check,
  DROP CONSTRAINT location_preferences_discovery_visibility_check,
  ADD CONSTRAINT location_preferences_pulse_visibility_check CHECK (pulse_visibility IN ('everyone', 'circle', 'trip_members', 'nobody')),
  ADD CONSTRAINT location_preferences_discovery_visibility_check CHECK (discovery_visibility IN ('everyone', 'circle', 'trip_members', 'nobody'));
NOTIFY pgrst, 'reload schema';
COMMIT;
