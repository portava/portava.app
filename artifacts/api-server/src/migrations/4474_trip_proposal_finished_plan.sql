-- Accepting an older trip proposal changed a plan that was over: one to cancel a plan cancelled it after it was done, and
-- because section 3.3 draws no arrow out of cancelled nobody could put that right. One to move a plan moved a cancelled one,
-- and the answer said that the plan was moved.
--
-- ACCEPT_PROPOSAL in public.trip_kernel_execute now reads the status once the plan is locked. A plan that is done or
-- skipped, and for a move also one that is cancelled, is refused with TRIP_PLAN_INVALID_TRANSITION, as a direct change of
-- it is. The proposal stays pending and can be rejected. A proposal to cancel a plan that is cancelled already is accepted,
-- and the plan stays as it is.
--
-- Two passages of that branch change and nothing else, whatever other updates have done elsewhere in the function: each is
-- looked for by its own text, must be there exactly once, and anything else is refused. A second run changes nothing. No row
-- changes: a plan that was cancelled this way before stays cancelled, because nothing stored tells it from the others.
-- The earlier server works on with it: it knows this refusal already.
--
-- The people a plan is shared with. A request that names them can arrive again after its author has chosen others, and it
-- put the first ones back. public.trip_plan_item_audience_decided saves the people of one request as of the moment at which
-- that request changed the plan, which its receipt (or, without the kernel, the activity log) tells. With the plan locked it
-- leaves a newer choice, and a plan that is not shared this way any more, as they are. It also saves nothing when one of the
-- people has left or joined since: whoever comes back is chosen anew. The people of a newer choice can all be gone, so their
-- rows cannot tell of it: saving also notes "settled" on this request and on the older ones of this plan, in result_json of
-- the receipt or in metadata of the activity log, and a settled request saves nobody again. The trip is locked before the
-- plan, as the kernel does it. It checks and writes through 3727's function, which stays as it is and which the earlier
-- server goes on using; that server ignores the note. Rows that are there already keep their time.
-- Rollback: db/rollback/2026-12-28-4474-trip-proposal-finished-plan-rollback.sql takes both passages and the function back.
-- Applied nowhere.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  body text := pg_get_functiondef(to_regprocedure('public.trip_kernel_execute(jsonb)'));
  place text;
  -- what is there, and what comes instead
  passages constant text[][] := ARRAY[
    [$t$          BEGIN
            IF v_role = 'cancel_plan' THEN
$t$, $t$          -- 4474. The row is locked by now. A plan that is over is not cancelled or moved (section 3.3); the proposal stays open.
          SELECT status INTO v_status FROM public.trip_plan_items WHERE id = v_item_id;
          IF v_status IN ('done', 'skipped') OR (v_status = 'cancelled' AND v_role = 'move_plan') THEN
            RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PLAN_INVALID_TRANSITION',
              'from', v_status, 'to', CASE WHEN v_role = 'move_plan' THEN 'moved' ELSE 'cancelled' END, 'contract_version', 2);
          END IF;
          BEGIN
            IF v_role = 'cancel_plan' THEN
$t$],
    [$t$                 SET status = 'cancelled', version = version + 1, updated_at = now()
               WHERE id = v_item_id;
$t$, $t$                 SET status = 'cancelled', version = version + 1, updated_at = now()
               WHERE id = v_item_id AND status <> 'cancelled'; -- 4474: one that is cancelled already stays as it is
$t$]];
BEGIN
  IF body IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4474): there is no trip_kernel_execute'; END IF;
  IF strpos(body,passages[1][2])>0 AND strpos(body,passages[2][2])>0 THEN RETURN; END IF; -- it has run already
  IF strpos(body,'4474')>0 THEN RAISE EXCEPTION 'PRECONDITION FAILED (4474): a part of it is there, and not as this file writes it'; END IF;
  FOR i IN 1..2 LOOP
    place := passages[i][1];
    IF (length(body)-length(replace(body,place,'')))/length(place)<>1 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4474): passage % of trip_kernel_execute is not there once',i;
    END IF;
    body := replace(body,place,passages[i][2]);
  END LOOP;
  EXECUTE body;
END
$patch$;
DO $pre$
BEGIN
  IF to_regprocedure('public.trip_plan_item_audience_replace(uuid,uuid,uuid[])') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4474): trip_plan_item_audience_replace is missing; apply 3727 first';
  END IF;
  IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='trip_plan_item_audience_decided'
       AND (oidvectortypes(proargtypes)<>'uuid, uuid, uuid[], text' OR prosrc NOT LIKE '%-- 4474: %')) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4474): there is another trip_plan_item_audience_decided';
  END IF;
