-- PROPOSAL for review. Removes the check of safeReturnShareReplacementProposal.sql, and nothing else.
-- Shares it ended stay ended, and their events stay. Afterwards a second share to a contact stands beside the
-- first again, and only the server's own second look protects a share started while the session closes.
-- Remove the receipt command first. Restore replacement before receipts.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the Safe Return receipt command before removing share replacement';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.start_safe_return_share()'))
     IS DISTINCT FROM 'e578e2f46a5a39d95eb18446cfe5a37d' THEN
    RAISE EXCEPTION 'start_safe_return_share is not the proposed body';
  END IF;
END
$guard$;
DROP TRIGGER start_safe_return_share ON public.safe_return_live_shares;
DROP FUNCTION public.start_safe_return_share();
COMMIT;
