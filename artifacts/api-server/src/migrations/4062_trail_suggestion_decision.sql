-- One owner decision commits both the suggestion state and the membership.
BEGIN;

CREATE OR REPLACE FUNCTION public.trail_decide_suggestion(
  p_suggestion_id uuid, p_owner_id uuid, p_decision text
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog, public
AS $fn$
DECLARE
  suggestion public.trail_content_suggestions%ROWTYPE;
  terminal text;
BEGIN
  IF p_decision NOT IN ('accept', 'decline') OR p_decision IS NULL THEN
    RAISE EXCEPTION 'invalid Trail suggestion decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO suggestion FROM public.trail_content_suggestions
    WHERE id = p_suggestion_id AND owner_id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown'; END IF;
  IF suggestion.state <> 'pending' THEN RETURN suggestion.state; END IF;

  IF p_decision = 'accept' THEN
    -- The API verifies the source's current ownership and audience before this
    -- call. Use the locked suggestion's label and the authenticated owner's ID.
    -- The ordinary membership constraints enforce the cap inside this transaction.
    INSERT INTO public.content_trails (
      trail_id, source_type, source_id, relationship, signal, source,
      confidence, contributor_id, content_state
    ) VALUES (
      suggestion.trail_id, suggestion.source_type, suggestion.source_id,
      suggestion.relationship, suggestion.signal, 'user', 0.4, p_owner_id, 'just_arrived'
    );
    terminal := 'accepted';
  ELSE
    terminal := 'declined';
  END IF;

  UPDATE public.trail_content_suggestions SET state = terminal, decided_at = now()
    WHERE id = suggestion.id;
  RETURN terminal;
END
$fn$;

REVOKE ALL ON FUNCTION public.trail_decide_suggestion(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trail_decide_suggestion(uuid, uuid, text) TO service_role;
COMMIT;
