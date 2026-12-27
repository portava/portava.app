-- A chat suggestion becomes a poll only while its owner may still use it.
--
-- Owner decision, 22 December 2026 (final on 27 December), the same rule as 4453 for the other thing a card can become.
-- routes/telegraphChat.ts reads the card, the setting and the membership, and then posts the poll as a message. On
-- another phone the traveler can switch the suggestions off, dismiss the card or leave the chat in between. This check
-- looks at them again in the insert itself and keeps them locked until it is committed.
--
-- One card is one poll already: the message id is made from the card's id (pollMessageId), as a version 8 UUID. Only
-- such a message with a poll in it is checked, and a poll whose id fits no card of its sender is refused. Every other
-- message passes without a look, also one in which somebody typed the text of a poll.
-- Server and database can go in either order. The server that comes with it answers a refusal here with 'no longer
-- available', or with the poll the card already became; an older one answers that the poll could not be created.
-- It changes no stored message and needs neither 4453 nor anything after it.
-- Rollback: db/rollback/2026-12-27-4454-telegraph-card-once-in-a-poll-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regclass('public.telegraph_chat_suggestions') IS NULL OR to_regclass('public.messages') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4454): the chat suggestions or the messages are missing';
  END IF;
  IF to_regprocedure('public.check_telegraph_poll_suggestion()') IS NOT NULL THEN
    RAISE EXCEPTION 'check_telegraph_poll_suggestion is already installed';
  END IF;
END $pre$;
CREATE FUNCTION public.check_telegraph_poll_suggestion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE
  card public.telegraph_chat_suggestions;
  chat public.message_threads;
  allowed boolean;
BEGIN
  -- The card whose poll this is. The digest is the one of pollMessageId; the version and variant bits are set in it.
  SELECT c.* INTO card FROM public.telegraph_chat_suggestions c
    CROSS JOIN LATERAL (SELECT encode(sha256(convert_to('telegraph-suggestion-poll:'||c.id::text,'UTF8')),'hex') h) d
    WHERE c.thread_id=NEW.thread_id AND c.user_id=NEW.sender_id AND c.status='shown'
      AND replace(NEW.id::text,'-','')=left(d.h,12)||'8'||substr(d.h,14,3)
        ||substr('89ab',(('x'||substr(d.h,17,1))::bit(4)::int & 3)+1,1)||substr(d.h,18,15)
    FOR SHARE OF c;
  -- The number of the message (2810) is written to this same row next. Two polls that shared it would wait for each other.
  SELECT * INTO chat FROM public.message_threads
    WHERE id=card.thread_id AND is_e2ee IS FALSE FOR NO KEY UPDATE;
  SELECT CASE chat.thread_type WHEN 'trip' THEN show_telegraph_trip
      WHEN 'circle' THEN show_telegraph_circle ELSE show_telegraph_dm END
    INTO allowed FROM public.profiles WHERE id=NEW.sender_id FOR SHARE;
  -- The place on the trip comes before the seat in its chat, the order in which a removal from the trip writes them.
  IF NOT FOUND OR allowed IS FALSE OR chat.id IS NULL
     OR (chat.thread_type='trip' AND NOT EXISTS (SELECT FROM public.trip_members WHERE trip_id=chat.trip_id
       AND user_id=NEW.sender_id AND status='accepted' AND role IN ('owner','co_host','member') FOR SHARE))
     OR NOT EXISTS (SELECT FROM public.message_thread_members
       WHERE thread_id=chat.id AND user_id=NEW.sender_id AND left_at IS NULL FOR SHARE)
  THEN RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501'; END IF;

  IF chat.thread_type='circle' AND chat.circle_owner_id IS DISTINCT FROM NEW.sender_id THEN
    -- Match the pair lock taken when 4355 records an exclusion.
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(least(chat.circle_owner_id,NEW.sender_id)::text ||
      greatest(chat.circle_owner_id,NEW.sender_id)::text,4355));
    IF NOT EXISTS (SELECT FROM public.circle_memberships
         WHERE user_id=chat.circle_owner_id AND other_id=NEW.sender_id FOR SHARE)
       OR EXISTS (SELECT FROM public.blocks WHERE
         (blocker_id=NEW.sender_id AND blocked_id=chat.circle_owner_id)
         OR (blocker_id=chat.circle_owner_id AND blocked_id=NEW.sender_id))
    THEN RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501'; END IF;
  END IF;
  -- A wait on a profile, membership or block may itself outlast the suggestion.
  IF card.expires_at IS NULL OR card.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.check_telegraph_poll_suggestion() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER check_telegraph_poll_suggestion BEFORE INSERT ON public.messages
  FOR EACH ROW WHEN (substr(NEW.id::text,15,1)='8' AND starts_with(NEW.body,'{"type":"time_poll"'))
  EXECUTE FUNCTION public.check_telegraph_poll_suggestion();
DO $post$
BEGIN
  IF has_function_privilege('anon','public.check_telegraph_poll_suggestion()','EXECUTE')
     OR has_function_privilege('authenticated','public.check_telegraph_poll_suggestion()','EXECUTE')
     OR has_function_privilege('service_role','public.check_telegraph_poll_suggestion()','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4454): the check of a suggestion can be called from outside';
  END IF;
END $post$;
COMMIT;
