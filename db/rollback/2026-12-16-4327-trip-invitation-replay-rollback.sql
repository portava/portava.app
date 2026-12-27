BEGIN;
-- The 4328 rollback needs this function.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4328 before 4327'; END IF;
END $order$;
-- Refuse an in-flight membership writer. Keep writers paused between scripts.
LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
-- Drain keyed writers and restore the prior API before rollback. Preserve
-- the restricted scope rows for reapply and retain the original receipts.
DROP FUNCTION public.trip_invitation_response_once(jsonb,boolean);
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  guard text:=$guard$    -- 4327. Only trip_invitation_response_once may replay a scoped response.
    IF EXISTS (SELECT FROM public.trip_invitation_response_scope
                WHERE trip_id=v_trip_id AND key_hash=sha256(convert_to(v_key,'UTF8'))) THEN
      RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN','contract_version',2);
    END IF;
$guard$;
BEGIN
  IF length(body)-length(replace(body,guard,''))<>length(guard) THEN
    RAISE EXCEPTION '4327 rollback: unexpected kernel state';
  END IF;
  EXECUTE replace(body,guard,'');
END $patch$;
DELETE FROM public.schema_migration_ledger WHERE filename='4327_trip_invitation_replay.sql';
COMMIT;
