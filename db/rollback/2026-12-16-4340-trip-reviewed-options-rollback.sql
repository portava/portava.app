BEGIN;
-- Restore the previous shadow reader first. No review, receipt, assignment
-- or payment is owned by this projection.
DROP FUNCTION public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint);
COMMIT;
