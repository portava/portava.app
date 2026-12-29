-- Memories, highlights and stories: the decisions that only the database can hold. Tested by
-- src/test/db/memoryHighlightStoryDecisions.db.test.ts, with and without this file. Applied nowhere.
--
-- 1  memory_kernel_execute. A Memory that its owner deleted could not be made again by the same button: the tap got the answer
--    of the first time, with a Memory that is gone. It is made anew now; the record of the first one stays. Two devices that
--    made the Memory of a trip at once left two; the kernel looks and writes under one lock when the server asks for it
--    (one_per_trip) and answers MEMORY_TRIP_MEMORY_EXISTS. Somebody who was taken out of a Memory came back by an approval
--    that was on its way; it is refused as MEMORY_TAG_NOT_FOUND with the detail 'removed'.
-- 2  insert_trip_memory_once is the same for a server that writes without the kernel.
-- 3  highlight_kernel_execute, highlight_create_execute and memory_graph_kernel_execute wait for the same tap that is still
--    under way, as memory_kernel_execute does since 4042. Until now the second one failed.
-- 4  highlight_create_execute makes a Highlight of a story and links the two in one step, when the server names the story
--    (source_story_id). A story that was deleted or taken down in between becomes none: HIGHLIGHT_STORY_CHANGED.
-- 5  memory_graph_kernel_execute could not merge two Memories with the same photo of a post. The photo is kept once and is as
--    private as its strictest copy. Somebody who has not answered yet whether they may be named keeps the notice, which now
--    leads to the Memory that stays.
-- 6  memory_import_batches_step stopped for good at a Memory whose place was corrected. It is passed over now.
-- 7  guard_memory_tag_approval, which every writer passes, holds a block too: an approval that a block overtook still named the
--    person. The tag stays unanswered, as before the tap.
--
-- Only these passages are replaced, each at a place that must occur exactly once, and nothing is replaced where it is already
-- there. So another update may change other parts of the same functions before or after this one.
-- Rows: none is changed. A batch that stopped (6) goes on at its next step. Existing double trip Memories stay: which of them
-- somebody wants to keep is for them to say. The earlier server works on with it. Safe to run again.
-- Rollback: db/rollback/2026-12-28-4475-memory-highlight-story-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $parts$
DECLARE part record; def text; missing text;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  SELECT string_agg(t,', ') INTO missing FROM unnest(ARRAY['public.memory_id_redirects','public.memory_corrections','public.notifications','public.blocks','public.stories','public.memory_command_receipts']) t
   WHERE to_regclass(t) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4475): % is not there',missing; END IF;
  IF to_regprocedure('public.postcard_canonical_lifecycle_ready()') IS NULL OR NOT public.postcard_canonical_lifecycle_ready() OR NOT public.memory_item_source_ready() THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4475): the Memory kernel is not the one that 4096 knows';
  END IF;
  FOR part IN SELECT * FROM (VALUES
      (1,'public.memory_kernel_execute(jsonb)','made again',
$old$  SELECT * INTO v_receipt FROM public.memory_command_receipts
$old$,
$new$  -- 4475: a Memory that its owner deleted can be made again by the same tap. One that was taken down or merged away keeps its answer,
  -- and so does one that Portava suggested ('memory-candidate:'): that suggestion was answered.
  IF v_type = 'CREATE_MEMORY' AND v_key NOT LIKE 'memory-candidate:%' THEN
    DELETE FROM public.memory_command_receipts r USING public.memories gone
     WHERE r.actor_user_id = v_actor AND r.idempotency_key = v_key AND r.command_type = 'CREATE_MEMORY'
       AND gone.id = r.memory_id AND gone.state = 'deleted'
       AND NOT EXISTS (SELECT 1 FROM public.memory_id_redirects d WHERE d.old_memory_id = gone.id);
  END IF;
  SELECT * INTO v_receipt FROM public.memory_command_receipts
$new$),
      (2,'public.memory_kernel_execute(jsonb)','one for each trip',
$old$  IF v_type = 'CREATE_MEMORY' AND v_payload ? 'tagged_user_ids' THEN
    IF jsonb_typeof(v_payload->'tagged_user_ids') <> 'array'
$old$,
$new$  -- 4475: one Memory of a whole trip, also when two devices ask at the same time. The server asks for it by one_per_trip.
  IF v_type = 'CREATE_MEMORY' AND v_payload->'one_per_trip' = 'true'::jsonb THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('trip-memory:'||v_actor::text||':'||((v_write->>'trip_id')::uuid)::text,0));
    IF EXISTS (SELECT 1 FROM public.memories m WHERE m.owner_id = v_actor AND m.trip_id = (v_write->>'trip_id')::uuid AND m.state <> 'deleted') THEN
      INSERT INTO public.memory_command_audit (command_id, command_type, memory_id, actor_user_id, idempotency_key, outcome, reason)
      VALUES (v_cmd_id, v_type, NULL, v_actor, v_key, 'rejected', 'MEMORY_TRIP_MEMORY_EXISTS');
      RETURN jsonb_build_object('ok', false, 'reason', 'MEMORY_TRIP_MEMORY_EXISTS', 'contract_version', 1);
    END IF;
  END IF;
  IF v_type = 'CREATE_MEMORY' AND v_payload ? 'tagged_user_ids' THEN
    IF jsonb_typeof(v_payload->'tagged_user_ids') <> 'array'
$new$),
      (3,'public.memory_kernel_execute(jsonb)','taken out stays out',
$old$      UPDATE public.memory_tags SET status = v_status
       WHERE memory_id = v_memory_id AND tagged_user_id = v_tagged;
$old$,
$new$      UPDATE public.memory_tags SET status = v_status
       WHERE memory_id = v_memory_id AND tagged_user_id = v_tagged
         -- 4475: somebody who was taken out does not come back by an approval that was on its way.
         AND (v_status = 'removed' OR status <> 'removed');
$new$),
      (4,'public.memory_kernel_execute(jsonb)','taken out is said',
$old$        RETURN jsonb_build_object('ok', false, 'reason', 'MEMORY_TAG_NOT_FOUND', 'contract_version', 1);
$old$,
$new$        RETURN jsonb_build_object('ok', false, 'reason', 'MEMORY_TAG_NOT_FOUND', 'contract_version', 1,
          'detail', (SELECT t.status FROM public.memory_tags t WHERE t.memory_id = v_memory_id AND t.tagged_user_id = v_tagged)); -- 4475: 'removed'
$new$),
      (5,'public.highlight_kernel_execute(jsonb)','waits for the first',
$old$  SELECT * INTO v_receipt FROM public.memory_command_receipts
$old$,
$new$  -- 4475: the same tap twice at once. The second waits here and then finds the answer of the first, as in memory_kernel_execute.
  PERFORM pg_advisory_xact_lock(hashtextextended('memory-command:'||v_actor::text||':'||v_key,0));
  SELECT * INTO v_receipt FROM public.memory_command_receipts
$new$),
      (6,'public.highlight_create_execute(jsonb)','waits for the first',
$old$  SELECT * INTO v_receipt FROM public.memory_command_receipts
$old$,
$new$  -- 4475: the same tap twice at once. The second waits here and then finds the answer of the first, as in memory_kernel_execute.
  PERFORM pg_advisory_xact_lock(hashtextextended('memory-command:'||v_actor::text||':'||v_key,0));
  SELECT * INTO v_receipt FROM public.memory_command_receipts
$new$),
      (7,'public.highlight_create_execute(jsonb)','the story is held',
$old$  v_expires := CASE WHEN v_class = 'PERMANENT' THEN NULL ELSE v_now + make_interval(hours => v_hours) END;
$old$,
$new$  v_expires := CASE WHEN v_class = 'PERMANENT' THEN NULL ELSE v_now + make_interval(hours => v_hours) END;
  -- 4475: made of a story. The story is held until both are written, so one that was deleted, taken down or saved in between becomes no Highlight.
  IF v_payload ? 'source_story_id' THEN
    PERFORM 1 FROM public.stories s WHERE s.id = (v_payload->>'source_story_id')::uuid AND s.owner_id = v_actor
       AND s.state IN ('active', 'expired', 'saved') FOR UPDATE;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM public.stories s JOIN public.highlights h ON h.id = s.saved_to_highlight_id
         WHERE s.id = (v_payload->>'source_story_id')::uuid AND h.deleted_at IS NULL AND (h.expires_at IS NULL OR h.expires_at > v_now)) THEN
      INSERT INTO public.memory_command_audit (command_id, command_type, memory_id, highlight_id, actor_user_id, idempotency_key, outcome, reason)
      VALUES (v_cmd_id, v_type, NULL, NULL, v_actor, v_key, 'rejected', 'HIGHLIGHT_STORY_CHANGED');
      RETURN jsonb_build_object('ok', false, 'reason', 'HIGHLIGHT_STORY_CHANGED', 'contract_version', 1);
    END IF;
  END IF;
