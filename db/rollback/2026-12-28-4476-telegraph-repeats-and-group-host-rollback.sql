-- Rollback of artifacts/api-server/src/migrations/4476_telegraph_repeats_and_group_host.sql.
--
-- The server may run on: without telegraph_forward_once it forwards with telegraph_record_forward, without
-- telegraph_form_group it makes a group with separate writes, and without telegraph_add_coordination_step it stores a step
-- of a meeting as any other message. The faults come back with this: a forward or a new group that is sent again is made
-- twice, of two steps at once one is lost, a photo is refused in a group with a block in it, and a group whose last host
-- leaves has none.
-- It refuses when a function is no longer the text of 4476: a later migration changed it, undo that one first.
--
-- Not undone: hosts that were named stay hosts, and forwarded messages keep their request id. Lost: which request made which
-- group (formation_request_id), so the request for a group made before this rollback makes a second one when it is sent again.
-- Afterwards 4476 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regprocedure('public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text)') IS NULL THEN
    RAISE EXCEPTION '4476 is not installed';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.telegraph_media_forward_facts(uuid,uuid,uuid)','acac06334c98cf5a13a83751b5396ee8'),
      ('public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)','6291a78efbd849a0acdfc3f01b968202'),
      ('public.telegraph_finish_media_forward(uuid,text,text,text,text,text)','9dc65a10ff2ed8904b880d5abf5740ac'),
      ('public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text)','ae288fa20a0cedd761dcc572bdc622a4'),
      ('public.telegraph_keep_group_host(uuid)','1a4fde66146a78c61b8035bdab444c62'),
      ('public.telegraph_group_host_left()','f885d68f513af21d8e6435b9e27cb994'),
      ('public.telegraph_group_hosts_erased()','2514f9feda0e4af45c7a8ec16ecceb65'),
      ('public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb)','04457566d982d0ec2ed15cc19c1a1a2d'),
      ('public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer)','e8668d14a41198815ff094baf7dc0c93')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION '% is not the text of 4476 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
DROP TRIGGER telegraph_group_host_left ON public.message_thread_members;
DROP TRIGGER telegraph_group_host_erased ON public.message_thread_members;
DROP FUNCTION public.telegraph_group_host_left();
DROP FUNCTION public.telegraph_group_hosts_erased();
DROP FUNCTION public.telegraph_keep_group_host(uuid);
DROP FUNCTION public.telegraph_forward_once(uuid,uuid,uuid,text,text,text,text,text,text,text);
DROP FUNCTION public.telegraph_form_group(uuid,uuid,text,uuid[],timestamptz,jsonb);
DROP FUNCTION public.telegraph_add_coordination_step(uuid,uuid,uuid,text,text,integer);
DROP INDEX public.message_threads_one_formation;
ALTER TABLE public.message_threads DROP COLUMN formation_request_id;

-- Only the parts of 4476 are taken out of the three functions for photos and videos.
DO $media$
DECLARE edit record; def text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
      ('public.telegraph_media_forward_facts(uuid,uuid,uuid)',
$b$ IF (SELECT count(*) FROM public.message_thread_members WHERE thread_id=p_target AND user_id<>p_actor AND left_at IS NULL)=1 -- 4476: in a group a block does not close the chat
   AND EXISTS(SELECT 1 FROM public.blocks b JOIN public.message_thread_members tm ON tm.thread_id=p_target AND tm.left_at IS NULL$b$,
$a$ IF EXISTS(SELECT 1 FROM public.blocks b JOIN public.message_thread_members tm ON tm.thread_id=p_target AND tm.left_at IS NULL$a$),
      ('public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)',
$b$ IF j.state='ready' AND EXISTS(SELECT 1 FROM public.messages WHERE id=j.id) THEN -- 4476: also when it was deleted since
   RETURN jsonb_build_object('outcome','replay','id',j.id,'deleted',(SELECT deleted_at IS NOT NULL OR unsent_at IS NOT NULL FROM public.messages WHERE id=j.id),$b$,
$a$ IF j.state='ready' AND EXISTS(SELECT 1 FROM public.messages WHERE id=j.id AND deleted_at IS NULL AND unsent_at IS NULL) THEN
   RETURN jsonb_build_object('outcome','replay','id',j.id,$a$),
      ('public.telegraph_finish_media_forward(uuid,text,text,text,text,text)',
$b$ INSERT INTO public.messages(id,thread_id,sender_id,body,msg_type,media_url,media_type,media_thumbnail_url,idempotency_key) -- 4476: the request it came from
 VALUES(j.id,j.target_thread_id,j.forwarder_id,p_body,p_msg_type,p_media_url,p_media_type,p_thumbnail,j.request_id::text) RETURNING created_at INTO at;$b$,
$a$ INSERT INTO public.messages(id,thread_id,sender_id,body,msg_type,media_url,media_type,media_thumbnail_url)
 VALUES(j.id,j.target_thread_id,j.forwarder_id,p_body,p_msg_type,p_media_url,p_media_type,p_thumbnail) RETURNING created_at INTO at;$a$)) v(name,now,before) LOOP
    def:=pg_get_functiondef(edit.name::regprocedure);
    IF (length(def)-length(replace(def,edit.now,'')))<>length(edit.now) THEN RAISE EXCEPTION 'the part of 4476 in % is not there once',edit.name; END IF;
    EXECUTE replace(def,edit.now,edit.before);
  END LOOP;
END
$media$;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4476_telegraph_repeats_and_group_host.sql';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.telegraph_media_forward_facts(uuid,uuid,uuid)'::regprocedure)<>'2a4a3fd07e980f6ae5fef21c00a9046c'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.telegraph_prepare_media_forward(uuid,uuid,uuid,uuid,uuid,integer,jsonb)'::regprocedure)<>'8bb810c0d1ddfd85116d7fa8afebfaf0'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.telegraph_finish_media_forward(uuid,text,text,text,text,text)'::regprocedure)<>'7fa3463c1fbdcdaaab08085fc3ced939' THEN
    RAISE EXCEPTION 'the rollback of 4476 did not put the earlier texts back';
  END IF;
END
$post$;
COMMIT;
