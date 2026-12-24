-- Reads only. Lists every plan that an accepted add_plan proposal has put into a trip and says what state it is in, so that
-- somebody can decide about the ones that were stored before voted_plan_visible.sql. It corrects nothing.
--
-- Which plans these are is certain, not guessed: the acceptance wrote the plan's id into its own event
-- (payload_json.result.applied.plan_id of a trip.proposal_accepted), beside the proposal's id and in the same transaction.
--
-- state:
--   gone         removed from the trip, or deleted
--   readable     the crew can read it: nothing to do
--   as_proposed  the proposal asked for a private plan, or for a private place: nothing to do
--   hidden       the fault, and the row still holds nothing but what the proposal said and nobody has changed it since. To
--                show it tells the crew nothing they could not read in the proposal
--   hidden_since the fault, but the row was changed afterwards. Whoever holds it may have written something private into it,
--                trusting that nobody reads it, so only they can show it
-- replacement:           it came from replanning a day and took the place of another plan
-- belongs_to_accepter:   it belongs to the person who accepted, though somebody else proposed it
WITH accepted AS (
  SELECT e.trip_id, e.actor_user_id AS accepted_by, e.occurred_at AS accepted_at,
         (e.payload_json->'result'->>'id')::uuid AS proposal_id,
         (e.payload_json->'result'->'applied'->>'plan_id')::uuid AS plan_id
    FROM public.trip_events e
   WHERE e.type = 'trip.proposal_accepted' AND e.payload_json->'result'->'applied'->>'effect' = 'plan_added'
)
SELECT a.trip_id, a.plan_id, a.proposal_id, a.accepted_at,
       CASE
         WHEN i.id IS NULL OR i.removed_at IS NOT NULL THEN 'gone'
         WHEN i.privacy_scope IN ('crew','trip','friends_nearby','public') AND i.location_is_private IS FALSE THEN 'readable'
         WHEN p.payload_json->'plan'->>'privacy_scope' IN ('private','selected_participants')
           OR coalesce(p.payload_json->'plan'->>'location_is_private','false') <> 'false' THEN 'as_proposed'
         WHEN i.privacy_scope IN ('crew','trip','friends_nearby','public')
          AND i.updated_at = i.created_at
          AND i.title = p.payload_json->'plan'->>'title'
          AND i.starts_at IS NOT DISTINCT FROM (p.payload_json->'plan'->>'starts_at')::timestamptz
          AND i.ends_at IS NOT DISTINCT FROM (p.payload_json->'plan'->>'ends_at')::timestamptz
          AND num_nonnulls(i.day_date, i.source_id, i.location_name, i.notes, i.description, i.lat, i.lng, i.city, i.country,
                           i.place_id, i.route_stop_id, i.stage_id, i.added_by) = 0 THEN 'hidden'
         ELSE 'hidden_since'
       END AS state,
       coalesce(p.payload_json->>'source' = 'replan' AND p.payload_json ? 'replacement_for', false) AS replacement,
       coalesce(i.creator_id = a.accepted_by AND p.proposed_by <> a.accepted_by, false) AS belongs_to_accepter
  FROM accepted a
  LEFT JOIN public.trip_proposals p ON p.id = a.proposal_id AND p.trip_id = a.trip_id
  LEFT JOIN public.trip_plan_items i ON i.id = a.plan_id AND i.trip_id = a.trip_id
 ORDER BY a.accepted_at, a.plan_id;
