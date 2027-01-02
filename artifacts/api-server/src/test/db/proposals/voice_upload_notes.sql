-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns the number. Only voiceUploadNotes.db.test.ts
-- applies this file, in a throwaway copy.
--
-- The app uploads a recording first and then sends the voice message. When the second step fails, the file stays in
-- storage and nothing names it. This adds a note for every upload, written before the file, and a function that says
-- whether a recording was never sent. Once an hour the server removes the files of those
-- (services/telegraph/voiceUploadNotes.ts), but only after voice_upload_cleanup_enabled is switched on. It starts OFF.
-- Switch it on only when every server that runs has that code: an older one would still send a recording of any age.
--
-- While the row of that switch exists, on or off, the server takes a recording for one day after its upload. So do not
-- delete the row, switch it off: a file that was removed could otherwise still be sent, as a message without sound.
--
-- That day begins with this file, not with the switch. So apply it only when the app that knows the answer is out and
-- older ones are rare. The new app uploads an older recording again by itself. An older app does so at the second press
-- of Send at the latest, but not with a recording that it kept: after a try whose answer was lost, or one that was
-- refused while the voice window was closed. The person has to discard that one and record it again, and after a lost
-- answer the app only says that the message may have arrived. No app keeps a recording after it was closed.
--
-- Apply it after 4210 and 4211. Their tables are asked as well, and without them this file stops and installs nothing.
-- Whoever takes away a table that is asked has to change voice_upload_unsent too. Until then no file is removed, and
-- GET /healthz/schedulers shows the pass as failing.
--
-- A note holds the id of a person, and no foreign key, on purpose. The deletion of an account does not find a recording
-- that was never sent. If the note went with the sign-in, nothing would know of the file any more. So it stays, the
-- file is removed like any other, and then the note goes.
--
-- What has to be registered when this gets its number:
--   * lib/deletion/leftoverIds.ts: a ruling for voice_upload_notes.owner_id, like the one for story_purge_queue (the
--     row may only go after the file);
--   * scripts/checkProductionDrift.ts, KNOWN_PRODUCTION_GAPS: the table, until production has it;
--   * scripts/check-flag-polarity.mjs: the entry in UNSEEDED_READS goes;
--   * src/scripts/lib/proposedTables.ts: the entry goes. check:write-path-columns reads a hosted database, and then names
--     the table until this is applied there;
--   * src/scripts/generateTelegraphInventory.ts: run it again, the file counts as a migration of the messages;
--   * docs/BUILD-BACKLOG.md and docs/ops/retention-policy.md name the path of this file;
--   * pnpm -C scripts beta:flag-policy-sync --write;
--   * the rollback goes to db/rollback, and the block for this file in test/helpers/schemaColumnScan.ts goes.
--
-- Rollback: voice_upload_notes.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE public.voice_upload_notes (
  path          text PRIMARY KEY,
  owner_id      uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Set again whenever the server looks at the file, so that one which cannot be removed does not stand before the others.
  waiting_since timestamptz NOT NULL DEFAULT now(),
  -- What can be removed is this person's own recording and nothing else.
  CONSTRAINT voice_upload_notes_path_check CHECK (path ~ ('^' || owner_id::text || '/voice/[0-9]{13}\.[a-z0-9]{1,8}$'))
);
COMMENT ON TABLE public.voice_upload_notes IS
  'Recordings of voice messages that were uploaded and not sent yet: path, owner, time. The note goes when the message is stored, or when the file is removed. Service role only.';

ALTER TABLE public.voice_upload_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voice_upload_notes FROM PUBLIC, anon, authenticated, service_role;
-- The server cannot choose created_at: the age of a note is by the clock of the database.
GRANT SELECT, INSERT (path, owner_id), UPDATE (waiting_since), DELETE ON public.voice_upload_notes TO service_role;

