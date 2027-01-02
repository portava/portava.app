-- PROPOSAL for review. Not a migration: whoever takes it assigns the number and adds the ledger
-- entry. It has never run against a database; hiddenGemPrivacyDoors.test.ts reads it and compares the order of the
-- levels and the names with services/hiddenGems/gemAdminLevel.ts.
--
-- hidden_gems.sensitivity_level does not say who chose it, so the submitter could undo what an administrator
-- decided. This keeps the administrator's last decision beside the gem:
--   * the server writes it before it changes the gem, and refuses an owner's edit that shows more than it allows;
--   * the trigger holds the same limit for every other writer. Until 4399 a signed-in client may UPDATE
--     sensitivity_level directly (2147), which no check in the server sees.
-- Stricter stays allowed for everybody who may write the gem.
--
-- The decisions the server has recorded in moderation_actions since it does so are carried over. Marks from before
-- that left no trace: they are in no table and cannot be told from a level the submitter chose. What an
-- administrator recorded about their own gem is not carried over: there they are the submitter.
--
-- Until PostgREST knows the table the server records in moderation_actions alone. The lock keeps such a record out
-- between the carry-over and the end of this transaction, the NOTIFY makes that time short, and the server reads
-- both records and lets the newer one count (recordedAdminLevel).
--
-- Apply it AFTER the server that writes the record. An older server changes the level without it, and an
-- administrator could then no longer loosen a level on record.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE public.hidden_gem_admin_levels (
  gem_id uuid PRIMARY KEY REFERENCES public.hidden_gems(id) ON DELETE CASCADE,
  sensitivity_level public.hidden_gem_sensitivity NOT NULL,
  set_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.hidden_gem_admin_levels IS
  'The sensitivity level an administrator set last for a gem. The submitter may go stricter, not looser. Service role only.';
CREATE INDEX hidden_gem_admin_levels_set_by_idx ON public.hidden_gem_admin_levels (set_by);

-- It says who decided what about whose gem: for the server alone.
ALTER TABLE public.hidden_gem_admin_levels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hidden_gem_admin_levels FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hidden_gem_admin_levels TO service_role;

-- Reads go on; a decision that is being recorded waits, or this waits for it, so that the carry-over sees it.
LOCK TABLE public.moderation_actions IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.hidden_gem_admin_levels (gem_id, sensitivity_level, set_by, set_at)
SELECT DISTINCT ON (gem.id)
  gem.id, (action.metadata->>'sensitivity_level')::public.hidden_gem_sensitivity, action.performed_by, action.created_at
FROM public.moderation_actions AS action
JOIN public.hidden_gems AS gem ON gem.id::text = action.metadata->>'target_id'
WHERE action.action_type = 'gem_sensitivity_set'
  AND action.performed_by IS DISTINCT FROM gem.submitted_by
  AND action.metadata->>'sensitivity_level' = ANY (enum_range(NULL::public.hidden_gem_sensitivity)::text[])
ORDER BY gem.id, action.created_at DESC;

-- SECURITY DEFINER: the writer it has to stop is the one who may not read the table.
CREATE FUNCTION public.hidden_gem_admin_level_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $guard$
DECLARE
  -- Loosest first, by who can get the exact point.
  strictness constant public.hidden_gem_sensitivity[] :=
    ARRAY['public', 'reveal_after_save', 'reveal_after_acceptance', 'approximate', 'protected']::public.hidden_gem_sensitivity[];
  allowed public.hidden_gem_sensitivity;
BEGIN
  IF pg_catalog.array_position(strictness, NEW.sensitivity_level) >= pg_catalog.array_position(strictness, OLD.sensitivity_level) THEN
    RETURN NEW;
  END IF;
  SELECT sensitivity_level INTO allowed FROM public.hidden_gem_admin_levels WHERE gem_id = NEW.id;
  IF FOUND AND pg_catalog.array_position(strictness, NEW.sensitivity_level) < pg_catalog.array_position(strictness, allowed) THEN
    RAISE EXCEPTION 'hidden_gem_admin_level: an administrator set how much of this place is shown' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.hidden_gem_admin_level_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER hidden_gem_admin_level_guard
  BEFORE UPDATE OF sensitivity_level ON public.hidden_gems
  FOR EACH ROW WHEN (NEW.sensitivity_level IS DISTINCT FROM OLD.sensitivity_level)
  EXECUTE FUNCTION public.hidden_gem_admin_level_guard();
NOTIFY pgrst, 'reload schema';
COMMIT;
