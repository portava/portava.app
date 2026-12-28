-- Rollback of artifacts/api-server/src/migrations/4471_trip_proposal_expiry.sql.
--
-- It takes the two added passages out of public.trip_kernel_execute, which is then exactly the text that 4440 left. With
-- that the fault is back: a proposal whose time is over takes votes and can be accepted. While trip_kernel_enabled is off
-- nobody can answer a proposal, so switch it off first or keep the time short.
-- Nothing is lost: 4471 stores nothing. It refuses when the function is not the text of 4471, for example because a later
-- migration changed it: undo that one first. Afterwards 4471 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_kernel_execute(jsonb)'));
  body text;
  added constant text := $t$        -- 4471. A proposal is open until expires_at. The row is locked by now, so the clock is that of the answer.
        IF EXISTS (SELECT 1 FROM public.trip_proposals WHERE id = v_proposal_id AND expires_at <= clock_timestamp()) THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PROPOSAL_NOT_PENDING',
            'status', 'expired', 'detail', 'expired', 'contract_version', 2);
        END IF;
$t$;
BEGIN
  IF installed='10e8ccc37e3ca0fd2748f5d1e16f8c11' THEN RAISE EXCEPTION '4471 is not installed'; END IF;
  IF installed IS DISTINCT FROM 'dafba875fdaee757e9b22ee2a98b85dc' THEN
    RAISE EXCEPTION 'trip_kernel_execute is not the text of 4471 (found %): undo what changed it later first',coalesce(installed,'none');
  END IF;
  body := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  EXECUTE replace(body,added,'');
END
$patch$;
DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4471_trip_proposal_expiry.sql';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_kernel_execute(jsonb)'::regprocedure)<>'10e8ccc37e3ca0fd2748f5d1e16f8c11' THEN
    RAISE EXCEPTION 'the rollback of 4471 did not put the earlier text back';
  END IF;
END
$post$;
COMMIT;
