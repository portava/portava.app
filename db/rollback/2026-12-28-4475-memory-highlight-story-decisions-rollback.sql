-- Rollback of artifacts/api-server/src/migrations/4475_memory_highlight_story_decisions.sql.
--
-- The server may run on. The faults come back with this: a deleted Memory is answered instead of made again, two devices can
-- make two Memories of one trip, an approval that comes too late brings a person back, the same tap twice at once can fail,
-- a story that is taken down while it is being saved is a Highlight for a moment, Memories with the same photo of a post
-- cannot be merged, an import stops at a corrected place, and an approval that a block overtakes still goes through.
-- Only the passages of 4475 are put back, each where it occurs exactly once; what another update changed in the same
-- functions stays. It refuses when a passage is no longer the text of 4475: undo what changed it later first.
-- No row was changed, so none is changed back. Afterwards 4475 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $parts$
DECLARE part record; def text;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  IF to_regprocedure('public.insert_trip_memory_once(jsonb)') IS NULL THEN RAISE EXCEPTION '4475 is not installed'; END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.insert_trip_memory_once(jsonb)')) <> 'a842b795e61f7be566c7d47b5cdaf983' THEN
    RAISE EXCEPTION 'insert_trip_memory_once is not the text of 4475: undo what changed it later first';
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
$new$)) v(n,f,name,old,new) ORDER BY n DESC LOOP
    def := pg_get_functiondef(part.f::regprocedure);
    IF array_length(string_to_array(def,part.new),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION '% no longer has the text of 4475 (%): undo what changed it later first',part.f,part.name;
    END IF;
    EXECUTE replace(def,part.new,part.old);
  END LOOP;
END
$parts$;
DROP FUNCTION public.insert_trip_memory_once(jsonb);

-- memory_item_source_ready() knows the exact text of memory_kernel_execute, and postcard_canonical_lifecycle_ready() that of
-- memory_item_source_ready(). Both are told the new one, as 4096 did. Every other text they know stays as it is.
DO $pins$
DECLARE kernel text; probe text; pinned text; before text; name text;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  kernel := md5(pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure));
  probe := pg_get_functiondef('public.memory_item_source_ready()'::regprocedure);
  pinned := substring(probe FROM '''public\.memory_kernel_execute\(jsonb\)'',''([0-9a-f]{32})''');
  IF pinned IS NULL THEN RAISE EXCEPTION 'the rollback of 4475: memory_item_source_ready() does not name the Memory kernel as expected'; END IF;
  IF pinned <> kernel THEN
    before := md5(probe);
    EXECUTE replace(probe,pinned,kernel);
    probe := pg_get_functiondef('public.postcard_canonical_lifecycle_ready()'::regprocedure);
    IF position(before IN probe)=0 THEN RAISE EXCEPTION 'the rollback of 4475: postcard_canonical_lifecycle_ready() does not name memory_item_source_ready() as expected'; END IF;
    EXECUTE replace(probe,before,md5(pg_get_functiondef('public.memory_item_source_ready()'::regprocedure)));
  END IF;
  FOREACH name IN ARRAY ARRAY['memory_item_source_ready','postcard_canonical_lifecycle_ready','memory_candidate_origin_ready','memory_field_edits_ready'] LOOP
    EXECUTE format('SELECT CASE WHEN public.%I() THEN ''t'' ELSE ''f'' END',name) INTO before;
    IF before<>'t' THEN RAISE EXCEPTION 'the rollback of 4475: % is not ready afterwards',name; END IF;
  END LOOP;
END
$pins$;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4475_memory_highlight_story_decisions.sql';
  END IF;
END
$post$;
COMMIT;
