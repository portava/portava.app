-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number and a place after 4307, which patches the
-- same branch of the function, and after whichever migration last changed public.trip_kernel_execute. Nothing applies this
-- file except votedPlanVisible.db.test.ts.
--
-- A plan that the group votes into a trip was stored as the private plan of whoever accepted it: 2775's ACCEPT_PROPOSAL
-- (proposal type add_plan) does not name location_is_private, whose default is true, and writes the accepting person as
-- creator_id. The crew that had voted for it read "Private plan".
--
-- After this file:
--   * the place of a voted plan is not private. Only what the proposal itself said is stored (title, status, times), and
--     everybody on the trip could read that in the proposal, so the crew learns nothing new. For people outside the trip it
--     becomes a crew plan like any other: on a public trip that is shown in Discover, search finds those too;
--   * a proposal that asks for less keeps it: privacy_scope private or selected_participants, or location_is_private
--     anything but false, leaves the place private. So do the spellings privacyScope and locationIsPrivate, and either of
--     them beside the plan instead of in it: 2775 does not read those as a scope, but the place stayed private;
--   * the plan belongs to the person who proposed it, while they are on the trip; otherwise, as before, to whoever accepted.
--     Two exceptions stay as 4307 wrote them: a replacement of a solo plan belongs to the owner of the plan it replaces, and
--     a replacement whose original has become private, or is for chosen people, is refused.
--
-- Plans that were accepted earlier are not touched: voted_plan_visible.report.sql lists them.
-- It replaces three exact passages and refuses when they are not there once each. A second run changes nothing.
-- Rollback: voted_plan_visible.rollback.sql restores the function exactly.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  body text := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
  -- [what stands there now, what stands there afterwards]
  swaps text[] := ARRAY[
    [$t$            INSERT INTO public.trip_plan_items
              (trip_id, creator_id, title, status, starts_at, ends_at, privacy_scope, visibility)
            VALUES (v_trip_id, v_actor, v_prop_payload->'plan'->>'title',
                    coalesce(v_prop_payload->'plan'->>'status','tentative'),
                    (v_prop_payload->'plan'->>'starts_at')::timestamptz,
                    (v_prop_payload->'plan'->>'ends_at')::timestamptz,
                    coalesce(v_prop_payload->'plan'->>'privacy_scope','crew'),
                    CASE WHEN coalesce(v_prop_payload->'plan'->>'privacy_scope','crew') = 'public'
                         THEN 'public' ELSE 'members' END)
$t$,
     $t$            INSERT INTO public.trip_plan_items
              (trip_id, creator_id, title, status, starts_at, ends_at, privacy_scope, visibility,
               location_is_private)
            VALUES (v_trip_id,
                    -- Whose plan it is: the proposer's while they are on the trip, not whoever tapped "accept".
                    coalesce((SELECT pr.proposed_by FROM public.trip_proposals pr WHERE pr.id = v_proposal_id
                               AND public.trip_reservation_participant(pr.proposed_by, v_trip_id)), v_actor),
                    v_prop_payload->'plan'->>'title',
                    coalesce(v_prop_payload->'plan'->>'status','tentative'),
                    (v_prop_payload->'plan'->>'starts_at')::timestamptz,
                    (v_prop_payload->'plan'->>'ends_at')::timestamptz,
                    coalesce(v_prop_payload->'plan'->>'privacy_scope','crew'),
                    CASE WHEN coalesce(v_prop_payload->'plan'->>'privacy_scope','crew') = 'public'
                         THEN 'public' ELSE 'members' END,
                    -- The crew could read this in the proposal, so they can read it afterwards, unless it asks for less.
                    EXISTS (SELECT FROM (VALUES (v_prop_payload->'plan'), (v_prop_payload)) asked(o)
                             WHERE o->>'privacy_scope' IN ('private','selected_participants')
                                OR o->>'privacyScope' IN ('private','selected_participants')
                                OR coalesce(o->>'location_is_private','false') <> 'false'
                                OR coalesce(o->>'locationIsPrivate','false') <> 'false'))
$t$],
    [$t$DECLARE target uuid:=v_trip_id; actor uuid:=v_actor; added uuid:=v_item_id; p jsonb:=v_prop_payload;$t$,
     $t$DECLARE target uuid:=v_trip_id; added uuid:=v_item_id; p jsonb:=v_prop_payload;$t$],
    [$t$original.creator_id ELSE actor END,privacy_scope=original.privacy_scope,visibility=original.visibility WHERE id=added$t$,
     $t$original.creator_id ELSE creator_id END,
  -- What replaces a plan is read by whoever could read that one, unless the proposal asks for less.
  privacy_scope=CASE WHEN privacy_scope IN ('private','selected_participants') THEN privacy_scope ELSE original.privacy_scope END,
  visibility=CASE WHEN privacy_scope IN ('private','selected_participants') THEN visibility ELSE original.visibility END WHERE id=added$t$]];
  n int; here int; there int; untouched boolean := true; done boolean := true;
BEGIN
  FOR n IN 1..array_length(swaps, 1) LOOP
    here := (length(body) - length(replace(body, swaps[n][1], ''))) / length(swaps[n][1]);
    there := (length(body) - length(replace(body, swaps[n][2], ''))) / length(swaps[n][2]);
    untouched := untouched AND here = 1 AND there = 0;
    done := done AND here = 0 AND there = 1;
  END LOOP;
  IF done THEN RETURN; END IF; -- it has run already
  IF NOT untouched THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (voted_plan_visible): the add_plan branch of trip_kernel_execute is not the one this changes';
  END IF;
  FOR n IN 1..array_length(swaps, 1) LOOP
    body := replace(body, swaps[n][1], swaps[n][2]);
  END LOOP;
  EXECUTE body;
END $patch$;
COMMIT;
