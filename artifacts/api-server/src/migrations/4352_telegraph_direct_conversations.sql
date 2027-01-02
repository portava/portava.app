-- 4352. Serialize direct conversations by the existing ordered pair key (4047).
-- Install before switching writers. Drain old workers before relying on the
-- introduction check. This migration preserves all existing conversations.
-- Application workers supply the original decision time as joined_at. The
-- database-native introduction owner uses transaction time and its own checks.
-- Only the owner can complete a stranded decision after inspecting its lease.
-- Completion never re-offers a request or replays a notice, award or message.
-- A transaction with a fixed snapshot cannot see the previous lock holder's
-- decision. Reject that isolation level for these direct conversation writes.
BEGIN;
-- Fail fast rather than queue writers behind this transaction's locks.
SET LOCAL lock_timeout = '3s';

DO $pre$
DECLARE missing text; pairs bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (one_direct_conversation v2): install under READ COMMITTED';
  END IF;
  SELECT string_agg(need.t||'.'||need.c, ', ') INTO missing
  FROM (VALUES
    ('messages','id'),('messages','sender_id'),('messages','thread_id'),('messages','body'),('messages','created_at'),
    ('message_requests','preview_text'),('message_threads','is_e2ee'),('message_threads','id'),('message_threads','thread_type'),('message_threads','status'),('message_threads','created_at'),('message_threads','updated_at'),
    ('message_thread_members','thread_id'),('message_thread_members','user_id'),('message_thread_members','joined_at'),('message_thread_members','left_at'),
    ('message_requests','id'),('message_requests','sender_id'),('message_requests','recipient_id'),('message_requests','status'),
    ('message_requests','created_at'),('message_requests','responded_at'),('message_requests','updated_at'),
    ('events','chat_thread_id'),('blocks','blocker_id'),('blocks','blocked_id'),('profiles','id'),('profiles','account_status'),
    ('user_account_states','user_id'),('user_account_states','state'),('user_account_states','expires_at')) AS need(t,c)
  WHERE NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=to_regclass('public.'||need.t) AND a.attname=need.c AND NOT a.attisdropped);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (one_direct_conversation v2): missing %', missing; END IF;
  IF to_regprocedure('public.guard_direct_conversation_pair()') IS NOT NULL
     OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass AND tgname='guard_direct_conversation_pair')
     OR to_regprocedure('public.message_request_is_stranded(uuid)') IS NOT NULL
     OR to_regprocedure('public.stranded_message_requests(integer)') IS NOT NULL
     OR to_regprocedure('public.complete_stranded_message_request(uuid,timestamp with time zone,timestamp with time zone)') IS NOT NULL
     OR to_regprocedure('public.reoffer_stranded_message_requests(uuid[])') IS NOT NULL THEN
    -- v1 or v2 is installed. Roll it back with its own rollback first.
    RAISE EXCEPTION 'PRECONDITION FAILED (one_direct_conversation v2): a guard or reconciliation function is already installed';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (one_direct_conversation v2): role service_role does not exist';
  END IF;
  -- Reported, not fixed and not refused: merging two histories is a decision.
  SELECT count(*) INTO pairs FROM (
    SELECT 1 FROM (
      SELECT min(m.user_id::text COLLATE "C") a, max(m.user_id::text COLLATE "C") b
      FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
      WHERE (t.thread_type='direct' OR t.thread_type IS NULL) AND t.status='active'
        AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)
      GROUP BY t.id HAVING count(*)=2 AND bool_and(m.left_at IS NULL)) p
    GROUP BY a,b HAVING count(*)>1) d;
  RAISE NOTICE 'one_direct_conversation v2: % pair(s) already have more than one active direct conversation; they are left as they are', pairs;
END $pre$;

-- The guard and the app's lookup both ask "is this thread an event's chat?". Made
-- only where no index leads with that column already, and marked, so the rollback
-- removes only its own. It holds SHARE on events while it builds; on a large table
-- build it first with CREATE INDEX CONCURRENTLY outside this transaction.
DO $index$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_index i WHERE i.indrelid='public.events'::regclass
      AND i.indkey[0]=(SELECT attnum FROM pg_attribute WHERE attrelid='public.events'::regclass AND attname='chat_thread_id')) THEN
    CREATE INDEX events_chat_thread_id_lookup ON public.events (chat_thread_id) WHERE chat_thread_id IS NOT NULL;
    COMMENT ON INDEX public.events_chat_thread_id_lookup IS 'one_direct_conversation v2';
  END IF;
