-- Drain mixed registration, dispatch and host admission first. Keep them stopped
-- until both owners are ready. Restoring 4332 also restores the known 22P02.
-- Never rewrite pending work or undo later changes to the native reader.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $restore$
DECLARE
  reader oid := 'public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader)
     IS DISTINCT FROM '95c2e0f2041c092285c1cd2af26e1e4f12c7c8f0f34836be20448c077a356bc1' THEN
    RAISE EXCEPTION 'Cannot roll back 4353 over a different native reader';
  END IF;
  EXECUTE replace(pg_get_functiondef(reader), $new$b.payment_status::text IN ('unpaid'$new$,
                                             $old$b.payment_status IN ('unpaid'$old$);
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader)
     IS DISTINCT FROM '76c0ea8028ef10ee064d3bdcaac35fecb4fee5960d9256039cd9a5071b75493e' THEN
    RAISE EXCEPTION 'Unexpected native reader after 4353 rollback';
  END IF;
END $restore$;
DELETE FROM public.schema_migration_ledger WHERE filename='4353_trail_mixed_native_payment_status_text.sql';
COMMIT;
