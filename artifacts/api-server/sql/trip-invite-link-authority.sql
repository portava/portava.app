-- Read-only report: invite links whose creator may not invite to that trip.
--   psql "$DATABASE_URL" -X -f artifacts/api-server/sql/trip-invite-link-authority.sql
-- Same rule as src/domain/trips/policies/inviteLinkAuthority.ts: the creator owns the trip now, or
-- owned it when the link was made. Tokens are not shown: a token is the right to join.
--
-- 4396 cancels every link there is, so after it these are all revoked; the list still shows who is on
-- a trip through one. created_at could be chosen by whoever inserted the row, so before 4396 a former
-- owner could date a new link back to when the trip was theirs.
BEGIN TRANSACTION READ ONLY;

WITH links AS (
 SELECT l.*, t.owner_id, accepted.sequence,
   CASE WHEN accepted.sequence IS NULL THEN t.owner_id ELSE offered.actor_user_id END AS owner_when_made
 FROM public.trip_invite_links l JOIN public.trips t ON t.id=l.trip_id
 LEFT JOIN LATERAL (
   SELECT e.sequence, e.payload_json#>>'{payload,offer}' AS offer FROM public.trip_events e
   WHERE e.trip_id=l.trip_id AND e.type='trip.organizer_accept' AND e.recorded_at>=l.created_at
   ORDER BY e.sequence LIMIT 1
 ) accepted ON true
 LEFT JOIN LATERAL (
   SELECT e.actor_user_id FROM public.trip_events e
   WHERE e.trip_id=l.trip_id AND e.type='trip.organizer_offer' AND e.sequence<accepted.sequence
     AND e.payload_json#>>'{payload,offer}'=accepted.offer
   ORDER BY e.sequence DESC LIMIT 1
 ) offered ON true
)
SELECT l.id AS link, l.trip_id AS trip, l.created_by AS creator, l.owner_id AS owner, l.created_at,
 CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at<=now() THEN 'expired'
   WHEN l.use_count>=l.max_uses THEN 'used up' ELSE 'open' END AS state,
 l.use_count AS uses,
 (SELECT count(*) FROM public.trip_members m WHERE m.invite_link_id=l.id) AS people_still_on_trip
FROM links l
WHERE l.created_by IS DISTINCT FROM l.owner_id AND l.created_by IS DISTINCT FROM l.owner_when_made
ORDER BY people_still_on_trip DESC, l.created_at, l.id;

-- Links that work now: before 4396, all that it will cancel and that could still admit someone; after
-- it, those made since. The note says that it has run; empty means it has not.
SELECT count(*) AS open_links, count(DISTINCT trip_id) AS trips, count(*) FILTER (WHERE expires_at IS NULL) AS without_end,
 obj_description('public.trip_invite_links'::regclass,'pg_class') AS note
FROM public.trip_invite_links
WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()) AND (max_uses IS NULL OR use_count<max_uses);

ROLLBACK;