END $index$;

CREATE FUNCTION public.guard_direct_conversation_pair()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE pair record;
BEGIN
  -- Threads this statement made into a conversation of exactly two, both in it,
  -- and when the writer says it decided: the earliest joined_at it wrote.
  FOR pair IN
    SELECT m.thread_id, min(m.user_id::text COLLATE "C")::uuid AS a, max(m.user_id::text COLLATE "C")::uuid AS b,
           (SELECT min(n.joined_at) FROM added n WHERE n.thread_id=m.thread_id) AS decided
    FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
    WHERE m.thread_id IN (SELECT added.thread_id FROM added)
      AND (t.thread_type='direct' OR t.thread_type IS NULL) AND t.status='active'
      AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)
    GROUP BY m.thread_id HAVING count(*)=2 AND bool_and(m.left_at IS NULL)
    ORDER BY 2,3,1
  LOOP
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='direct conversation needs read committed';
    END IF;
    -- rab_intro_action's lock, by its own key, so the writers also exclude each other.
    PERFORM pg_advisory_xact_lock(hashtextextended(pair.a::text||pair.b::text,4047));
    IF pair.decided IS DISTINCT FROM transaction_timestamp() AND EXISTS (
      SELECT FROM public.blocks WHERE (blocker_id=pair.a AND blocked_id=pair.b) OR (blocker_id=pair.b AND blocked_id=pair.a)) THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='direct_conversation_blocked';
    END IF;
    IF EXISTS (
      SELECT FROM public.message_threads t
      JOIN public.message_thread_members x ON x.thread_id=t.id AND x.user_id=pair.a AND x.left_at IS NULL
      JOIN public.message_thread_members y ON y.thread_id=t.id AND y.user_id=pair.b AND y.left_at IS NULL
      WHERE t.id<>pair.thread_id AND (t.thread_type='direct' OR t.thread_type IS NULL) AND t.status='active'
        AND NOT EXISTS (SELECT FROM public.message_thread_members o WHERE o.thread_id=t.id AND o.user_id NOT IN (pair.a,pair.b))
        AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)) THEN
      -- No id of anyone or anything: an error message travels.
      RAISE EXCEPTION USING ERRCODE='55000', HINT='one_direct_conversation_per_pair',
        MESSAGE='these two people already have a direct conversation (one_direct_conversation_per_pair)';
    END IF;
    IF pair.decided IS DISTINCT FROM transaction_timestamp() AND EXISTS (
      SELECT FROM public.message_threads t
      JOIN public.message_thread_members x ON x.thread_id=t.id AND x.user_id=pair.a
      JOIN public.message_thread_members y ON y.thread_id=t.id AND y.user_id=pair.b
      WHERE t.id<>pair.thread_id AND (t.thread_type='direct' OR t.thread_type IS NULL)
        AND (x.left_at>=pair.decided OR y.left_at>=pair.decided)
        AND NOT EXISTS (SELECT FROM public.message_thread_members o WHERE o.thread_id=t.id AND o.user_id NOT IN (pair.a,pair.b))
        AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)) THEN
      RAISE EXCEPTION USING ERRCODE='55000', HINT='direct_conversation_departure_stands',
        MESSAGE='one of these two people left their conversation after this one was decided (direct_conversation_departure_stands)';
    END IF;
    IF pair.decided IS DISTINCT FROM transaction_timestamp() AND EXISTS (
      SELECT FROM public.message_requests r
      WHERE ((r.sender_id=pair.a AND r.recipient_id=pair.b) OR (r.sender_id=pair.b AND r.recipient_id=pair.a))
        AND r.status IN ('declined','cancelled') AND coalesce(r.responded_at, r.created_at)>=pair.decided) THEN
      RAISE EXCEPTION USING ERRCODE='55000', HINT='direct_conversation_refusal_stands',
        MESSAGE='a request between these two people was refused after this conversation was decided (direct_conversation_refusal_stands)';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.guard_direct_conversation_pair() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_direct_conversation_pair AFTER INSERT ON public.message_thread_members
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.guard_direct_conversation_pair();

