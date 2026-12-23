-- PROPOSAL for review. Not a migration: whoever takes it assigns the number and adds the
-- ledger entry. It has never run against a database.
--
-- hidden_gems_public_read (0043) lets anybody with the public key read every active gem of public sensitivity, its
-- exact point included. It never asks `visibility`, so a gem shared with "Only me" or "My circle" is read past the
-- server, which does ask. Migration 4399 takes the table away from that key altogether; this is for a database that
-- does not have 4399 yet, and does no harm beside it. The submitter's own rows come from hidden_gems_owner_read.
-- A gem without a visibility is not public here, as on the server (gemVisibleTo).
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER POLICY hidden_gems_public_read ON public.hidden_gems
  USING (status = 'active' AND sensitivity_level = 'public' AND visibility = 'public');
COMMIT;
