-- Drain request writers first. Preserve decisions, memberships, history and all 4352 protections.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION public.telegraph_rejoin_accepted_pair(uuid,uuid,uuid,uuid,timestamptz,timestamptz);
DROP FUNCTION public.telegraph_rejoin_guards_ready();
DROP TRIGGER telegraph_guard_unfinished_decline ON public.message_requests;
DROP FUNCTION public.telegraph_guard_unfinished_decline();
DROP TRIGGER telegraph_stamp_cancellation ON public.message_requests;
DROP FUNCTION public.telegraph_stamp_cancellation();
COMMIT;
