-- PROPOSAL for review. Takes back hiddenGemPublicReadProposal.sql. It has never run against a database.
-- Afterwards anybody with the public key again reads active gems that are not shared with everybody, until 4399.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER POLICY hidden_gems_public_read ON public.hidden_gems
  USING (status = 'active' AND sensitivity_level = 'public');
COMMIT;