-- Accepted; the lease ended over an hour ago (responded_at is the decision,
-- updated_at the last process that held it); and the two have no conversation both
-- can use, nor one either of them left AT OR AFTER the decision (that is their
-- answer). Left out as well: another request between the two, in either direction,
-- made or answered since; a block in either direction; an account on either side
-- that is not 'active', or is banned, suspended or deleted in user_account_states.
CREATE FUNCTION public.message_request_is_stranded(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT EXISTS (SELECT FROM public.message_requests r
  WHERE r.id=p_id AND r.status='accepted' AND r.responded_at IS NOT NULL
    AND greatest(r.responded_at, coalesce(r.updated_at, r.responded_at)) < now()-interval '1 hour'
    AND NOT EXISTS (
      SELECT FROM public.message_threads t
      JOIN public.message_thread_members x ON x.thread_id=t.id AND x.user_id=r.sender_id
      JOIN public.message_thread_members y ON y.thread_id=t.id AND y.user_id=r.recipient_id
      WHERE (t.thread_type='direct' OR t.thread_type IS NULL)
        AND NOT EXISTS (SELECT FROM public.message_thread_members o WHERE o.thread_id=t.id AND o.user_id NOT IN (r.sender_id,r.recipient_id))
        AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)
        AND ((x.left_at IS NULL AND y.left_at IS NULL) OR x.left_at>=r.responded_at OR y.left_at>=r.responded_at))
    AND NOT EXISTS (SELECT FROM public.message_requests n WHERE n.id<>r.id AND (n.created_at>=r.created_at OR n.responded_at>=r.responded_at)
      AND ((n.sender_id=r.sender_id AND n.recipient_id=r.recipient_id) OR (n.sender_id=r.recipient_id AND n.recipient_id=r.sender_id)))
    AND NOT EXISTS (SELECT FROM public.blocks b
      WHERE (b.blocker_id=r.sender_id AND b.blocked_id=r.recipient_id) OR (b.blocker_id=r.recipient_id AND b.blocked_id=r.sender_id))
    AND (SELECT count(*) FROM public.profiles p WHERE p.id IN (r.sender_id,r.recipient_id) AND p.account_status='active')=2
    AND NOT EXISTS (SELECT FROM public.user_account_states s WHERE s.user_id IN (r.sender_id,r.recipient_id)
      AND s.state IN ('banned','suspended','deleted') AND (s.expires_at IS NULL OR s.expires_at>now())))
$$;

-- Identification. Read-only; the fingerprint is what the operator step must quote.
CREATE FUNCTION public.stranded_message_requests(p_limit integer DEFAULT 100)
RETURNS TABLE(request_id uuid, responded_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT r.id, r.responded_at, r.updated_at FROM public.message_requests r
  WHERE r.status='accepted' AND r.responded_at < now()-interval '1 hour' AND public.message_request_is_stranded(r.id)
  ORDER BY r.responded_at, r.id LIMIT least(greatest(p_limit,0),1000)
$$;

-- Operator mutation, one request per call, owner only. Acts only if the row still
-- carries the fingerprint the operator read and nobody holds it (SKIP LOCKED), then
-- under the pair's lock checks again. It takes the lease (updated_at), so a process
-- still working on this accept can no longer restore it or hold it. responded_at,
-- the decision, is never touched.
--   'changed'       the request is not as identified, or another transaction holds it
--   'not_stranded'  something newer stands, or the two have their conversation
--   'rejoined'      the conversation both had left before the decision was reopened
--   'created'       a conversation was opened for the two
CREATE FUNCTION public.complete_stranded_message_request(p_id uuid, p_responded_at timestamptz, p_updated_at timestamptz)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE r record; th uuid; a uuid; b uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'operator completion needs read committed';
  END IF;
  SELECT q.id, q.sender_id, q.recipient_id, q.responded_at INTO r FROM public.message_requests q
  WHERE q.id=p_id AND q.status='accepted' AND q.responded_at=p_responded_at AND q.updated_at IS NOT DISTINCT FROM p_updated_at
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'changed'; END IF;
  a:=least(r.sender_id,r.recipient_id); b:=greatest(r.sender_id,r.recipient_id);
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text||b::text,4047));
  IF NOT public.message_request_is_stranded(p_id) THEN RETURN 'not_stranded'; END IF;
  UPDATE public.message_requests q SET updated_at=now() WHERE q.id=p_id;
  -- The app's choice of conversation (pickDirectThread): the oldest direct thread of
  -- exactly the two that is not an event's chat. Being stranded, every departure in it
  -- predates the decision, which is what the app's rejoin bounded by it accepts.
  SELECT t.id INTO th FROM public.message_threads t
  JOIN public.message_thread_members x ON x.thread_id=t.id AND x.user_id=r.sender_id
  JOIN public.message_thread_members y ON y.thread_id=t.id AND y.user_id=r.recipient_id
  WHERE (t.thread_type='direct' OR t.thread_type IS NULL)
    AND NOT EXISTS (SELECT FROM public.message_thread_members o WHERE o.thread_id=t.id AND o.user_id NOT IN (r.sender_id,r.recipient_id))
    AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)
  ORDER BY t.created_at, t.id LIMIT 1;
  IF th IS NOT NULL THEN
    UPDATE public.message_thread_members m SET left_at=NULL
    WHERE m.thread_id=th AND m.user_id IN (r.sender_id,r.recipient_id) AND m.left_at IS NOT NULL AND m.left_at<r.responded_at;
    RETURN 'rejoined';
  END IF;
  INSERT INTO public.message_threads(created_at,updated_at) VALUES (now(),now()) RETURNING id INTO th;
  INSERT INTO public.message_thread_members(thread_id,user_id) VALUES (th,r.sender_id),(th,r.recipient_id);
  RETURN 'created';
