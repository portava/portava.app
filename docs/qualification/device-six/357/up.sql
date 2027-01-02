-- Local proposal after 4352. No changes to existing requests or historical memberships on install.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- Date status-only cancellations from all writers on the database clock.
CREATE FUNCTION public.telegraph_stamp_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $stamp$
BEGIN
  NEW.responded_at := clock_timestamp();
  RETURN NEW;
END $stamp$;
REVOKE ALL ON FUNCTION public.telegraph_stamp_cancellation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER telegraph_stamp_cancellation BEFORE UPDATE OF status ON public.message_requests
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='cancelled')
  EXECUTE FUNCTION public.telegraph_stamp_cancellation();

-- A first insert uses 4352's pair lock but does not renew the request lease.
-- If the insert won, suppress a stale decline before it can publish a second outcome.
-- If the decline wins, 4352 observes the refusal after acquiring this same lock.
CREATE FUNCTION public.telegraph_guard_unfinished_decline() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR OLD.responded_at IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    least(OLD.sender_id,OLD.recipient_id)::text||greatest(OLD.sender_id,OLD.recipient_id)::text,4047));
  IF EXISTS (
      SELECT FROM public.message_threads t
      JOIN public.message_thread_members a ON a.thread_id=t.id AND a.user_id=OLD.sender_id
      JOIN public.message_thread_members b ON b.thread_id=t.id AND b.user_id=OLD.recipient_id
      WHERE t.status='active' AND (t.thread_type='direct' OR t.thread_type IS NULL)
        AND ((a.left_at IS NULL AND b.left_at IS NULL)
             OR a.left_at>=OLD.responded_at OR b.left_at>=OLD.responded_at)
        AND NOT EXISTS (SELECT FROM public.events WHERE chat_thread_id=t.id)
        AND NOT EXISTS (SELECT FROM public.message_thread_members m
                        WHERE m.thread_id=t.id AND m.user_id NOT IN (OLD.sender_id,OLD.recipient_id))
  ) THEN RETURN NULL; END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION public.telegraph_guard_unfinished_decline() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER telegraph_guard_unfinished_decline BEFORE UPDATE OF status ON public.message_requests
  FOR EACH ROW WHEN (OLD.status='accepted' AND NEW.status='declined')
  EXECUTE FUNCTION public.telegraph_guard_unfinished_decline();

-- SQL-standard body binds these regprocedure constants at creation time.
-- The dependencies reject a premature 4352 DROP FUNCTION in its transaction.
CREATE FUNCTION public.telegraph_rejoin_guards_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
RETURN (SELECT count(*)=6 FROM pg_trigger WHERE tgenabled='O' AND
  (tgrelid,tgname,tgfoid) IN (
   ('public.message_requests'::regclass,'telegraph_request_decision','public.telegraph_pair_decision()'::regprocedure),
   ('public.message_thread_members'::regclass,'telegraph_member_departure','public.telegraph_pair_decision()'::regprocedure),
   ('public.blocks'::regclass,'telegraph_block_decision','public.telegraph_pair_decision()'::regprocedure),
   ('public.message_thread_members'::regclass,'guard_direct_conversation_pair','public.guard_direct_conversation_pair()'::regprocedure),
   ('public.message_requests'::regclass,'telegraph_guard_unfinished_decline','public.telegraph_guard_unfinished_decline()'::regprocedure),
   ('public.message_requests'::regclass,'telegraph_stamp_cancellation','public.telegraph_stamp_cancellation()'::regprocedure)));
REVOKE ALL ON FUNCTION public.telegraph_rejoin_guards_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_rejoin_guards_ready() TO service_role;
DO $check$
BEGIN
  IF NOT public.telegraph_rejoin_guards_ready() THEN
    RAISE EXCEPTION 'The 4352 decision and membership guards must be enabled';
  END IF;
END $check$;

