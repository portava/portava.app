-- Rollback of artifacts/api-server/src/migrations/4474_trip_proposal_finished_plan.sql.
--
-- It takes the two passages of 4474 out of public.trip_kernel_execute and leaves everything else in it as it is, also what
-- other updates have changed before or after. The fault is back with it: accepting an older proposal cancels a plan that is
-- done, and moves one that is cancelled. It also takes public.trip_plan_item_audience_decided away. The server then saves the
-- people a plan is shared with through 3727's function again, and the people who are stored stay. Nothing is lost: what 4474
-- has stored of its own is the note "settled" on requests whose people were saved. It stays, because without it a request
-- that comes late could let somebody in again once 4474 is back, and nothing else reads it. Where 4474 is not there nothing
-- happens. It refuses when only a part of it is there, or its passages were changed later: undo that change first.
-- 4471 has to be taken back after this one, because its rollback knows only its own text. Afterwards 4474 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  body text := pg_get_functiondef(to_regprocedure('public.trip_kernel_execute(jsonb)'));
  place text;
  -- as 4474 has them: what was there, and what it wrote instead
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
  IF body IS NULL OR strpos(body,'4474')=0 THEN RETURN; END IF; -- it is not there
  FOR i IN 1..2 LOOP
    place := passages[i][2];
    IF (length(body)-length(replace(body,place,'')))/length(place)<>1 THEN
      RAISE EXCEPTION 'passage % of 4474 is not in trip_kernel_execute as it was written: undo what changed it later first',i;
    END IF;
    body := replace(body,place,passages[i][1]);
  END LOOP;
  IF strpos(body,'4474')>0 THEN RAISE EXCEPTION 'more of 4474 is in trip_kernel_execute than its two passages'; END IF;
  EXECUTE body;
END
$patch$;
DO $people$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.trip_plan_item_audience_decided(uuid,uuid,uuid[],text)'));
BEGIN
  IF installed IS NULL THEN RETURN; END IF; -- it is not there
  IF installed <> '5502abeb9777f2fe744b0bff03c38d45' THEN
    RAISE EXCEPTION 'trip_plan_item_audience_decided is not the text of 4474 (found %): undo what changed it later first', installed;
  END IF;
  DROP FUNCTION public.trip_plan_item_audience_decided(uuid, uuid, uuid[], text);
END
$people$;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4474_trip_proposal_finished_plan.sql';
  END IF;
END
$receipt$;
COMMIT;