END $$;

REVOKE ALL ON FUNCTION public.message_request_is_stranded(uuid), public.stranded_message_requests(integer),
  public.complete_stranded_message_request(uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.message_request_is_stranded(uuid), public.stranded_message_requests(integer) TO service_role;

-- Order a concurrent block, refusal or departure against the pair writer.
-- A writer waiting here must do its visibility checks in a fresh statement.
CREATE FUNCTION public.telegraph_pair_decision()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE a uuid; b uuid;
BEGIN
  IF TG_TABLE_NAME='blocks' THEN
    a:=NEW.blocker_id; b:=NEW.blocked_id;
  ELSIF TG_TABLE_NAME='message_requests' THEN
    a:=NEW.sender_id; b:=NEW.recipient_id;
  ELSE
    a:=NEW.user_id;
    SELECT m.user_id INTO b
    FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
    WHERE t.id=NEW.thread_id AND m.user_id<>a AND (t.thread_type='direct' OR t.thread_type IS NULL)
      AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id)
      AND NOT EXISTS (SELECT FROM public.message_thread_members o WHERE o.thread_id=t.id AND o.user_id NOT IN (a,m.user_id));
  END IF;
  IF b IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(least(a,b)::text||greatest(a,b)::text,4047));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.telegraph_pair_decision() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER telegraph_block_decision AFTER INSERT ON public.blocks
  FOR EACH ROW EXECUTE FUNCTION public.telegraph_pair_decision();
CREATE TRIGGER telegraph_request_decision AFTER INSERT OR UPDATE OF status ON public.message_requests
  FOR EACH ROW WHEN (NEW.status IN ('declined','cancelled')) EXECUTE FUNCTION public.telegraph_pair_decision();
CREATE TRIGGER telegraph_member_departure AFTER UPDATE OF left_at ON public.message_thread_members
  FOR EACH ROW WHEN (NEW.left_at IS NOT NULL AND OLD.left_at IS DISTINCT FROM NEW.left_at)
  EXECUTE FUNCTION public.telegraph_pair_decision();

