-- When location was last switched off, and when the stored position was asked for, get columns of their own. Tested by src/test/db/overtakenDecisions.db.test.ts.
-- Applied nowhere.
--
-- A position that was asked for before location was switched off is not stored. The server took updated_at for the time of
-- the switch-off, but every save moves that one: a city that is picked on another phone, too. So a position that was asked
-- for after the switch-off counted as asked for before it and was dropped, and the person looked switched off for others.
-- updated_at cannot simply stay as it is on such a save: lists show it as the age of the city.
-- The other way round, a switch-off that was stored slowly removed a position that was asked for after it.
--
-- user_location_state.location_off_at  the last time this person switched location off, or null. It stays when location is
--   switched on again: a position from before the switch-off is refused then as well.
-- user_location_state.position_asked_at  when the stored position was asked for. Null: there is none, or nobody knows, and
--   then any switch-off removes it.
-- note_location_off()                  the trigger that keeps them. The time of the switch-off never goes back, whatever
--   order the requests arrive in. A server that does not know the columns gets the time of its own write for it, which is
--   never too early, and no time for its position.
--
-- Rows: where location is switched off now, the column gets updated_at, the latest time that it can have been.
-- The earlier server works on with it. A server that knows the columns goes by updated_at where this file is not installed.
-- Safe to run again. Rollback: db/rollback/2026-12-29-4501-location-off-time-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT string_agg(v.c,', ' ORDER BY v.c) INTO installed FROM (VALUES
      ('lat','double precision'),('lng','double precision'),('last_known_at','timestamp with time zone'),('permission_status','text'),('updated_at','timestamp with time zone')) v(c,kind)
    WHERE NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.user_location_state') AND attname=v.c
      AND NOT attisdropped AND format_type(atttypid,atttypmod)=v.kind);
  IF installed IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4501): user_location_state has other columns than this file knows (%)',installed; END IF;
  -- Nothing is replaced that is not the text of this file.
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='note_location_off';
  IF installed<>'fa6070917cb948cf5c1ea09ab3b33cd9' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4501): note_location_off is not a text this file knows (found %)',installed;
  END IF;
  SELECT string_agg(attname||' '||format_type(atttypid,atttypmod),', ') INTO installed FROM pg_attribute
   WHERE attrelid='public.user_location_state'::regclass AND attname IN ('location_off_at','position_asked_at') AND NOT attisdropped
     AND format_type(atttypid,atttypmod)<>'timestamp with time zone';
  IF installed IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4501): there is another column of that name (found %)',installed; END IF;
END
$guard$;

ALTER TABLE public.user_location_state ADD COLUMN IF NOT EXISTS location_off_at timestamptz, ADD COLUMN IF NOT EXISTS position_asked_at timestamptz;
COMMENT ON COLUMN public.user_location_state.location_off_at IS
  'The last time this person switched location off. A position that was asked for before it is not stored (4501).';
COMMENT ON COLUMN public.user_location_state.position_asked_at IS
  'When the stored position was asked for, null when that is not known. A switch-off from before it leaves the position (4501).';
UPDATE public.user_location_state SET location_off_at=updated_at
 WHERE location_off_at IS NULL AND lat IS NULL AND permission_status IN ('denied','unavailable');

CREATE OR REPLACE FUNCTION public.note_location_off()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE known timestamptz;
BEGIN
  IF TG_OP='UPDATE' THEN
    known:=OLD.location_off_at;
    -- Another position without a time of its own does not get that of the one before it.
    IF NEW.position_asked_at IS NOT DISTINCT FROM OLD.position_asked_at
       AND (NEW.lat,NEW.lng,NEW.last_known_at) IS DISTINCT FROM (OLD.lat,OLD.lng,OLD.last_known_at) THEN NEW.position_asked_at:=NULL; END IF;
  END IF;
  IF NEW.lat IS NULL THEN
    NEW.position_asked_at:=NULL;
    -- A server that names the time writes it into the column. One that does not know the column gets the time of its write.
    IF NEW.permission_status IN ('denied','unavailable') AND NEW.location_off_at IS NOT DISTINCT FROM known THEN NEW.location_off_at:=NEW.updated_at; END IF;
  END IF;
  NEW.location_off_at:=greatest(known,NEW.location_off_at);
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION public.note_location_off() IS
  'Keeps user_location_state.location_off_at, the time of the last switch-off, which never goes back, and position_asked_at.';
REVOKE ALL ON FUNCTION public.note_location_off() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.note_location_off() TO service_role;

-- Only a save that names the permission or the position can be a switch-off. One that picks a city names neither.
CREATE OR REPLACE TRIGGER note_location_off BEFORE INSERT OR UPDATE OF permission_status,lat,location_off_at ON public.user_location_state
  FOR EACH ROW EXECUTE FUNCTION public.note_location_off();

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.note_location_off()'::regprocedure)<>'fa6070917cb948cf5c1ea09ab3b33cd9' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4501): the function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.note_location_off()'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4501): the server, and only the server, may run the function';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.user_location_state'::regclass AND tgname='note_location_off'
       AND tgfoid='public.note_location_off()'::regprocedure AND tgenabled='O') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4501): the trigger is missing';
  END IF;
  IF EXISTS (SELECT FROM public.user_location_state WHERE location_off_at IS NULL AND lat IS NULL AND permission_status IN ('denied','unavailable')) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4501): a switch-off is without its time';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