-- Rejoin only on behalf of this accepted request. Ordinary explicit opens have a separate contract.
CREATE FUNCTION public.telegraph_rejoin_accepted_pair(
  p_request uuid, p_thread uuid, p_sender uuid, p_recipient uuid,
  p_decided timestamptz, p_lease timestamptz
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  n integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR p_sender=p_recipient
     OR NOT public.telegraph_rejoin_guards_ready()
     OR NOT isfinite(p_decided) OR NOT isfinite(p_lease) THEN RETURN 'changed'; END IF;

  -- A competing decline checks this exact version. Take the same row first and hold it through commit.
  PERFORM FROM public.message_requests WHERE id=p_request AND status='accepted'
    AND sender_id=p_sender AND recipient_id=p_recipient AND responded_at=p_decided AND updated_at=p_lease
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'changed'; END IF;
  PERFORM FROM public.message_threads WHERE id=p_thread AND status='active'
    AND (thread_type='direct' OR thread_type IS NULL) FOR SHARE;
  IF NOT FOUND THEN RETURN 'changed'; END IF;

  -- A departure locks its own row before taking 4352's ordered pair lock. Follow that order.
  PERFORM FROM public.message_thread_members WHERE thread_id=p_thread ORDER BY user_id FOR UPDATE;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n<>2 THEN RETURN 'changed'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(least(p_sender,p_recipient)::text||greatest(p_sender,p_recipient)::text,4047));

  -- Fresh READ COMMITTED snapshot after the lock. Never apply one half of a rejoin.
  IF EXISTS (SELECT FROM public.events WHERE chat_thread_id=p_thread)
     OR EXISTS (SELECT FROM public.message_thread_members WHERE thread_id=p_thread AND user_id NOT IN (p_sender,p_recipient))
     OR EXISTS (SELECT FROM public.message_requests WHERE sender_id IN (p_sender,p_recipient) AND recipient_id IN (p_sender,p_recipient)
        -- An undated legacy cancellation cannot prove that refusal came first.
        AND status IN ('declined','cancelled') AND (responded_at IS NULL OR responded_at>=p_decided)) THEN
    RETURN 'changed';
  END IF;
  IF EXISTS (SELECT FROM public.blocks WHERE (blocker_id=p_sender AND blocked_id=p_recipient)
      OR (blocker_id=p_recipient AND blocked_id=p_sender)) THEN RETURN 'blocked'; END IF;
  IF EXISTS (SELECT FROM public.message_thread_members WHERE thread_id=p_thread AND left_at>=p_decided)
     THEN RETURN 'departed'; END IF;
  -- Do not reactivate a duplicate or go around a later departure in another direct thread.
  IF EXISTS (SELECT FROM public.message_thread_members WHERE thread_id=p_thread AND left_at IS NOT NULL)
     AND EXISTS (
       SELECT FROM public.message_threads t
       JOIN public.message_thread_members a ON a.thread_id=t.id AND a.user_id=p_sender
       JOIN public.message_thread_members b ON b.thread_id=t.id AND b.user_id=p_recipient
       WHERE t.id<>p_thread AND (t.thread_type='direct' OR t.thread_type IS NULL)
         AND ((t.status='active' AND a.left_at IS NULL AND b.left_at IS NULL)
               OR a.left_at>=p_decided OR b.left_at>=p_decided)
         AND NOT EXISTS (SELECT FROM public.message_thread_members m WHERE m.thread_id=t.id AND m.user_id NOT IN (p_sender,p_recipient))
         AND NOT EXISTS (SELECT FROM public.events WHERE chat_thread_id=t.id)) THEN
    RETURN 'changed';
  END IF;

  UPDATE public.message_thread_members SET left_at=NULL
    WHERE thread_id=p_thread AND user_id IN (p_sender,p_recipient);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n<>2 THEN RAISE EXCEPTION 'Rejoin was incomplete'; END IF;
  -- Invalidate an already-read decline before releasing the row. Keep the original decision time.
  UPDATE public.message_requests SET updated_at=greatest(clock_timestamp(),p_lease+interval '1 millisecond')
    WHERE id=p_request AND status='accepted' AND updated_at=p_lease;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request changed during rejoin'; END IF;
  RETURN 'ready';
END $fn$;

REVOKE ALL ON FUNCTION public.telegraph_rejoin_accepted_pair(uuid,uuid,uuid,uuid,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_rejoin_accepted_pair(uuid,uuid,uuid,uuid,timestamptz,timestamptz)
  TO service_role;
COMMIT;