$new$),
      (8,'public.highlight_create_execute(jsonb)','the story is linked',
$old$  v_result := jsonb_build_object('id', v_id, 'created_event_id', v_created, 'published_event_id', v_published);
$old$,
$new$  v_result := jsonb_build_object('id', v_id, 'created_event_id', v_created, 'published_event_id', v_published);
  IF v_payload ? 'source_story_id' THEN -- 4475
    UPDATE public.stories SET saved_to_highlight_id = v_id, state = 'saved' WHERE id = (v_payload->>'source_story_id')::uuid;
    v_result := v_result || jsonb_build_object('linked', true);
  END IF;
$new$),
      (9,'public.memory_graph_kernel_execute(jsonb)','waits for the first',
$old$  SELECT * INTO v_receipt FROM public.memory_command_receipts
$old$,
$new$  -- 4475: the same tap twice at once. The second waits here and then finds the answer of the first, as in memory_kernel_execute.
  PERFORM pg_advisory_xact_lock(hashtextextended('memory-command:'||v_actor::text||':'||v_key,0));
  SELECT * INTO v_receipt FROM public.memory_command_receipts
$new$),
      (10,'public.memory_graph_kernel_execute(jsonb)','one copy of a photo',
$old$    SELECT coalesce(max(position), -1) + 1 INTO v_offset FROM public.memory_items WHERE memory_id = v_memory_id;
$old$,
$new$    -- 4475: the same photo of a post in several of them is kept once, the survivor's own first. If one copy was private, it is.
    WITH same AS (
      SELECT i.id, i.visibility, i.caption, first_value(i.id) OVER w AS kept, row_number() OVER w AS place
        FROM public.memory_items i WHERE i.memory_id = ANY (v_all) AND i.source_post_id IS NOT NULL
      WINDOW w AS (PARTITION BY i.source_post_id, i.media_url
                   ORDER BY coalesce(array_position(v_absorbed, i.memory_id), 0), i.position, i.created_at, i.id)
    ), kept AS (
      UPDATE public.memory_items k SET visibility = g.visibility, caption = coalesce(k.caption, g.caption)
        FROM (SELECT s.kept, max(s.visibility) AS visibility, (array_agg(s.caption ORDER BY s.place) FILTER (WHERE s.caption IS NOT NULL))[1] AS caption
                FROM same s GROUP BY s.kept HAVING count(*) > 1) g
       WHERE k.id = g.kept
    )
    DELETE FROM public.memory_items i USING same s WHERE i.id = s.id AND s.place > 1;
    SELECT coalesce(max(position), -1) + 1 INTO v_offset FROM public.memory_items WHERE memory_id = v_memory_id;
$new$),
      (11,'public.memory_graph_kernel_execute(jsonb)','the question goes along',
$old$    DELETE FROM public.memory_tags WHERE memory_id = ANY (v_absorbed);
$old$,
$new$    -- 4475: somebody who has not answered yet is still asked, once, about the Memory that stays. The delete below withdraws the other notices.
    UPDATE public.notifications n
       SET action_url = '/memory/' || v_memory_id::text,
           metadata = n.metadata || jsonb_build_object('memoryId', v_memory_id, 'memoryTitle', (SELECT m.title FROM public.memories m WHERE m.id = v_memory_id))
     WHERE n.id IN (
       SELECT DISTINCT ON (o.user_id) o.id
         FROM public.notifications o JOIN public.memory_tags t ON t.memory_id = v_memory_id AND t.tagged_user_id = o.user_id AND t.status = 'pending'
        WHERE o.event_type = 'trip.memory_tagged' AND o.dismissed_at IS NULL
          AND (o.metadata->>'memoryId' = ANY (v_absorbed::text[]) OR o.action_url = ANY (SELECT '/memory/' || a::text FROM unnest(v_absorbed) a))
          AND NOT EXISTS (SELECT 1 FROM public.notifications own WHERE own.user_id = o.user_id AND own.event_type = 'trip.memory_tagged'
                             AND own.dismissed_at IS NULL AND (own.metadata->>'memoryId' = v_memory_id::text OR own.action_url = '/memory/' || v_memory_id::text))
        ORDER BY o.user_id, o.created_at DESC, o.id);
    DELETE FROM public.memory_tags WHERE memory_id = ANY (v_absorbed);
$new$),
      (12,'public.memory_import_batches_step(uuid,uuid,integer,integer)','a corrected place',
$old$      IF current_memory IS NULL OR item.status = 'revoked' THEN
$old$,
$new$      -- 4475: one whose place was corrected is not brought in (memory_import_legacy_execute refuses it), and does not hold up the others.
      IF current_memory IS NULL OR item.status = 'revoked' OR EXISTS (SELECT 1 FROM public.memory_corrections c
           WHERE c.memory_id = item.memory_id AND c.field = 'place') THEN
$new$),
      (13,'public.guard_memory_tag_approval()','not across a block',
$old$  IF NOT public.memory_tag_approval_allowed(NEW.tagged_user_id) THEN
$old$,
$new$  -- 4475: nobody is named across a block, also not when the block comes at the same moment: friend_pair_blocked (4469) takes the same lock.
  -- The approval is left out without an error, so it reads like one of a tag that is not there.
  PERFORM pg_advisory_xact_lock(hashtextextended(least(m.owner_id,NEW.tagged_user_id)::text||greatest(m.owner_id,NEW.tagged_user_id)::text,4469))
     FROM public.memories m WHERE m.id = NEW.memory_id;
  IF EXISTS (SELECT 1 FROM public.memories m JOIN public.blocks b
               ON (b.blocker_id = m.owner_id AND b.blocked_id = NEW.tagged_user_id) OR (b.blocker_id = NEW.tagged_user_id AND b.blocked_id = m.owner_id)
              WHERE m.id = NEW.memory_id) THEN
    RETURN NULL;
  END IF;
  IF NOT public.memory_tag_approval_allowed(NEW.tagged_user_id) THEN
$new$)) v(n,f,name,old,new) ORDER BY n LOOP
    IF to_regprocedure(part.f) IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4475): % is not there',part.f; END IF;
    def := pg_get_functiondef(part.f::regprocedure);
    CONTINUE WHEN array_length(string_to_array(def,part.new),1)=2; -- run before
    IF array_length(string_to_array(def,part.old),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4475): % is not a text this file knows (%)',part.f,part.name;
    END IF;
    EXECUTE replace(def,part.old,part.new);
  END LOOP;
