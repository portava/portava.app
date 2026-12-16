-- 4321_stamp_non_repeatable_once.sql — rollback: db/rollback/2026-12-16-4321-stamp-non-repeatable-once-rollback.sql
--
-- A non-repeatable stamp is held at most once per person. The existing live
-- uniqueness, user_stamps_live_award_unique (2072), is keyed per SOURCE, so two
-- concurrent awards of one non-repeatable definition from two source objects
-- both passed awardStamp's read-then-insert check and both inserted. The
-- database now refuses the second with 23505 under the name
-- user_stamps_live_once, which awardStamp already reports as `already_earned`.
--
-- Enforced by trigger, not by a new column and index: user_stamps' column set is
-- pinned by 3520's privilege classification, and no existing row is rewritten.
-- Concurrent writers of one (person, definition) take one transaction-scoped
-- advisory lock in turn; under READ COMMITTED each check after the lock sees the
-- other writer's committed row. Repeatable definitions are untouched; a revoked
-- stamp frees the slot, exactly as 2072 already allows.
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

CREATE FUNCTION public.user_stamps_live_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.is_revoked OR NOT EXISTS(SELECT FROM public.stamp_definitions d
      WHERE d.id = NEW.stamp_definition_id AND NOT coalesce(d.is_repeatable, false)) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('user_stamps_live_once:' || NEW.user_id || ':' || NEW.stamp_definition_id, 0));
  IF EXISTS(SELECT FROM public.user_stamps s WHERE s.user_id = NEW.user_id
      AND s.stamp_definition_id = NEW.stamp_definition_id AND NOT s.is_revoked AND s.id <> NEW.id) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "user_stamps_live_once"'
      USING ERRCODE = '23505', CONSTRAINT = 'user_stamps_live_once', TABLE = 'user_stamps', SCHEMA = 'public';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_stamps_live_once BEFORE INSERT OR UPDATE OF user_id, stamp_definition_id, is_revoked ON public.user_stamps
  FOR EACH ROW EXECUTE FUNCTION public.user_stamps_live_once();

-- Making a definition non-repeatable while a person holds two live copies is refused.
CREATE FUNCTION public.stamp_definitions_live_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.user_stamps s WHERE s.stamp_definition_id = NEW.id AND NOT s.is_revoked
      GROUP BY s.user_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "user_stamps_live_once"'
      USING ERRCODE = '23505', CONSTRAINT = 'user_stamps_live_once', TABLE = 'user_stamps', SCHEMA = 'public';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER stamp_definitions_live_once AFTER UPDATE OF is_repeatable ON public.stamp_definitions
  FOR EACH ROW WHEN (coalesce(OLD.is_repeatable, false) AND NOT coalesce(NEW.is_repeatable, false))
  EXECUTE FUNCTION public.stamp_definitions_live_once();

REVOKE ALL ON FUNCTION public.user_stamps_live_once(), public.stamp_definitions_live_once() FROM PUBLIC, anon, authenticated;
COMMIT;
