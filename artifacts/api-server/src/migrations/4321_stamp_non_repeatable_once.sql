-- 4321_stamp_non_repeatable_once.sql — rollback: db/rollback/2026-12-16-4321-stamp-non-repeatable-once-rollback.sql
-- (either may be numbered first). Rollback: stamp_non_repeatable_once.rollback.sql.
--
-- A non-repeatable stamp is held at most once per person. The existing live
-- uniqueness, user_stamps_live_award_unique (2072), is keyed per SOURCE, so two
-- concurrent awards of one non-repeatable definition from two source objects
-- both passed awardStamp's read-then-insert check and both inserted. This makes
-- the database refuse the second with 23505, which awardStamp already reports
-- as `already_earned`. Repeatable definitions are untouched (once_key NULL).
-- A revoked stamp frees the slot, exactly as 2072 already allows.
BEGIN;

-- Refuse rather than guess if a target already holds duplicates.
DO $$ DECLARE dupes integer; BEGIN
  SELECT count(*) INTO dupes FROM (
    SELECT 1 FROM public.user_stamps s JOIN public.stamp_definitions d ON d.id = s.stamp_definition_id
    WHERE NOT s.is_revoked AND NOT coalesce(d.is_repeatable, false)
    GROUP BY s.user_id, s.stamp_definition_id HAVING count(*) > 1) x;
  IF dupes > 0 THEN
    RAISE EXCEPTION 'precondition: % person/stamp pairs hold more than one live non-repeatable stamp — resolve them (revoke the extras) before applying', dupes;
  END IF;
END $$;

-- The definition id when, and only when, the definition is non-repeatable.
ALTER TABLE public.user_stamps ADD COLUMN once_key uuid;
COMMENT ON COLUMN public.user_stamps.once_key IS
  'Set by trigger: stamp_definition_id for a non-repeatable definition, else NULL. Backs user_stamps_live_once. Never written by callers.';

CREATE FUNCTION public.user_stamps_set_once_key() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  NEW.once_key := CASE WHEN EXISTS(SELECT FROM public.stamp_definitions d
    WHERE d.id = NEW.stamp_definition_id AND NOT coalesce(d.is_repeatable, false)) THEN NEW.stamp_definition_id END;
  RETURN NEW;
END $$;
CREATE TRIGGER user_stamps_set_once_key BEFORE INSERT OR UPDATE OF stamp_definition_id, once_key ON public.user_stamps
  FOR EACH ROW EXECUTE FUNCTION public.user_stamps_set_once_key();

-- A definition changing repeatability re-derives its rows. Making one
-- non-repeatable while a person holds two live copies fails on the index.
CREATE FUNCTION public.stamp_definitions_sync_once_key() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.user_stamps SET once_key = NULL WHERE stamp_definition_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER stamp_definitions_sync_once_key AFTER UPDATE OF is_repeatable ON public.stamp_definitions
  FOR EACH ROW WHEN (OLD.is_repeatable IS DISTINCT FROM NEW.is_repeatable)
  EXECUTE FUNCTION public.stamp_definitions_sync_once_key();

-- Derive existing rows (a column fill, not an award backfill).
UPDATE public.user_stamps SET once_key = NULL;

CREATE UNIQUE INDEX user_stamps_live_once ON public.user_stamps (user_id, once_key)
  WHERE once_key IS NOT NULL AND is_revoked = false;
COMMENT ON INDEX public.user_stamps_live_once IS
  'One live non-repeatable stamp per person and definition. awardStamp maps the 23505 to already_earned.';

REVOKE ALL ON FUNCTION public.user_stamps_set_once_key(), public.stamp_definitions_sync_once_key() FROM PUBLIC, anon, authenticated;
COMMIT;
