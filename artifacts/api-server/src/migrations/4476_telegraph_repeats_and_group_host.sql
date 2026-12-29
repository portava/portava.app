-- Chats: a request that is sent again has one effect, a group keeps a host, and two steps of a meeting at once count one after the other.
-- Tested by src/test/db/telegraphDecisions.db.test.ts and src/test/db/telegraphDecisionsMigration.db.test.ts. Applied nowhere.
--
-- 1  A forwarded text or shared object. The app sends one request id for one tap and sends it again after a lost answer, but
--    telegraph_record_forward never saw it, so the chat got the message twice. telegraph_forward_once stores the id as the
--    idempotency_key of the message and answers in a word: forwarded, replay (with the first message) or conflict (the id
--    belongs to another message). Everything else, and the words source_gone, restricted and capability_changed, is still
--    decided by telegraph_record_forward.
--
-- 2  A forwarded photo or video. The finished message gets its request id as well, so a repeat also finds a copy that was
--    deleted since, and telegraph_prepare_media_forward answers replay for it instead of busy. A block between the sender
--    and one of several other members no longer stops the copy: in a group a block hides people from each other and does not
--    close the chat, as for every other message. With only one other member it still does, and so does a block between the
--    sender and the person whose message it is.
--
-- 3  Hosts of a group. Nobody could name a new host, so a group whose last host left had none for ever, and with "only hosts
--    can post" nobody could write any more. When the last active host of a group leaves, is removed or their account is
--    deleted, the member who is there longest becomes host, whoever ends the membership. A working account that is not muted
--    comes first: somebody who is muted or whose account does not work becomes host only when nobody else is left. An account
--    works when it is active and no ban or suspension is in force (user_account_states, the rule of lib/accountStateGate.ts:
--    in force without an end, or until it). When only restricted members are left, the group still gets a host: first one
--    whose restriction has an end, who can open the group again after it, and one who is restricted without an end last.
--    The triggers wait for another host who leaves at the same moment, but among those who may follow, one whose row is taken is
--    passed over: of two accounts that are erased at once each can hold the row the other one asks for, and somebody who unsends
--    a message holds the rows of the others. Only when none of them is free there is one wait of at most half a second. When that
--    is in vain, the group stays without a host, as before this file.
--
-- 4  A new group. message_threads.formation_request_id is the id of the request that made it, once for each person.
--    telegraph_form_group stores the group, its members and what was carried into it in one step and answers formed, already
--    (with the first group) or conflict (the id made a group of other people or with other plans and places).
--
-- 5  Steps of a meeting (coordination). The server decided on what it had read, and of two steps at once one was lost while
--    both people were told it worked. telegraph_add_coordination_step stores a step only when no other one came since that
--    reading, and says changed otherwise. The step is always later than the ones before it, which is the order they are read in.
--
-- Rows: a group that has members but no active host gets one by the same rule, and their number is returned. No other row
-- changes, and formation_request_id is empty for every earlier group. The earlier server works on with all of it.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4476-telegraph-repeats-and-group-host-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  -- Nothing is replaced that is not the text this file was written for.
  FOR known IN SELECT * FROM (VALUES
      ('public.telegraph_record_forward(uuid,uuid,uuid,text,text,text,text,text,text)',true,ARRAY['8fd3ce3ef78f17c16465d4e374f6cf20']),
      ('public.telegraph_media_forward_facts(uuid,uuid,uuid)',true,ARRAY['2a4a3fd07e980f6ae5fef21c00a9046c','acac06334c98cf5a13a83751b5396ee8']),
      ('public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)',true,ARRAY['8bb810c0d1ddfd85116d7fa8afebfaf0','6291a78efbd849a0acdfc3f01b968202']),
      ('public.telegraph_finish_media_forward(uuid,text,text,text,text,text)',true,ARRAY['7fa3463c1fbdcdaaab08085fc3ced939','9dc65a10ff2ed8904b880d5abf5740ac']),
      ('public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text)',false,ARRAY['ae288fa20a0cedd761dcc572bdc622a4']),
      ('public.telegraph_keep_group_host(uuid)',false,ARRAY['1a4fde66146a78c61b8035bdab444c62','095a3e372b808e6bea158000ecfc09d7']),
      ('public.telegraph_group_host_left()',false,ARRAY['f885d68f513af21d8e6435b9e27cb994']),
      ('public.telegraph_group_hosts_erased()',false,ARRAY['2514f9feda0e4af45c7a8ec16ecceb65']),
      ('public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb)',false,ARRAY['04457566d982d0ec2ed15cc19c1a1a2d']),
      ('public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer)',false,ARRAY['e8668d14a41198815ff094baf7dc0c93'])) v(name,required,texts) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NULL AND NOT known.required THEN CONTINUE; END IF;
    IF installed IS NULL OR installed<>ALL(known.texts) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4476): % is not a text this file knows (found %)',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
  IF to_regclass('public.messages_idempotency_uniq') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4476): messages_idempotency_uniq (2810) is not there';
  END IF;
