-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns the number. Only locationPreferencesRow.db.test.ts
-- applies this file, in a throwaway copy.
--
-- The settings page "Location & Availability" offers five ways to be shown in Pulse and in Discovery. The table takes only
-- the four words it was made with (everyone, circle, trip_members, nobody), so three of the five and "City only" can never
-- be saved: the server answers "This choice can't be saved yet". This adds the words of the page beside the old ones, as
-- 0131 did for location_mode.
--
-- It also sets the column defaults to what a person without a row is shown. The server no longer leaves a row to them
-- (lib/locationPreferenceWords.ts), but an older server that still runs does: with the present defaults it shares the
-- approximate place of a new person with their trusted circle, without having asked.
--
-- It changes no row. Who has trusted_circle_share = true today either chose it or got it from the default; the table does
-- not say which. That is a decision of the owner.
--
-- Older servers and apps: a server without lib/locationPreferenceWords.ts already reads the new words, but it answers
-- 'city' and 'everyone' for rows made earlier. Nothing gets worse for it.
--
-- Rollback: location_preference_words.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.location_preferences
  DROP CONSTRAINT location_preferences_pulse_visibility_check,
  DROP CONSTRAINT location_preferences_discovery_visibility_check,
  ADD CONSTRAINT location_preferences_pulse_visibility_check CHECK (pulse_visibility IN (
    'everyone', 'circle', 'trip_members', 'nobody', 'city_only', 'neighborhood', 'venue_tagged', 'exact_hidden', 'no_location')),
  ADD CONSTRAINT location_preferences_discovery_visibility_check CHECK (discovery_visibility IN (
    'everyone', 'circle', 'trip_members', 'nobody', 'city_only', 'neighborhood', 'venue_tagged', 'exact_hidden', 'no_location')),
  ALTER COLUMN location_mode SET DEFAULT 'city_only',
  ALTER COLUMN safe_return_enabled SET DEFAULT true,
  ALTER COLUMN trusted_circle_share SET DEFAULT false;

NOTIFY pgrst, 'reload schema';
COMMIT;
