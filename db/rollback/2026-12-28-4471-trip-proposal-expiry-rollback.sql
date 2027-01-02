-- Rollback of artifacts/api-server/src/migrations/4471_trip_proposal_expiry.sql.
--
-- It takes the two added passages out of public.trip_kernel_execute, which is then exactly the text that 4440 left. 4417 and
-- 4421 changed other passages of it. Where one of them or both were taken back first, it stays without theirs. The
-- fault is back with it: a proposal whose time is over takes votes and can be accepted. While trip_kernel_enabled is off
-- nobody can answer a proposal, so switch it off first or keep the time short.
-- Nothing is lost: 4471 stores nothing. It refuses when the function is not the text of 4471, for example because a later
-- migration changed it: undo that one first. Afterwards 4471 can be applied again, after 4417 and 4421 if those are off.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  installed text := (SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure('public.trip_kernel_execute(jsonb)'));
  bare text;
  -- As 4440 left it, and the same without what 4417 changed, without what 4421 changed, and without both.
  earlier constant text[] := ARRAY['10e8ccc37e3ca0fd2748f5d1e16f8c11','bccfd095733993edf7b22dfffe2908cc',
    'eaf830c4ccbd1fd6c95fd81bccb2806e','4071cb5477186fba794e755733abb521'];
  added constant text := $t$        -- 4471. A proposal is open until expires_at. The row is locked by now, so the clock is that of the answer.
        IF EXISTS (SELECT 1 FROM public.trip_proposals WHERE id = v_proposal_id AND expires_at <= clock_timestamp()) THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'TRIP_PROPOSAL_NOT_PENDING',
            'status', 'expired', 'detail', 'expired', 'contract_version', 2);
        END IF;
$t$;
BEGIN
  IF md5(installed)=ANY(earlier) THEN RAISE EXCEPTION '4471 is not installed'; END IF;
  bare := replace(installed,added,'');
  IF installed IS NULL OR length(installed)-length(bare)<>2*length(added) OR md5(bare)<>ALL(earlier) THEN
    RAISE EXCEPTION 'trip_kernel_execute is not the text of 4471 (found %): undo what changed it later first',coalesce(md5(installed),'none');
  END IF;
  EXECUTE replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure),added,'');
  IF (SELECT prosrc FROM pg_proc WHERE oid='public.trip_kernel_execute(jsonb)'::regprocedure)<>bare THEN
    RAISE EXCEPTION 'the rollback of 4471 did not put the earlier text back';
  END IF;
END
$patch$;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4471_trip_proposal_expiry.sql';
  END IF;
END
$receipt$;
COMMIT;
