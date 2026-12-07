-- Match the UTC retention windows used by 4027, including between purge runs.
BEGIN;

-- Counters have a UTC day rather than a timestamp. An expired retry must
-- neither insert a new day nor increment an existing day awaiting cleanup.
CREATE OR REPLACE FUNCTION public.guard_trail_exposure_day()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  IF NEW.served_on < today - 30 OR NEW.served_on > today THEN RETURN NULL; END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.guard_trail_exposure_day() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS check_trail_exposure_day ON public.trail_member_exposures;
CREATE TRIGGER check_trail_exposure_day BEFORE INSERT OR UPDATE ON public.trail_member_exposures
  FOR EACH ROW EXECUTE FUNCTION public.guard_trail_exposure_day();

-- The API needs these columns to verify the source before it decides a
-- pending suggestion. Pending items have no resolution date.
CREATE OR REPLACE VIEW public.trail_suggestions_for_decision
WITH (security_invoker=true, security_barrier=true) AS
SELECT id, owner_id, trail_id, source_type, source_id, relationship, signal, state
FROM public.trail_content_suggestions
WHERE state='pending' OR decided_at > statement_timestamp() - interval '2160 hours';
REVOKE ALL ON public.trail_suggestions_for_decision FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.trail_suggestions_for_decision TO service_role;

-- The final decision checks the locked row; an expired result replays as unknown.
CREATE OR REPLACE FUNCTION public.trail_decide_suggestion(
  p_suggestion_id uuid, p_owner_id uuid, p_decision text
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog, public SET timezone='UTC'
AS $fn$
DECLARE
  suggestion public.trail_content_suggestions%ROWTYPE;
  terminal text;
BEGIN
  IF p_decision NOT IN ('accept', 'decline') OR p_decision IS NULL THEN
    RAISE EXCEPTION 'invalid Trail suggestion decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO suggestion FROM public.trail_content_suggestions
    WHERE id = p_suggestion_id AND owner_id = p_owner_id
      AND (state = 'pending' OR decided_at > statement_timestamp() - interval '2160 hours')
    FOR UPDATE;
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

-- Keep the documented hold on the original record and project only assigned,
-- minimized audit fields. Apply expiry before the result limit.
CREATE OR REPLACE FUNCTION public.read_trail_admin_audit(p_staff uuid,p_trail uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' AS $fn$
DECLARE events jsonb;
BEGIN
  IF NOT public.trail_admin_audit_assigned(p_staff,p_trail) THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('action',a.action,'subject_kind',a.subject_kind,'subject_id',a.subject_id,
    'related_id',a.related_id,'actor_user_id',a.actor_user_id,'created_at',a.created_at,'reason',a.reason,
    'outcome',public.trail_audit_outcome(a.action,a.detail))) ORDER BY a.created_at DESC,a.id DESC) INTO events
  FROM (SELECT e.* FROM public.discovery_admin_audit_events e
        WHERE e.subject_id=p_trail::text AND e.subject_kind IN ('trail','trail_edge')
          AND (e.created_at + interval '12 months' > statement_timestamp()
               OR EXISTS (SELECT 1 FROM public.discovery_admin_audit_holds h WHERE h.audit_id=e.id))
        ORDER BY e.created_at DESC,e.id DESC LIMIT 200) a;
  RETURN jsonb_build_object('outcome','read','events',coalesce(events,'[]'::jsonb));
END;
$fn$;
COMMIT;
