-- Three decisions that only the database can hold. Tested by src/test/db/momentsGemsMediaDecisions.db.test.ts. Applied nowhere.
--
-- 1  Shared Moments. An archived Moment still let people join and took contributions, when the archiving came in between
--    the server's look and its write. A trigger on both tables now locks the Moment and refuses with
--    'shared_moment_closed': somebody new (invited, asking to join, accepted), and something new (a contribution, or other
--    words for one). Saying no, leaving, taking back and the owner's yes to what was added before stay possible.
--
-- 2  Archived posts. retire_withdrawn_postcard_assets() withdrew the photos of every post that is not active, so archiving
--    a post took its photos away for good, from its author too. It now does so for a post that is deleted, or whose draft
--    was discarded. Who may see the photos of an archived post is decided when they are read: its author only.
--    guard_postcard_canonical_asset() let the media record of a photo change only while its post is active, because no other
--    post had a record left. It now lets it change while the post exists: a moderator can still take the photo down, and a
--    photo that was being finished is finished. A new record is still taken for an active post only.
--    It also refused every change while the owner's account was not active, so a reported photo outlived the moderator when
--    its owner closed the account. The moderation status may now be lowered then (to 'limited', 'rejected' or 'removed',
--    never from 'rejected' back to 'limited'). Raising it waits until the account is active again, and the file, its owner
--    and its processing status stay as they are. A record that is limited or rejected already may be written again otherwise.
--    guard_composer_media_asset_write() refused in the same way for the photos and videos that the app's own composer sends,
--    and for recordings with a capture stamp. It follows the same rule now. Those records stay at 'processing' where no automatic
--    check is set up, and are shown like that, so from there 'limited' lowers them too.
--
-- 3  Abandoned uploads. withdraw_postcard_media() refused the clean-up as soon as a media record existed. That record is
--    written before the cleaned copy is stored, so a photo whose copy failed kept its original file with the place it was
--    taken at. A record that never got past that first step no longer holds the clean-up back once it is as old as an
--    abandoned upload; a younger one still does (its owner may be finishing it right now), and so does any other.
--
-- postcard_canonical_lifecycle_ready() knows the first three of these four functions by their fingerprint. The fingerprints are
-- renewed here in the same transaction; nothing else in it changes, and it answers afterwards as it did before. The composer's
-- guard is not among them, so this file names the text that it changes itself.
--
-- Rows: none is changed. People and contributions that came into an archived Moment stay. Photos that were withdrawn by an
-- archiving stay withdrawn: the record does not tell them from photos that their owner deleted, and what a person deleted
-- must not come back by itself.
-- The earlier server works on with it: what comes too late for an archived Moment fails there instead of being stored.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4481-moments-and-photo-sources-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure('public.shared_moment_still_open()');
  IF installed IS NOT NULL AND installed<>'2d750da00719aa7c2c7afe235c40fef1' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4481): public.shared_moment_still_open() is not a text this file knows (found %)',installed;
  END IF;
END
$guard$;

-- ── 1. Nobody and nothing new in an archived Moment ──────────────────────────
CREATE OR REPLACE FUNCTION public.shared_moment_still_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='shared_moment_memberships' THEN
    IF NEW.status NOT IN ('invited','requested','accepted') THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN IF NEW.status=OLD.status THEN RETURN NEW; END IF; END IF;
  ELSE
    IF NEW.status<>'pending' THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
      IF NEW.status=OLD.status AND (NEW.caption IS NULL OR NEW.caption IS NOT DISTINCT FROM OLD.caption) THEN RETURN NEW; END IF;
    END IF;
  END IF;
  -- Waits for an archiving that is under way, and then sees it. One that starts now waits for this row.
  PERFORM 1 FROM public.shared_moments WHERE id=NEW.moment_id AND status='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'shared_moment_closed' USING ERRCODE='P0001',DETAIL='the moment is archived or gone';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.shared_moment_still_open() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS shared_moment_memberships_open_guard ON public.shared_moment_memberships;
CREATE TRIGGER shared_moment_memberships_open_guard BEFORE INSERT OR UPDATE OF status ON public.shared_moment_memberships
  FOR EACH ROW EXECUTE FUNCTION public.shared_moment_still_open();
DROP TRIGGER IF EXISTS shared_moment_contributions_open_guard ON public.shared_moment_contributions;
CREATE TRIGGER shared_moment_contributions_open_guard BEFORE INSERT OR UPDATE OF status,caption ON public.shared_moment_contributions
  FOR EACH ROW EXECUTE FUNCTION public.shared_moment_still_open();

