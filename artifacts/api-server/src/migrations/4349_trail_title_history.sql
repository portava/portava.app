BEGIN;
-- The original review stays immutable. A different trip version needs evidence
-- for every intervening revision, even when subsequent edits undo the change.
-- Keep event and command history private. Only the boolean leaves this function.
CREATE FUNCTION public.trail_review_binding_matches(target uuid, reviewed jsonb, observed jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  earlier bigint;
  later bigint;
BEGIN
  IF reviewed=observed THEN RETURN true; END IF;
  IF (reviewed-'trip_version') IS DISTINCT FROM (observed-'trip_version')
     OR jsonb_typeof(reviewed->'trip_version') IS DISTINCT FROM 'number'
     OR jsonb_typeof(observed->'trip_version') IS DISTINCT FROM 'number'
     OR reviewed->>'trip_version' !~ '^[0-9]+$'
     OR observed->>'trip_version' !~ '^[0-9]+$'
     OR (reviewed->>'trip_version')::numeric > 9223372036854775807
     OR (observed->>'trip_version')::numeric > 9223372036854775807
    THEN RETURN false; END IF;
  earlier:=(reviewed->>'trip_version')::bigint;
  later:=(observed->>'trip_version')::bigint;
  IF later<=earlier THEN RETURN false; END IF;

  -- Count the entire range before evaluating the kind of change. Filtering
  -- down to title events first would hide conflicting or duplicate records.
  RETURN (
    SELECT count(*)=later-earlier AND count(DISTINCT e.aggregate_version)=later-earlier
      AND bool_and((
        e.type='trip.updated' AND e.schema_version=1 AND e.actor_role='user'
        AND e.payload_json->>'command_type'='UPDATE_TRIP' AND e.payload_json->>'family'='trip'
        -- PATCH /trips/:id also submits the derived status, even when it
        -- stays the same. The kernel sorts these field names.
        AND e.payload_json#>'{payload,changed}' IN ('["title"]'::jsonb,'["status","title"]'::jsonb)
        AND e.payload_json#>>'{payload,status_from}' IN ('draft','planning','upcoming','active')
        AND e.payload_json#>>'{payload,status_from}'=e.payload_json#>>'{payload,status_to}'
        AND c.command_id=e.causation_id AND c.command_type='UPDATE_TRIP'
        AND c.result_version=e.aggregate_version AND c.actor_user_id=e.actor_user_id
        AND c.actor_role=e.actor_role
      ) IS TRUE)
    FROM public.trip_events e
    LEFT JOIN public.trip_command_receipts c ON c.trip_id=target AND c.event_id=e.event_id
    WHERE e.trip_id=target AND e.aggregate_version>earlier AND e.aggregate_version<=later
  );
END;
$$;
REVOKE ALL ON FUNCTION public.trail_review_binding_matches(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_binding_matches(uuid,jsonb,jsonb) TO service_role;

-- Change the equality test at both owners, preserving the original party,
-- route, session, prior request and activity checks and all grants.
DO $patch$
DECLARE change record; body text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.trail_request_current(public.trail_itinerary_requests,bigint)'::regprocedure,
      '8e5d45f35f5dd227a8c4a930bd4c68479491441679152bda6691056e61dcff9e',
      $old$r.binding=public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t,r.binding->'stop_attendees',r.binding->'leg_passengers')$old$,
      $new$public.trail_review_binding_matches(r.trip,r.binding,public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t,r.binding->'stop_attendees',r.binding->'leg_passengers'))$new$),
    ('public.open_trail_itinerary(uuid,uuid,uuid,jsonb)'::regprocedure,
      '7a79477df4187c710a7767d186858119b578f0fe3e57700781c844143e3e29f7',
      $old$prior.binding=material$old$,
      $new$public.trail_review_binding_matches(target,prior.binding,material)$new$)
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
COMMIT;