END
$guard$;

-- ── 1. One forward for one request ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.telegraph_forward_once(p_source_message_id uuid,p_target_thread_id uuid,p_forwarder_id uuid,p_body text,p_msg_type text,p_subtype text,p_provenance text,p_capability text,p_content_ref text,p_request text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE earlier record; result jsonb;
BEGIN
  -- Two of the same at once: the second one waits here and then finds the message of the first.
  PERFORM pg_advisory_xact_lock(hashtextextended('telegraph_forward:'||p_target_thread_id||':'||p_forwarder_id||':'||p_request,0));
  SELECT m.id,m.created_at,m.deleted_at,f.target_message_id,f.source_message_id,f.capability INTO earlier
    FROM public.messages m LEFT JOIN public.message_forwards f ON f.target_message_id=m.id
    WHERE m.thread_id=p_target_thread_id AND m.sender_id=p_forwarder_id AND m.idempotency_key=p_request;
  IF FOUND THEN
    -- The link to the source is emptied when the source is erased, so a missing one says nothing.
    IF earlier.target_message_id IS NULL OR earlier.source_message_id<>p_source_message_id THEN RETURN jsonb_build_object('outcome','conflict'); END IF;
    RETURN jsonb_build_object('outcome','replay','messageId',earlier.id,'createdAt',earlier.created_at,'capability',earlier.capability,'deleted',earlier.deleted_at IS NOT NULL);
  END IF;
  result:=public.telegraph_record_forward(p_source_message_id,p_target_thread_id,p_forwarder_id,p_body,p_msg_type,p_subtype,p_provenance,p_capability,p_content_ref);
  IF result->>'outcome'='forwarded' THEN UPDATE public.messages SET idempotency_key=p_request WHERE id=(result->>'messageId')::uuid; END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text) TO service_role;