-- ── 2 and 3. One condition in each of three functions, two in the postcard guard, and their fingerprints
DO $sources$
DECLARE part record; was text; now_text text; ready text; before boolean;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  before := public.postcard_canonical_lifecycle_ready();
  FOR part IN SELECT * FROM (VALUES
      ('public.retire_withdrawn_postcard_assets()',NULL,
       $a$IF NEW.status='active' AND NEW.deleted_at IS NULL AND$a$,
       $b$IF NEW.status IS DISTINCT FROM 'deleted' AND NEW.deleted_at IS NULL AND$b$),
      ('public.withdraw_postcard_media(uuid,uuid,uuid,text,timestamptz,text,uuid)',NULL,
       $a$AND a.storage_path=source.storage_path) THEN RETURN false$a$,
       $b$AND a.storage_path=source.storage_path AND (coalesce(a.recovery_snapshot->>'processing_status',a.processing_status)<>'uploaded' OR a.created_at>=p_before)) THEN RETURN false$b$),
      ('public.guard_postcard_canonical_asset()',NULL,
       $a$AND p.status='active' AND p.deleted_at IS NULL$a$,
       $b$AND (p.status='active' OR (TG_OP='UPDATE' AND p.status IS DISTINCT FROM 'deleted')) AND p.deleted_at IS NULL$b$),
      ('public.guard_postcard_canonical_asset()',NULL,
       $a$NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=NEW.owner_user_id AND account_status='active') THEN$a$,
       $b$NOT (EXISTS(SELECT 1 FROM public.profiles WHERE id=NEW.owner_user_id AND account_status='active') OR (TG_OP='UPDATE' AND NEW.processing_status=OLD.processing_status
       AND (NEW.moderation_status IN ('rejected','removed') OR (NEW.moderation_status='limited' AND OLD.moderation_status IN ('active','limited'))))) THEN$b$),
      ('public.guard_composer_media_asset_write()','c6fce821120f6041dc6fa8b1138a62d8',
       $a$IF NOT FOUND THEN RAISE EXCEPTION 'draft_upload_unavailable'; END IF;$a$,
       $b$IF NOT FOUND THEN
    IF TG_OP='UPDATE' AND OLD.deleted_at IS NULL AND NEW.processing_status=OLD.processing_status
       AND (NEW.storage_bucket,NEW.storage_path,NEW.owner_user_id) IS NOT DISTINCT FROM (OLD.storage_bucket,OLD.storage_path,OLD.owner_user_id)
       AND OLD.moderation_status NOT IN ('removed','owner_deleted')
       AND (NEW.moderation_status IN ('rejected','removed') OR (NEW.moderation_status='limited' AND OLD.moderation_status IN ('processing','active','limited'))) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'draft_upload_unavailable';
  END IF;$b$)) v(name,known,old_part,new_part) LOOP
    IF to_regprocedure(part.name) IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4481): % is missing',part.name; END IF;
    was := pg_get_functiondef(to_regprocedure(part.name));
    IF length(was)-length(replace(was,part.new_part,''))=length(part.new_part) AND position(part.old_part IN was)=0 THEN CONTINUE; END IF; -- run before
    IF length(was)-length(replace(was,part.old_part,''))<>length(part.old_part) OR position(part.new_part IN was)>0 OR md5(was)<>part.known THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4481): % is not a text this file knows (found %)',part.name,md5(was);
    END IF;
    ready := pg_get_functiondef('public.postcard_canonical_lifecycle_ready()'::regprocedure);
    IF part.known IS NULL AND length(ready)-length(replace(ready,md5(was),''))<>32 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4481): the readiness check does not know % as it is (found %)',part.name,md5(was);
    END IF;
    EXECUTE replace(was,part.old_part,part.new_part);
    now_text := pg_get_functiondef(to_regprocedure(part.name));
    EXECUTE replace(ready,md5(was),md5(now_text));
  END LOOP;
  IF public.postcard_canonical_lifecycle_ready() IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4481): the photo life cycle was ready=% and is not any more',before;
  END IF;
END
$sources$;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.shared_moment_still_open()'::regprocedure)<>'2d750da00719aa7c2c7afe235c40fef1' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4481): shared_moment_still_open() was not written as expected';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgfoid='public.shared_moment_still_open()'::regprocedure AND (tgrelid,tgname) IN
       (('public.shared_moment_memberships'::regclass,'shared_moment_memberships_open_guard'),('public.shared_moment_contributions'::regclass,'shared_moment_contributions_open_guard')))<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4481): a guard of an archived moment is not there';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.shared_moment_still_open()'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4481): nobody else may run this function';
  END IF;
END
$post$;
COMMIT;
