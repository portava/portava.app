-- PROPOSAL for review. Takes back hiddenGemAdminLevelProposal.sql. It has never run against a database.
--
-- No gem changes. The server goes back to the record in moderation_actions by itself, where every decision about a
-- gem with a submitter stays. Lost are only the decisions about gems without one; nobody but an administrator can
-- change those. Until 4399 a signed-in client may then again write sensitivity_level directly.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER hidden_gem_admin_level_guard ON public.hidden_gems;
DROP FUNCTION public.hidden_gem_admin_level_guard();
DROP TABLE public.hidden_gem_admin_levels;
NOTIFY pgrst, 'reload schema';
COMMIT;
