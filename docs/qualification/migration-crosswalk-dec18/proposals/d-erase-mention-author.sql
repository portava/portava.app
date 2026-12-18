-- PROPOSAL D, not a migration: no number is claimed and nothing applies it.
-- Deleting a profile sets notifications.actor_id to NULL through the foreign key.
-- 4071's BEFORE UPDATE trigger then finds no matching tag and returns NULL, which
-- cancels that update, so the notice keeps the deleted person's id. It comes from
-- 4071 and the baseline alone, so it exists on PR 827 without the release files.
-- This lets the erasure through and dismisses the notice in the same write.
-- Rows already left behind are not repaired here; count them first with
--   SELECT count(*) FROM public.notifications n WHERE actor_id IS NOT NULL
--     AND NOT EXISTS (SELECT FROM public.profiles p WHERE p.id = n.actor_id);
-- Rollback: re-run 4071's definition of this function.
DO $guard$ BEGIN
  IF to_regprocedure('public.check_stored_mention_notice()') IS NULL THEN RAISE EXCEPTION '4071 is not applied here'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.check_stored_mention_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND NEW.actor_id IS NULL AND OLD.actor_id IS NOT NULL THEN
    NEW.dismissed_at:=now();
    RETURN NEW;
  END IF;
  IF NOT public.mention_notice_allowed(NEW.user_id,NEW.source_type,NEW.source_id,NEW.actor_id) THEN RETURN NULL; END IF;
  RETURN NEW;
END $fn$;