-- The service can only introduce the stored sender with the accepted text.
-- Lock the source while writing. Erasure clears it before deleting messages.
CREATE FUNCTION public.telegraph_request_introduction(
  p_request uuid,p_thread uuid,p_decided timestamptz,p_sender uuid,p_recipient uuid,p_message uuid,p_body text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE fingerprint bytea; preview text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN 'changed'; END IF;
  SELECT r.preview_text INTO preview FROM public.message_requests r
    WHERE r.id=p_request AND r.sender_id=p_sender AND r.recipient_id=p_recipient
      AND r.responded_at=p_decided AND r.status='accepted' FOR SHARE;
  IF NOT FOUND OR p_sender=p_recipient THEN RETURN 'changed'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(least(p_sender,p_recipient)::text||greatest(p_sender,p_recipient)::text,4047));
  IF EXISTS (SELECT FROM public.blocks b WHERE (b.blocker_id=p_sender AND b.blocked_id=p_recipient)
                                        OR (b.blocker_id=p_recipient AND b.blocked_id=p_sender)) THEN RETURN 'blocked'; END IF;
  IF EXISTS (SELECT FROM public.message_requests r WHERE r.sender_id IN (p_sender,p_recipient)
      AND r.recipient_id IN (p_sender,p_recipient) AND r.status IN ('declined','cancelled')
      AND coalesce(r.responded_at,r.created_at)>=p_decided) THEN RETURN 'changed'; END IF;
  PERFORM 1 FROM public.message_threads t WHERE t.id=p_thread AND t.status='active'
    AND (t.thread_type='direct' OR t.thread_type IS NULL) AND t.is_e2ee IS FALSE
    AND NOT EXISTS (SELECT FROM public.events e WHERE e.chat_thread_id=t.id) FOR SHARE;
  IF NOT FOUND THEN RETURN 'withheld'; END IF;
  IF (SELECT count(*) FROM public.message_thread_members m WHERE m.thread_id=p_thread)<>2
     OR (SELECT count(*) FROM public.message_thread_members m WHERE m.thread_id=p_thread AND m.left_at IS NULL
       AND m.user_id IN (p_sender,p_recipient))<>2 THEN RETURN 'changed'; END IF;
  IF (SELECT count(*) FROM (SELECT id FROM public.profiles WHERE id IN (p_sender,p_recipient)
      AND account_status='active' ORDER BY id FOR SHARE) active)<>2
    OR EXISTS (SELECT FROM public.user_account_states s WHERE s.user_id IN (p_sender,p_recipient)
      AND s.state IN ('banned','suspended','deleted') AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp()))
    OR p_decided<=clock_timestamp()-interval '24 hours' OR p_body IS NULL OR p_body=''
    OR regexp_replace(preview,'^[[:space:]]+|[[:space:]]+$','','g') IS DISTINCT FROM p_body THEN RETURN 'withheld'; END IF;
  -- The same UUID as introductionId. A legacy introduction may have a random ID.
  fingerprint:=sha256(convert_to('message-request:introduction:'||p_request::text,'UTF8'));
  fingerprint:=set_byte(fingerprint,6,(get_byte(fingerprint,6)&15)|80);
  fingerprint:=set_byte(fingerprint,8,(get_byte(fingerprint,8)&63)|128);
  IF encode(substr(fingerprint,1,16),'hex')::uuid IS DISTINCT FROM p_message THEN RETURN 'changed'; END IF;
  IF EXISTS (SELECT FROM public.messages m WHERE m.thread_id=p_thread AND m.sender_id=p_sender
      AND m.created_at=p_decided) THEN RETURN 'already'; END IF;
  INSERT INTO public.messages(id,thread_id,sender_id,body,created_at) VALUES (p_message,p_thread,p_sender,p_body,p_decided)
    ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'already'; END IF;
  RETURN 'written';
END $$;
REVOKE ALL ON FUNCTION public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text) TO service_role;

DO $post$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass
      AND tgname='guard_direct_conversation_pair' AND tgenabled='O' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (one_direct_conversation v2): the guard is not enabled';
  END IF;
  IF has_function_privilege('anon','public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('anon','public.stranded_message_requests(integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.stranded_message_requests(integer)','EXECUTE')
     OR has_function_privilege('anon','public.message_request_is_stranded(uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.message_request_is_stranded(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.complete_stranded_message_request(uuid,timestamptz,timestamptz)','EXECUTE')
     OR has_function_privilege('authenticated','public.complete_stranded_message_request(uuid,timestamptz,timestamptz)','EXECUTE')
     OR has_function_privilege('service_role','public.complete_stranded_message_request(uuid,timestamptz,timestamptz)','EXECUTE')
     OR has_function_privilege('anon','public.guard_direct_conversation_pair()','EXECUTE')
     OR has_function_privilege('authenticated','public.guard_direct_conversation_pair()','EXECUTE')
     OR NOT has_function_privilege('service_role','public.stranded_message_requests(integer)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (one_direct_conversation v2): wrong execute privileges';
  END IF;
END $post$;
COMMIT;
