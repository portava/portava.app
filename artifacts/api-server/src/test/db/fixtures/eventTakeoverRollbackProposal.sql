-- PROPOSAL for review: undo of eventTakeoverProposal.sql. Loaded only into disposable databases.
-- Who took an event over stays its host, and the log of the event stays. Questions that nobody has answered are gone.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION public.event_take_over(uuid,uuid,uuid,text);
DROP FUNCTION public.event_offer_host(uuid,uuid,uuid,uuid,text);
DROP FUNCTION public.events_without_host(uuid);
DROP FUNCTION public.event_takeover_offer(uuid,uuid);
DROP FUNCTION public.event_takeover_candidate(uuid,uuid);
DROP FUNCTION public.event_lacks_host(uuid);
DROP TABLE public.event_host_offers;
COMMIT;
