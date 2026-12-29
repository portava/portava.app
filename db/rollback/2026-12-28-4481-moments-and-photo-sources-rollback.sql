-- Rollback of artifacts/api-server/src/migrations/4481_moments_and_photo_sources.sql.
--
-- The server may run on: it still looks whether a Moment is archived before it writes. The faults come back with this:
-- somebody can join a Moment, or add to it, at the very moment it is archived; archiving a post withdraws its photos for
-- good; an abandoned photo whose cleaned copy was never stored keeps its original file; and a reported photo cannot be taken
-- down by itself while its owner's account is not active. Only the five conditions of 4481 and their fingerprints are turned
-- back, so what a later migration changed elsewhere in these functions stays.
-- It refuses when a function no longer has the part of 4481.
--
-- Not undone: nothing was stored by 4481. A photo that was cleaned up meanwhile is gone. Afterwards 4481 can be applied again.
-- The photos of posts that were archived while 4481 was in place keep their media record. Until 4481 is back, a reported
-- photo of such a post can be taken down only while its post and its owner's account are active, or together with the whole post.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure('public.shared_moment_still_open()');
  IF installed IS NULL THEN RAISE EXCEPTION '4481 is not installed'; END IF;
  IF installed<>'2d750da00719aa7c2c7afe235c40fef1' THEN
    RAISE EXCEPTION 'public.shared_moment_still_open() is not the text of 4481 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;
DROP TRIGGER shared_moment_memberships_open_guard ON public.shared_moment_memberships;
DROP TRIGGER shared_moment_contributions_open_guard ON public.shared_moment_contributions;
DROP FUNCTION public.shared_moment_still_open();

DO $sources$
DECLARE part record; was text; now_text text; ready text; before boolean;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  before := public.postcard_canonical_lifecycle_ready();
  FOR part IN SELECT * FROM (VALUES
      ('public.retire_withdrawn_postcard_assets()',true,
       $a$IF NEW.status='active' AND NEW.deleted_at IS NULL AND$a$,
       $b$IF NEW.status IS DISTINCT FROM 'deleted' AND NEW.deleted_at IS NULL AND$b$),
      ('public.withdraw_postcard_media(uuid,uuid,uuid,text,timestamptz,text,uuid)',true,
       $a$AND a.storage_path=source.storage_path) THEN RETURN false$a$,
       $b$AND a.storage_path=source.storage_path AND (coalesce(a.recovery_snapshot->>'processing_status',a.processing_status)<>'uploaded' OR a.created_at>=p_before)) THEN RETURN false$b$),
      ('public.guard_postcard_canonical_asset()',true,
       $a$AND p.status='active' AND p.deleted_at IS NULL$a$,
       $b$AND (p.status='active' OR (TG_OP='UPDATE' AND p.status IS DISTINCT FROM 'deleted')) AND p.deleted_at IS NULL$b$),
      ('public.guard_postcard_canonical_asset()',true,
       $a$NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=NEW.owner_user_id AND account_status='active') THEN$a$,
       $b$NOT (EXISTS(SELECT 1 FROM public.profiles WHERE id=NEW.owner_user_id AND account_status='active') OR (TG_OP='UPDATE' AND NEW.processing_status=OLD.processing_status
       AND (NEW.moderation_status IN ('rejected','removed') OR (NEW.moderation_status='limited' AND OLD.moderation_status IN ('active','limited'))))) THEN$b$),
      ('public.guard_composer_media_asset_write()',false,
       $a$IF NOT FOUND THEN RAISE EXCEPTION 'draft_upload_unavailable'; END IF;$a$,
       $b$IF NOT FOUND THEN
    IF TG_OP='UPDATE' AND OLD.deleted_at IS NULL AND NEW.processing_status=OLD.processing_status
       AND (NEW.storage_bucket,NEW.storage_path,NEW.owner_user_id) IS NOT DISTINCT FROM (OLD.storage_bucket,OLD.storage_path,OLD.owner_user_id)
       AND OLD.moderation_status NOT IN ('removed','owner_deleted')
       AND (NEW.moderation_status IN ('rejected','removed') OR (NEW.moderation_status='limited' AND OLD.moderation_status IN ('processing','active','limited'))) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'draft_upload_unavailable';
  END IF;$b$)) v(name,checked,new_part,old_part) LOOP
    IF to_regprocedure(part.name) IS NULL THEN RAISE EXCEPTION '% is missing',part.name; END IF;
    was := pg_get_functiondef(to_regprocedure(part.name));
    IF length(was)-length(replace(was,part.old_part,''))<>length(part.old_part) OR position(part.new_part IN was)>0 THEN
      RAISE EXCEPTION '% is not the text of 4481 (found %): undo what changed it later first',part.name,md5(was);
    END IF;
    ready := pg_get_functiondef('public.postcard_canonical_lifecycle_ready()'::regprocedure);
    IF part.checked AND length(ready)-length(replace(ready,md5(was),''))<>32 THEN
      RAISE EXCEPTION 'the readiness check does not know % as it is (found %)',part.name,md5(was);
    END IF;
    EXECUTE replace(was,part.old_part,part.new_part);
    now_text := pg_get_functiondef(to_regprocedure(part.name));
    EXECUTE replace(ready,md5(was),md5(now_text));
  END LOOP;
  IF public.postcard_canonical_lifecycle_ready() IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'the rollback of 4481 changed more than it should: the photo life cycle was ready=% and is not any more',before;
  END IF;
END
$sources$;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4481_moments_and_photo_sources.sql';
  END IF;
END
$post$;
COMMIT;