END
$parts$;

CREATE OR REPLACE FUNCTION public.insert_trip_memory_once(p_row jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  v_owner uuid := (p_row->>'owner_id')::uuid;
  v_trip  uuid := (p_row->>'trip_id')::uuid;
  v_row   public.memories%ROWTYPE;
BEGIN
  IF v_owner IS NULL OR v_trip IS NULL THEN RAISE EXCEPTION 'owner_id and trip_id are needed' USING ERRCODE = '22023'; END IF;
  -- The same lock as in memory_kernel_execute: one Memory of a whole trip for each owner.
  PERFORM pg_advisory_xact_lock(hashtextextended('trip-memory:'||v_owner::text||':'||v_trip::text,0));
  IF EXISTS (SELECT 1 FROM public.memories m WHERE m.owner_id = v_owner AND m.trip_id = v_trip AND m.state <> 'deleted') THEN
    RETURN jsonb_build_object('created', false);
  END IF;
  INSERT INTO public.memories (owner_id, title, caption, visibility, trip_id, starts_at, ends_at, state)
  VALUES (v_owner, p_row->>'title', p_row->>'caption', p_row->>'visibility', v_trip,
          (p_row->>'starts_at')::timestamptz, (p_row->>'ends_at')::timestamptz, p_row->>'state')
  RETURNING * INTO v_row;
  IF p_row->>'memory_type' IS NOT NULL THEN
    UPDATE public.memories SET memory_type = p_row->>'memory_type' WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  RETURN jsonb_build_object('created', true, 'memory', to_jsonb(v_row));
END
$fn$;
COMMENT ON FUNCTION public.insert_trip_memory_once(jsonb) IS
  '4475. Makes the Memory of a whole trip, one for each owner and trip: created false, and nothing written, when one is there.';
REVOKE ALL ON FUNCTION public.insert_trip_memory_once(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.insert_trip_memory_once(jsonb) TO service_role;

-- memory_item_source_ready() knows the exact text of memory_kernel_execute, and postcard_canonical_lifecycle_ready() that of
-- memory_item_source_ready(). Both are told the new one, as 4096 did. Every other text they know stays as it is.
DO $pins$
DECLARE kernel text; probe text; pinned text; before text; name text;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  kernel := md5(pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure));
  probe := pg_get_functiondef('public.memory_item_source_ready()'::regprocedure);
  pinned := substring(probe FROM '''public\.memory_kernel_execute\(jsonb\)'',''([0-9a-f]{32})''');
  IF pinned IS NULL THEN RAISE EXCEPTION '4475: memory_item_source_ready() does not name the Memory kernel as expected'; END IF;
  IF pinned <> kernel THEN
    before := md5(probe);
    EXECUTE replace(probe,pinned,kernel);
    probe := pg_get_functiondef('public.postcard_canonical_lifecycle_ready()'::regprocedure);
    IF position(before IN probe)=0 THEN RAISE EXCEPTION '4475: postcard_canonical_lifecycle_ready() does not name memory_item_source_ready() as expected'; END IF;
    EXECUTE replace(probe,before,md5(pg_get_functiondef('public.memory_item_source_ready()'::regprocedure)));
  END IF;
  FOREACH name IN ARRAY ARRAY['memory_item_source_ready','postcard_canonical_lifecycle_ready','memory_candidate_origin_ready','memory_field_edits_ready'] LOOP
    EXECUTE format('SELECT CASE WHEN public.%I() THEN ''t'' ELSE ''f'' END',name) INTO before;
    IF before<>'t' THEN RAISE EXCEPTION '4475: % is not ready afterwards',name; END IF;
  END LOOP;
END
$pins$;
COMMIT;
