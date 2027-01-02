BEGIN;
ALTER FUNCTION public.trip_proposal_tally(uuid) RENAME TO trip_proposal_crew_tally;
REVOKE ALL ON FUNCTION public.trip_proposal_crew_tally(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trip_proposal_tally(p_proposal_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE tally jsonb; proposal public.trip_proposals; current_terms boolean;
BEGIN
 tally:=public.trip_proposal_crew_tally(p_proposal_id);
 SELECT * INTO proposal FROM public.trip_proposals WHERE id=p_proposal_id;
 IF NOT FOUND OR proposal.payload_json->>'source' IS DISTINCT FROM 'replan'
    OR NOT (proposal.payload_json ? 'reviewToken') THEN RETURN tally; END IF;
 -- While a reviewed change awaits approval, votes and pending proposals can
 -- coexist. A change to the trip itself requires a new comparison and vote.
 SELECT NOT EXISTS(SELECT FROM public.trip_events e WHERE e.trip_id=proposal.trip_id
   AND e.aggregate_version>proposal.affected_version AND e.type NOT IN
   ('trip.proposal_created','trip.proposal_voted','trip.proposal_rejected')) INTO current_terms;
 RETURN tally || jsonb_build_object('review_current',current_terms,'unanimous_met',
   current_terms AND (tally->>'electorate')::int>0 AND tally->'yes'=tally->'electorate');
END; $$;
REVOKE ALL ON FUNCTION public.trip_proposal_tally(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_proposal_tally(uuid) TO service_role;
COMMIT;
