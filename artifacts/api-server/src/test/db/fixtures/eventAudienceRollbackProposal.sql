-- PROPOSAL for review. Takes back eventAudienceProposal.sql. It has never run against a database.
--
-- Postgres cannot remove a label from a type, so the type is made again with three labels. An event that is for a circle
-- or a trip by then becomes invite_only, the closest of the three: whoever answered keeps it, nobody new gets in, and it
-- keeps its circle_id and trip_id. Members who have not answered no longer see it. Which events that were is not kept.
--
-- The column is written again while nobody else can read or write public.events, and its three indexes are rebuilt. The
-- policy events_public_read names the type, so it is dropped and made again as it is in the baseline: compare it first. If
-- anything else depends on the column, a statement here stops and nothing is changed.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.events IN ACCESS EXCLUSIVE MODE;
UPDATE public.events SET visibility = 'invite_only' WHERE visibility::text IN ('circle', 'trip');

DROP POLICY events_public_read ON public.events;
ALTER TABLE public.events ALTER COLUMN visibility DROP DEFAULT;
ALTER TYPE public.event_visibility RENAME TO event_visibility_five;
CREATE TYPE public.event_visibility AS ENUM ('public', 'friends_only', 'invite_only');
ALTER TABLE public.events ALTER COLUMN visibility TYPE public.event_visibility USING visibility::text::public.event_visibility;
ALTER TABLE public.events ALTER COLUMN visibility SET DEFAULT 'public'::public.event_visibility;
DROP TYPE public.event_visibility_five;

CREATE POLICY events_public_read ON public.events FOR SELECT USING (
  visibility = 'public'::public.event_visibility
  AND state = ANY (ARRAY['open', 'full', 'waitlist', 'started', 'completed']::public.event_state[])
  AND NOT public.viewer_is_blocked(host_id)
);
NOTIFY pgrst, 'reload schema';
COMMIT;
