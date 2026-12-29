-- Rollback of artifacts/api-server/src/migrations/4487_invite_places_freed.sql.
--
-- It puts the text of 0111 back. The fault is back with it: the job fails when it finds a place that was taken without joining,
-- and frees none. Places that were freed stay free. The server may run on.
-- It refuses when the function is not the text of 4487: a later migration changed it, undo that one first.
-- Afterwards 4487 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.reconcile_invite_link_slots(integer)'));
BEGIN
  IF installed='acf7d2ea31a9aadf7d52f3fe6e0f2aca' THEN RAISE EXCEPTION '4487 is not installed'; END IF;
  IF installed IS DISTINCT FROM '97d122798808904365b6854a43a7f075' THEN
    RAISE EXCEPTION 'reconcile_invite_link_slots is not the text of 4487 (found %): undo what changed it later first',coalesce(installed,'none');
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.reconcile_invite_link_slots(
  min_age_minutes integer DEFAULT 5
)
RETURNS TABLE (
  link_id    uuid,
  user_id    uuid,
  claimed_at timestamptz,
  trip_id    uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row RECORD;
BEGIN
  FOR v_row IN
    SELECT
      a.link_id,
      a.user_id,
      a.claimed_at,
      til.trip_id
    FROM trip_invite_link_attempts a
    JOIN trip_invite_links til ON til.id = a.link_id
    WHERE a.claimed_at < now() - (min_age_minutes || ' minutes')::interval
      AND NOT EXISTS (
        SELECT 1
        FROM trip_members tm
        WHERE tm.trip_id = til.trip_id
          AND tm.user_id = a.user_id
      )
    FOR UPDATE OF a SKIP LOCKED
  LOOP
    -- Decrement use_count for this specific link (one decrement per stranded slot)
    UPDATE trip_invite_links
    SET use_count = GREATEST(0, use_count - 1)
    WHERE id = v_row.link_id;

    -- Remove the orphaned attempt row so retries no longer skip the slot guard
    DELETE FROM trip_invite_link_attempts
    WHERE link_id = v_row.link_id
      AND user_id = v_row.user_id;

    -- Yield this fixed slot to the caller
    link_id    := v_row.link_id;
    user_id    := v_row.user_id;
    claimed_at := v_row.claimed_at;
    trip_id    := v_row.trip_id;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_invite_link_slots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_invite_link_slots(integer) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.reconcile_invite_link_slots(integer)'::regprocedure)<>'acf7d2ea31a9aadf7d52f3fe6e0f2aca' THEN
    RAISE EXCEPTION 'the rollback of 4487 failed: reconcile_invite_link_slots was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.reconcile_invite_link_slots(integer)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role','public.reconcile_invite_link_slots(integer)','EXECUTE') THEN
    RAISE EXCEPTION 'the rollback of 4487 failed: the server, and only the server, may run the function';
  END IF;
END
$post$;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4487_invite_places_freed.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
