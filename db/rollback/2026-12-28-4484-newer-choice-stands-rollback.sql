-- Rollback of artifacts/api-server/src/migrations/4484_newer_choice_stands.sql.
--
-- The server may run on: without these functions it stores each of the five in separate steps, as it does before 4484. The
-- faults come back with this: "Stop sharing" can be overtaken by a share of the Passport that is being made, two saves of
-- the stamp showcase at once can be mixed, an answer can be stored about a claim that was replaced a moment ago, and
-- between two accounts on one phone, or two choices of who may see a profile, the later one is looked for and not held.
-- It refuses when a function is no longer the text of 4484: a later migration changed it, undo that one first.
--
-- Rows stay as they are. 4484 stored no kind of row that the earlier server does not know. Afterwards it can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regprocedure('public.copy_profile_visibility(uuid)') IS NULL THEN
    RAISE EXCEPTION '4484 is not installed';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz)','3409e1c05b79f054818fb1036e78e47f'),
      ('public.stop_event_passport_share(uuid,uuid)','c0d6f21dabf8b45a104e78fe9db9f32b'),
      ('public.settle_push_token(uuid,text,timestamptz,boolean)','af401d4cafcc0f56217dd6a3ecea1018'),
      ('public.copy_profile_visibility(uuid)','419d95da6094991f490b9e65d381a9b8'),
      ('public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz)','9eb293fdeb05cb80ab5e5481e2f982af'),
      ('public.answer_intel_claim(uuid,uuid,text,text,timestamptz)','916f45e3680188630a98ec475cf5ea69')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION '% is not the text of 4484 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
DROP FUNCTION public.create_event_passport_share(uuid,uuid,text,timestamptz,uuid,timestamptz);
DROP FUNCTION public.stop_event_passport_share(uuid,uuid);
DROP FUNCTION public.settle_push_token(uuid,text,timestamptz,boolean);
DROP FUNCTION public.copy_profile_visibility(uuid);
DROP FUNCTION public.replace_stamp_showcase(uuid,uuid[],timestamptz,timestamptz);
DROP FUNCTION public.answer_intel_claim(uuid,uuid,text,text,timestamptz);

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4484_newer_choice_stands.sql';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
