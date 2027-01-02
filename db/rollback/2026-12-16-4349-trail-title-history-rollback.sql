BEGIN;
-- Pause review and dispatch writers first. Earlier readers conservatively
-- require a new review after any rename. Preserve all paid and pending history.

-- Change the equality test at both owners, preserving the original party,
-- route, session, prior request and activity checks and all grants.
DO $patch$
DECLARE change record; body text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.trail_request_current(public.trail_itinerary_requests,bigint)'::regprocedure,
      'c861b46e60473b861e12258cc60bd6a275a1525b0a3f62dc3d7a8a57c3fdbb02',
      $old$public.trail_review_binding_matches(r.trip,r.binding,public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t,r.binding->'stop_attendees',r.binding->'leg_passengers'))$old$,
      $new$r.binding=public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t,r.binding->'stop_attendees',r.binding->'leg_passengers')$new$),
    ('public.open_trail_itinerary(uuid,uuid,uuid,jsonb)'::regprocedure,
      'baaf1c577804ab106438a95909c7e342562e7cf7a18e1c2709f57aa253892a59',
      $old$public.trail_review_binding_matches(target,prior.binding,material)$old$,
      $new$prior.binding=material$new$)
  ) AS defs(owner_id,signature,source,replacement)
  LOOP
    IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
          WHERE oid=change.owner_id AND NOT prosecdef) IS DISTINCT FROM change.signature THEN
      RAISE EXCEPTION '4349 unexpected owner %',change.owner_id;
    END IF;
    body:=pg_get_functiondef(change.owner_id);
    IF length(body)-length(replace(body,change.source,''))<>length(change.source) THEN
      RAISE EXCEPTION '4349 unexpected comparison %',change.owner_id;
    END IF;
    EXECUTE replace(body,change.source,change.replacement);
  END LOOP;
END $patch$;
DROP FUNCTION public.trail_review_binding_matches(uuid,jsonb,jsonb);
DELETE FROM public.schema_migration_ledger WHERE filename='4349_trail_title_history.sql';
COMMIT;