-- ── 2. Forwarded photos and videos ───────────────────────────────────────────
DO $media$
DECLARE edit record; def text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
      ('public.telegraph_media_forward_facts(uuid,uuid,uuid)','acac06334c98cf5a13a83751b5396ee8',
$a$ IF EXISTS(SELECT 1 FROM public.blocks b JOIN public.message_thread_members tm ON tm.thread_id=p_target AND tm.left_at IS NULL$a$,
$b$ IF (SELECT count(*) FROM public.message_thread_members WHERE thread_id=p_target AND user_id<>p_actor AND left_at IS NULL)=1 -- 4476: in a group a block does not close the chat
   AND EXISTS(SELECT 1 FROM public.blocks b JOIN public.message_thread_members tm ON tm.thread_id=p_target AND tm.left_at IS NULL$b$),
      ('public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)','6291a78efbd849a0acdfc3f01b968202',
$a$ IF j.state='ready' AND EXISTS(SELECT 1 FROM public.messages WHERE id=j.id AND deleted_at IS NULL AND unsent_at IS NULL) THEN
   RETURN jsonb_build_object('outcome','replay','id',j.id,$a$,
$b$ IF j.state='ready' AND EXISTS(SELECT 1 FROM public.messages WHERE id=j.id) THEN -- 4476: also when it was deleted since
   RETURN jsonb_build_object('outcome','replay','id',j.id,'deleted',(SELECT deleted_at IS NOT NULL OR unsent_at IS NOT NULL FROM public.messages WHERE id=j.id),$b$),
      ('public.telegraph_finish_media_forward(uuid,text,text,text,text,text)','9dc65a10ff2ed8904b880d5abf5740ac',
$a$ INSERT INTO public.messages(id,thread_id,sender_id,body,msg_type,media_url,media_type,media_thumbnail_url)
 VALUES(j.id,j.target_thread_id,j.forwarder_id,p_body,p_msg_type,p_media_url,p_media_type,p_thumbnail) RETURNING created_at INTO at;$a$,
$b$ INSERT INTO public.messages(id,thread_id,sender_id,body,msg_type,media_url,media_type,media_thumbnail_url,idempotency_key) -- 4476: the request it came from
 VALUES(j.id,j.target_thread_id,j.forwarder_id,p_body,p_msg_type,p_media_url,p_media_type,p_thumbnail,j.request_id::text) RETURNING created_at INTO at;$b$)) v(name,after,old,new) LOOP
    CONTINUE WHEN (SELECT md5(prosrc) FROM pg_proc WHERE oid=edit.name::regprocedure)=edit.after;
    def:=pg_get_functiondef(edit.name::regprocedure);
    IF (length(def)-length(replace(def,edit.old,'')))<>length(edit.old) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4476): the place to change in % is not there once',edit.name; END IF;
    EXECUTE replace(def,edit.old,edit.new);
  END LOOP;
END
$media$;

-- ── 3. A group keeps a host ──────────────────────────────────────────────────
-- Answers who became host, or nothing when the group has one or nobody is left.
CREATE OR REPLACE FUNCTION public.telegraph_keep_group_host(p_thread_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE next_host uuid; line uuid[]; patience text:=current_setting('lock_timeout');
BEGIN
  IF NOT EXISTS (SELECT FROM public.message_threads WHERE id=p_thread_id AND thread_type='group') THEN RETURN NULL; END IF;
  -- Two hosts who leave at once: the second one waits here and then sees that the first is gone.
  PERFORM pg_advisory_xact_lock(hashtextextended('telegraph_group_host:'||p_thread_id,0));
  IF EXISTS (SELECT FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND role='admin') THEN RETURN NULL; END IF;
  FOR attempt IN 1..2 LOOP
    -- Who may follow: the members with a working account who are not muted. Only when the group has none, the next best, and
    -- of those a member whose ban or suspension has no end comes last. r.ends is the end of what is in force now.
    SELECT array_agg(q.user_id ORDER BY q.joined_at,q.user_id) INTO line FROM (
      SELECT m.user_id,m.joined_at,rank() OVER (ORDER BY (p.account_status='active' AND r.ends IS NULL) IS TRUE DESC,s.user_id IS NULL DESC,(r.ends='infinity') IS TRUE) AS kind
        FROM public.message_thread_members m LEFT JOIN public.profiles p ON p.id=m.user_id
        LEFT JOIN public.telegraph_thread_member_mutes s ON s.thread_id=m.thread_id AND s.user_id=m.user_id AND (s.muted_until IS NULL OR s.muted_until>clock_timestamp())
        CROSS JOIN LATERAL (SELECT max(coalesce(expires_at,'infinity')) AS ends FROM public.user_account_states
          WHERE user_id=m.user_id AND state IN ('banned','suspended') AND (expires_at IS NULL OR expires_at>clock_timestamp())) r
        WHERE m.thread_id=p_thread_id AND m.left_at IS NULL) q WHERE q.kind=1;
    -- The first of them whose row is free. This transaction holds the row of the one who leaves, and whoever holds the rows of
    -- the others may be waiting for that one, so nobody is waited for while one of them is free.
    SELECT user_id INTO next_host FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND user_id=ANY(line)
      ORDER BY joined_at,user_id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED;
    IF FOUND THEN
      UPDATE public.message_thread_members SET role='admin' WHERE thread_id=p_thread_id AND user_id=next_host;
      RETURN next_host;
    END IF;
    -- None of them is free: one wait for the first, shorter than deadlock_timeout. Somebody who is muted or whose account does
    -- not work is not taken instead, because a host stays host. When the wait was in vain, this transaction does not wait again
    -- in its other groups, because the waits would add up.
    EXIT WHEN attempt=2 OR current_setting('telegraph.no_host_was_free',true)='yes';
    BEGIN
      PERFORM set_config('lock_timeout','500ms',true);
      PERFORM FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND user_id=line[1] FOR NO KEY UPDATE;
      PERFORM set_config('lock_timeout',patience,true);
    EXCEPTION WHEN lock_not_available THEN PERFORM set_config('telegraph.no_host_was_free','yes',true);
    END;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION public.telegraph_group_host_left()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.telegraph_keep_group_host(OLD.thread_id);
  RETURN NULL;
END;
$$;
-- An account that is erased takes all its memberships with it in one statement. The groups are taken in one order, so that two
-- such accounts never wait for each other.
CREATE OR REPLACE FUNCTION public.telegraph_group_hosts_erased()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE lost uuid;
BEGIN
  FOR lost IN SELECT DISTINCT thread_id FROM erased WHERE role='admin' AND left_at IS NULL ORDER BY thread_id LOOP
    PERFORM public.telegraph_keep_group_host(lost);
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.telegraph_keep_group_host(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_keep_group_host(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.telegraph_group_host_left() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_group_host_left() TO service_role;
REVOKE ALL ON FUNCTION public.telegraph_group_hosts_erased() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_group_hosts_erased() TO service_role;
DROP TRIGGER IF EXISTS telegraph_group_host_left ON public.message_thread_members;
CREATE TRIGGER telegraph_group_host_left AFTER UPDATE OF left_at ON public.message_thread_members FOR EACH ROW
  WHEN (OLD.role='admin' AND OLD.left_at IS NULL AND NEW.left_at IS NOT NULL) EXECUTE FUNCTION public.telegraph_group_host_left();
DROP TRIGGER IF EXISTS telegraph_group_host_erased ON public.message_thread_members;
CREATE TRIGGER telegraph_group_host_erased AFTER DELETE ON public.message_thread_members REFERENCING OLD TABLE AS erased
  FOR EACH STATEMENT EXECUTE FUNCTION public.telegraph_group_hosts_erased();
-- The groups that lost their last host before this file. No DO block: certification would run it again as a check.
SELECT count(public.telegraph_keep_group_host(t.id)) AS groups_looked_at FROM public.message_threads t WHERE t.thread_type='group'
  AND NOT EXISTS (SELECT FROM public.message_thread_members m WHERE m.thread_id=t.id AND m.left_at IS NULL AND m.role='admin');

-- ── 4. One group for one request ─────────────────────────────────────────────
ALTER TABLE public.message_threads ADD COLUMN IF NOT EXISTS formation_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS message_threads_one_formation ON public.message_threads(created_by,formation_request_id) WHERE formation_request_id IS NOT NULL;
-- p_carried: [{"body":…,"msg_type":…,"subtype":…}], in the order they were chosen.
CREATE OR REPLACE FUNCTION public.telegraph_form_group(p_actor_id uuid,p_request_id uuid,p_title text,p_member_ids uuid[],p_at timestamptz,p_carried jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE group_id uuid; outcome text:='formed';
BEGIN
  INSERT INTO public.message_threads(thread_type,created_by,title,created_at,updated_at,last_message_at,formation_request_id)
    VALUES('group',p_actor_id,p_title,p_at,p_at,CASE WHEN jsonb_array_length(p_carried)>0 THEN p_at END,p_request_id)
    ON CONFLICT (created_by,formation_request_id) WHERE formation_request_id IS NOT NULL DO NOTHING RETURNING id INTO group_id;
  IF group_id IS NULL THEN
    SELECT id INTO group_id FROM public.message_threads WHERE created_by=p_actor_id AND formation_request_id=p_request_id;
    outcome:='already';
    -- The same people. Somebody whose account was deleted since has no place in it any more, so only a living one counts as missing.
    IF EXISTS (SELECT FROM public.message_thread_members m WHERE m.thread_id=group_id AND m.user_id<>ALL(p_member_ids))
       OR EXISTS (SELECT FROM public.profiles p WHERE p.id=ANY(p_member_ids) AND p.account_status='active'
         AND NOT EXISTS (SELECT FROM public.message_thread_members m WHERE m.thread_id=group_id AND m.user_id=p.id))
    -- And the same plans and places, in the same order. One that was taken back or edited since is not compared.
       OR EXISTS (SELECT FROM jsonb_array_elements(p_carried) WITH ORDINALITY c(item,place)
         FULL JOIN (SELECT * FROM public.messages WHERE thread_id=group_id AND sender_id=p_actor_id AND starts_with(idempotency_key,p_request_id::text||':')) m
           ON m.idempotency_key=p_request_id::text||':'||c.place
         WHERE c.place IS NULL OR m.id IS NULL OR (m.deleted_at IS NULL AND m.edited_at IS NULL AND (m.body,m.subtype) IS DISTINCT FROM (c.item->>'body',c.item->>'subtype'))) THEN
      RETURN jsonb_build_object('outcome','conflict'); END IF;
  ELSE
    -- One statement for each person, as the server does it.
    FOR i IN 1..cardinality(p_member_ids) LOOP
      INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at)
        VALUES(group_id,p_member_ids[i],CASE WHEN p_member_ids[i]=p_actor_id THEN 'admin' ELSE 'member' END,p_at);
    END LOOP;
    INSERT INTO public.messages(thread_id,sender_id,body,created_at,msg_type,subtype,idempotency_key)
      SELECT group_id,p_actor_id,c.item->>'body',p_at,c.item->>'msg_type',c.item->>'subtype',p_request_id::text||':'||c.place
      FROM jsonb_array_elements(p_carried) WITH ORDINALITY c(item,place) ORDER BY c.place;
  END IF;
  RETURN jsonb_build_object('outcome',outcome,'threadId',group_id,'carried',(SELECT coalesce(jsonb_agg(m.id ORDER BY c.place),'[]'::jsonb)
    FROM jsonb_array_elements(p_carried) WITH ORDINALITY c(item,place)
    LEFT JOIN public.messages m ON m.thread_id=group_id AND m.sender_id=p_actor_id AND m.idempotency_key=p_request_id::text||':'||c.place));
END;
$$;
REVOKE ALL ON FUNCTION public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb) TO service_role;

-- ── 5. One step of a meeting after the other ─────────────────────────────────
-- p_seen: how many steps the chat had when the server started to read. Every step of the chat counts, so another meeting in
-- the same chat can answer changed as well; the server then only reads again.
CREATE OR REPLACE FUNCTION public.telegraph_add_coordination_step(p_thread_id uuid,p_session_id uuid,p_sender_id uuid,p_body text,p_subtype text,p_seen integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE steps integer; latest timestamptz; m public.messages;
BEGIN
  -- The chat first, as everything else that writes a message does (its number is given out there): of two steps at once the
  -- second one waits here, and so does a step while the meeting is being unsent.
  PERFORM 1 FROM public.message_threads WHERE id=p_thread_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.messages WHERE id=p_session_id AND thread_id=p_thread_id AND msg_type='coordination_session' AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  SELECT count(*),max(created_at) INTO steps,latest FROM public.messages WHERE thread_id=p_thread_id AND msg_type='coordination_transition';
  IF steps<>p_seen THEN RETURN jsonb_build_object('outcome','changed'); END IF;
  -- Steps are read in the order of their milliseconds, so two never share one.
  INSERT INTO public.messages(thread_id,sender_id,body,msg_type,subtype,created_at)
    VALUES(p_thread_id,p_sender_id,p_body,'coordination_transition',p_subtype,greatest(date_trunc('milliseconds',clock_timestamp()),date_trunc('milliseconds',latest)+interval '1 millisecond'))
    RETURNING * INTO m;
  RETURN jsonb_build_object('outcome','added','message',jsonb_build_object('id',m.id,'thread_id',m.thread_id,'sender_id',m.sender_id,'created_at',m.created_at,'msg_type',m.msg_type,'subtype',m.subtype));
END;
$$;
REVOKE ALL ON FUNCTION public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer) TO service_role;

DO $post$
DECLARE known record;
BEGIN
  FOR known IN SELECT * FROM (VALUES
      ('public.telegraph_media_forward_facts(uuid,uuid,uuid)','acac06334c98cf5a13a83751b5396ee8'),
      ('public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)','6291a78efbd849a0acdfc3f01b968202'),
      ('public.telegraph_finish_media_forward(uuid,text,text,text,text,text)','9dc65a10ff2ed8904b880d5abf5740ac'),
      ('public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text)','ae288fa20a0cedd761dcc572bdc622a4'),
      ('public.telegraph_keep_group_host(uuid)','095a3e372b808e6bea158000ecfc09d7'),
      ('public.telegraph_group_host_left()','f885d68f513af21d8e6435b9e27cb994'),
      ('public.telegraph_group_hosts_erased()','2514f9feda0e4af45c7a8ec16ecceb65'),
      ('public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb)','04457566d982d0ec2ed15cc19c1a1a2d'),
      ('public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer)','e8668d14a41198815ff094baf7dc0c93')) v(name,body) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=known.name::regprocedure)<>known.body THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4476): % was not written as expected',known.name; END IF;
    IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
         WHERE f.oid=known.name::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4476): only the server may run %',known.name; END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass AND tgname IN ('telegraph_group_host_left','telegraph_group_host_erased') AND tgenabled='O')<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4476): the triggers that keep a host are not there'; END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.message_threads_one_formation') AND indisunique AND indisvalid
       AND indrelid='public.message_threads'::regclass AND pg_get_indexdef(indexrelid,1,true)='created_by' AND pg_get_indexdef(indexrelid,2,true)='formation_request_id'
       AND pg_get_expr(indpred,indrelid)='(formation_request_id IS NOT NULL)') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4476): message_threads_one_formation is another index'; END IF;
END
$post$;
COMMIT;