-- Whether the server may remove the file of this note now: the switch is on, the note is two days old, and nothing names
-- the recording. If something names it, the note is dropped here and the file stays.
--
-- The server asks for one recording at a time, right before it removes the file. So a report that has just come in counts,
-- the switch stops a pass that is running, and a search that takes too long holds up only its own recording.
--
-- Asked are the messages, also deleted ones, their earlier texts, all tables of reports, appeals and moderation, and
-- every table where the app saves a file of a person, also the draft of an event. No app saves a recording there or
-- writes its address into a report; a request made by hand can. A recording is known by the millisecond in its name,
-- wherever that stands in the row, with each digit as it is, percent-encoded, or escaped as in JSON.
-- Not asked are words in other places, such as a comment or a note of a trip: nothing opens a file from there. Nor can
-- intel_evidence be asked, because it keeps the address encrypted. Its door refuses every file today
-- (PHOTO_EVIDENCE_CONSENT_VERSIONS is empty). Before it opens, it has to refuse a recording.
-- With row_security off a rule that would hide a row makes this fail; it never finds nothing because of one.
CREATE FUNCTION public.voice_upload_unsent(note text) RETURNS boolean
LANGUAGE plpgsql SET search_path = '' SET row_security = off AS $unsent$
DECLARE
  sender uuid := (SELECT n.owner_id FROM public.voice_upload_notes n WHERE n.path = note);
  moment text := regexp_replace(left(split_part(note, '/', 3), 13), '([0-9])', '(?:%3|\\\\+u003)?\1', 'g');
  place text;
  named boolean;
BEGIN
  -- In a message of somebody else only a copy can name it, and a copy has the address as it is.
  named := EXISTS (SELECT FROM public.messages m WHERE m.media_url = 'post-media/' || note)
    OR EXISTS (SELECT FROM public.messages m WHERE m.sender_id = sender AND m::text ~ moment)
    OR EXISTS (SELECT FROM public.message_edits e JOIN public.messages m ON m.id = e.message_id WHERE m.sender_id = sender AND e::text ~ moment);
  FOREACH place IN ARRAY ARRAY[
    'appeals', 'call_moderation_actions', 'discovery_place_reports', 'event_reports', 'hashtag_reports', 'hidden_gem_reports',
    'highlight_reports', 'message_reports', 'moderation_actions', 'moderation_report_captures', 'moderation_reports',
    'place_image_reports', 'place_mismatch_reports', 'post_media_moderation_ledger', 'rab_cash_reports', 'rab_review_appeals',
    'rent_buddy_disputes', 'rent_buddy_policy_flags', 'rent_buddy_safety_events', 'rent_buddy_support_reports', 'report_evidence',
    'reports', 'telegraph_report_evidence', 'thread_reports', 'trail_reports',
    'circles', 'collections', 'event_drafts', 'event_media', 'event_posts', 'events', 'hidden_gems', 'highlights', 'media_assets',
    'memory_items', 'passport_memories', 'passport_postcards', 'post_media', 'posts', 'profiles', 'rent_buddy_profiles',
    'rent_buddy_reviews', 'reviews', 'stories', 'trips'] LOOP
    EXIT WHEN named;
    EXECUTE format('SELECT EXISTS (SELECT FROM public.%I r WHERE r::text ~ $1)', place) INTO named USING moment;
  END LOOP;
  IF named THEN
    DELETE FROM public.voice_upload_notes n WHERE n.path = note;
    RETURN false;
  END IF;
  -- Read last, after a search that may have taken a while.
  RETURN EXISTS (SELECT FROM public.voice_upload_notes n WHERE n.path = note AND n.created_at < now() - interval '48 hours')
    AND EXISTS (SELECT FROM public.feature_flags f WHERE f.flag = 'voice_upload_cleanup_enabled' AND f.enabled);
END $unsent$;
REVOKE ALL ON FUNCTION public.voice_upload_unsent(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_upload_unsent(text) TO service_role;

INSERT INTO public.feature_flags (flag, enabled, description) VALUES ('voice_upload_cleanup_enabled', false,
  'ON: once an hour the recordings of voice messages that were never sent are removed, two days after their upload at the earliest. OFF (the seed): none is removed. Do not delete this row: while it exists, a recording can be sent for one day after its upload, also when this is OFF.')
ON CONFLICT (flag) DO NOTHING;
DO $off$
BEGIN
  IF (SELECT enabled FROM public.feature_flags WHERE flag = 'voice_upload_cleanup_enabled') THEN
    RAISE EXCEPTION 'voice_upload_cleanup_enabled is already ON: turning it on is a decision of its own, after this file'; END IF;
END $off$;

-- Once as the server, for a name that is nowhere: whatever it may not read stops this file, not the first pass.
SET LOCAL ROLE service_role;
SELECT public.voice_upload_unsent('nobody/voice/' || gen_random_uuid());
RESET ROLE;
NOTIFY pgrst, 'reload schema';
COMMIT;
