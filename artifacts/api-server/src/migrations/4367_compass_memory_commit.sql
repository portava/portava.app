-- Commit a prepared Compass preference and its reviewed changes in one transaction.
-- The caller has already scrubbed the text and interpreted the statement.
BEGIN;

CREATE OR REPLACE FUNCTION public.compass_commit_memory(
  p_actor uuid, p_member_since timestamptz, p_item jsonb,
  p_duplicate uuid, p_changes jsonb, p_long_term_cap integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  desired public.compass_memories%ROWTYPE;
  saved public.compass_memories%ROWTYPE;
  reviewed integer;
BEGIN
  desired := jsonb_populate_record(NULL::public.compass_memories, p_item);
  IF p_actor IS NULL OR desired.scope IS NULL OR desired.scope NOT IN ('session','long_term','trip','circle')
     OR (desired.scope='circle') IS DISTINCT FROM (desired.circle_owner_id IS NOT NULL)
     OR nullif(btrim(desired.content),'') IS NULL OR length(desired.content)>280
     OR desired.confidence IS NULL OR NOT (desired.confidence BETWEEN 0 AND 1)
     OR p_long_term_cap IS NULL OR p_long_term_cap NOT BETWEEN 1 AND 200
     OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes)>200 THEN
    RAISE EXCEPTION 'Invalid Compass memory command' USING ERRCODE='22023';
  END IF;

  -- friends.ts writes the directed edge on acceptance and renews created_at on
  -- rejoin. A withdrawal that got here first must finish before we decide.
  IF desired.scope='circle' AND desired.circle_owner_id<>p_actor THEN
    PERFORM FROM public.circle_memberships
      WHERE user_id=desired.circle_owner_id AND other_id=p_actor AND created_at=p_member_since
      FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('state','membership_changed'); END IF;
  END IF;

  -- There may be no existing row to lock. Serialize first inserts as well as
  -- retries and cap decisions. No model or network calls occur under this lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('compass-memory:' || p_actor::text || ':' || desired.scope,0));
  SELECT m.* INTO saved FROM public.compass_memories m
    WHERE m.user_id=p_actor AND m.scope=desired.scope
      AND m.circle_owner_id IS NOT DISTINCT FROM desired.circle_owner_id
      AND m.trip_id IS NOT DISTINCT FROM desired.trip_id
      AND m.conversation_id IS NOT DISTINCT FROM desired.conversation_id
      AND m.content=desired.content
    ORDER BY m.updated_at DESC,m.id LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('state','existing','memory',to_jsonb(saved));
  END IF;
  IF p_duplicate IS NOT NULL THEN RETURN jsonb_build_object('state','changed'); END IF;

  -- Verify every affected row before the first mutation. A stale model answer
  -- cannot supersede a fresh edit or a preference belonging to another context.
  PERFORM FROM public.compass_memories m
    JOIN jsonb_to_recordset(p_changes) AS c(id uuid,updated_at timestamptz,next_confidence real)
      ON m.id=c.id AND m.updated_at=c.updated_at
    WHERE m.user_id=p_actor AND m.scope=desired.scope AND m.category=desired.category
      AND m.circle_owner_id IS NOT DISTINCT FROM desired.circle_owner_id
      AND m.trip_id IS NOT DISTINCT FROM desired.trip_id
      AND m.conversation_id IS NOT DISTINCT FROM desired.conversation_id
      AND ((c.next_confidence IS NULL AND desired.confidence>=m.confidence)
        OR (c.next_confidence>=0 AND c.next_confidence<m.confidence AND desired.confidence<m.confidence))
    ORDER BY m.id FOR UPDATE OF m;
  GET DIAGNOSTICS reviewed = ROW_COUNT;
  IF reviewed<>jsonb_array_length(p_changes)
     OR reviewed<>(SELECT count(DISTINCT c.id) FROM jsonb_to_recordset(p_changes) AS c(id uuid)) THEN
    RETURN jsonb_build_object('state','changed');
  END IF;

  DELETE FROM public.compass_memories m
    USING jsonb_to_recordset(p_changes) AS c(id uuid,next_confidence real)
    WHERE m.id=c.id AND m.user_id=p_actor AND c.next_confidence IS NULL;
  UPDATE public.compass_memories m SET confidence=c.next_confidence,
    updated_at=greatest(clock_timestamp(),m.updated_at+interval '1 microsecond')
    FROM jsonb_to_recordset(p_changes) AS c(id uuid,next_confidence real)
    WHERE m.id=c.id AND m.user_id=p_actor AND c.next_confidence IS NOT NULL;

  IF desired.scope='long_term' AND EXISTS (
    SELECT FROM public.compass_memories WHERE user_id=p_actor AND scope='long_term'
    OFFSET (p_long_term_cap-1)
  ) THEN
    -- An edit may still own yesterday's oldest row. Acquire locks first, then
    -- rank in a fresh statement so that a newly completed edit keeps its place.
    PERFORM FROM public.compass_memories WHERE user_id=p_actor AND scope='long_term'
      ORDER BY id FOR UPDATE;
    DELETE FROM public.compass_memories m WHERE m.user_id=p_actor AND m.id IN (
      SELECT prior.id FROM public.compass_memories prior
      WHERE prior.user_id=p_actor AND prior.scope='long_term'
      ORDER BY prior.updated_at DESC,prior.id OFFSET (p_long_term_cap-1)
    );
  END IF;
  INSERT INTO public.compass_memories AS m
    (user_id,scope,circle_owner_id,trip_id,conversation_id,category,content,source,confidence)
  VALUES (p_actor,desired.scope,desired.circle_owner_id,desired.trip_id,desired.conversation_id,
    desired.category,desired.content,desired.source,desired.confidence)
  RETURNING m.* INTO STRICT saved;
  RETURN jsonb_build_object('state','created','memory',to_jsonb(saved));
END
$function$;

REVOKE ALL ON FUNCTION public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)
  TO service_role;

COMMIT;