END
$pre$;
CREATE OR REPLACE FUNCTION public.trip_plan_item_audience_decided(p_item_id uuid, p_actor_id uuid, p_member_ids uuid[], p_idempotency_key text)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_catalog'
AS $fn$
DECLARE v_trip uuid; v_scope text; v_decided timestamptz; v_settled boolean;
BEGIN
  -- 4474: the plan is locked, so nobody chooses between the look and the write. The trip comes first, as in trip_kernel_execute.
  PERFORM FROM public.trips t WHERE t.id = (SELECT i.trip_id FROM public.trip_plan_items i WHERE i.id = p_item_id) FOR KEY SHARE;
  SELECT i.trip_id, i.privacy_scope INTO v_trip, v_scope FROM public.trip_plan_items i WHERE i.id = p_item_id FOR UPDATE;
  SELECT r.created_at, r.result_json ? 'settled' INTO v_decided, v_settled FROM public.trip_command_receipts r
   WHERE r.trip_id = v_trip AND r.idempotency_key = p_idempotency_key AND r.actor_user_id = p_actor_id;
  IF NOT FOUND THEN
    SELECT min(l.created_at), bool_or(l.metadata ? 'settled') INTO v_decided, v_settled FROM public.trip_activity_log l
     WHERE l.trip_id = v_trip AND l.actor_id = p_actor_id AND l.event_type = 'plan_item_updated'
       AND l.metadata->>'idempotency_key' = p_idempotency_key AND l.metadata->>'item_id' = p_item_id::text;
  END IF;
  IF v_decided IS NULL THEN
    RAISE EXCEPTION 'TRIP_PLAN_AUDIENCE_REQUEST_UNKNOWN' USING ERRCODE = 'P0002';
  END IF;
  IF v_scope IS DISTINCT FROM 'selected_participants'
     OR EXISTS (SELECT FROM public.trip_plan_item_audience a WHERE a.plan_item_id = p_item_id AND a.added_at >= v_decided) THEN
    RETURN 'newer'; -- or this request has saved its people already
  END IF;
  IF EXISTS (SELECT FROM public.trip_members m WHERE m.trip_id = v_trip AND m.user_id = ANY (p_member_ids)
              AND greatest(m.created_at, m.joined_at, m.updated_at) >= v_decided) THEN
    RETURN 'changed';
  END IF;
  IF v_settled THEN
    RETURN 'newer'; -- its people were saved, or a newer choice was, and none of those is left
  END IF;
  PERFORM public.trip_plan_item_audience_replace(p_item_id, p_actor_id, p_member_ids);
  -- As of the decision, not of now: a choice that was made after it and is saved later still counts as the newer one.
  DELETE FROM public.trip_plan_item_audience a WHERE a.plan_item_id = p_item_id;
  INSERT INTO public.trip_plan_item_audience (plan_item_id, trip_id, member_id, added_by, added_at)
  SELECT DISTINCT p_item_id, v_trip, u.m, p_actor_id, v_decided FROM unnest(p_member_ids) AS u(m);
  UPDATE public.trip_command_receipts r SET result_json = r.result_json || '{"settled": true}'
   WHERE r.trip_id = v_trip AND r.actor_user_id = p_actor_id AND r.created_at <= v_decided
     AND r.result_json->>'id' = p_item_id::text AND NOT r.result_json ? 'settled';
  UPDATE public.trip_activity_log l SET metadata = l.metadata || '{"settled": true}'
   WHERE l.trip_id = v_trip AND l.actor_id = p_actor_id AND l.created_at <= v_decided AND l.event_type = 'plan_item_updated'
     AND l.metadata->>'item_id' = p_item_id::text AND NOT l.metadata ? 'settled';
  RETURN 'saved';
END
$fn$;
COMMENT ON FUNCTION public.trip_plan_item_audience_decided(uuid, uuid, uuid[], text) IS
  'The people a plan''s author chose with the request of this key, saved as of that request (4474): saved, newer (a later choice or scope stands, or this request is settled, nothing written) or changed (one of them has left or joined since, nothing written). Checks as trip_plan_item_audience_replace. service_role only.';
REVOKE ALL ON FUNCTION public.trip_plan_item_audience_decided(uuid, uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trip_plan_item_audience_decided(uuid, uuid, uuid[], text) TO service_role;
DO $post$
DECLARE body text := (SELECT prosrc FROM pg_proc WHERE oid='public.trip_kernel_execute(jsonb)'::regprocedure);
BEGIN
  IF (length(body)-length(replace(body,'4474','')))/4<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4474): trip_kernel_execute was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.trip_kernel_execute(jsonb)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4474): only the server may run the Trips kernel';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.trip_plan_item_audience_decided(uuid,uuid,uuid[],text)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4474): only the server may save who a plan is shared with';
  END IF;
END
$post$;
COMMIT;
