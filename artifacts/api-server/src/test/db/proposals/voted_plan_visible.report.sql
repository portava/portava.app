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
--                show it tells the crew nothing they could not read in the proposal. On a public trip that is shown in Discover, search finds it then
--   hidden_since the fault, but the row was changed afterwards, or its holder shared it with chosen people. Whoever holds it may have written something private into it,
--                trusting that nobody reads it, so only they can show it
-- replacement:           it came from replanning a day and took the place of another plan
-- give_to:               whose it would be under voted_plan_visible.sql, when that is somebody else than now; otherwise null.
--                        The proposer while they are on the trip. What replaced a solo plan is its owner's already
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
         WHEN EXISTS (SELECT FROM (VALUES (p.payload_json->'plan'), (p.payload_json)) asked(o)
                       WHERE o->>'privacy_scope' IN ('private','selected_participants')
                          OR o->>'privacyScope' IN ('private','selected_participants')
                          OR coalesce(o->>'location_is_private','false') <> 'false'
                          OR coalesce(o->>'locationIsPrivate','false') <> 'false') THEN 'as_proposed'
         WHEN i.privacy_scope IN ('crew','trip','friends_nearby','public')
          AND i.updated_at = i.created_at
          AND i.status = coalesce(p.payload_json->'plan'->>'status','tentative')
          AND i.title = p.payload_json->'plan'->>'title'
          AND i.starts_at IS NOT DISTINCT FROM (p.payload_json->'plan'->>'starts_at')::timestamptz
          AND i.ends_at IS NOT DISTINCT FROM (p.payload_json->'plan'->>'ends_at')::timestamptz
          AND num_nonnulls(i.day_date, i.source_id, i.location_name, i.notes, i.description, i.lat, i.lng, i.city, i.country,
                           i.place_id, i.route_stop_id, i.stage_id, i.added_by) = 0
          AND NOT EXISTS (SELECT FROM public.trip_private_anchor_shares s WHERE s.plan_item_id = i.id) THEN 'hidden'
         ELSE 'hidden_since'
       END AS state,
       coalesce(p.payload_json->>'source' = 'replan' AND p.payload_json ? 'replacement_for', false) AS replacement,
       CASE WHEN i.id IS NOT NULL AND i.removed_at IS NULL AND i.creator_id = a.accepted_by AND p.proposed_by <> a.accepted_by
             AND public.trip_reservation_participant(p.proposed_by, a.trip_id)
             AND NOT (p.payload_json->>'source' = 'replan' AND p.payload_json ? 'replacement_for' AND i.plan_scope = 'solo')
            THEN p.proposed_by END AS give_to
  FROM accepted a
  LEFT JOIN public.trip_proposals p ON p.id = a.proposal_id AND p.trip_id = a.trip_id
  LEFT JOIN public.trip_plan_items i ON i.id = a.plan_id AND i.trip_id = a.trip_id
 ORDER BY a.accepted_at, a.plan_id;
