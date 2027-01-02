-- Refuse any reversal that would discard a decision, reopen a stopped lease
-- or delete a booker's notice. Restore the rehearsed backup in those cases.
LOCK TABLE public.roam_activity_deliveries, public.roam_approval_cycles,
 public.roam_approvals_shown, public.trail_closed_pairs IN ACCESS EXCLUSIVE MODE;
DO $drain$
BEGIN
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE status<>'completed' OR stopped_for IS NOT NULL)
 OR EXISTS(SELECT FROM public.trail_closed_pairs)
 OR EXISTS(SELECT FROM public.roam_approval_cycles)
 OR EXISTS(SELECT FROM public.roam_approvals_shown)
 OR EXISTS(SELECT FROM public.roam_activity_deliveries WHERE topic IN
   ('hosts_changed','request_expired','request_revoked','request_unfinished','request_review','group_request_stopped'))
 THEN RAISE EXCEPTION 'paired evidence remains'; END IF;
 IF to_regclass('public.rab_supplementary_charges') IS NOT NULL THEN
   RAISE EXCEPTION 'reverse checkout first';
 END IF;
END $drain$;
