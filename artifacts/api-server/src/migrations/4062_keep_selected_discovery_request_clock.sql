-- A cleanup pause can change the worker switch while the selected event-time
-- policy continues to bound reads, late arrivals and replays. A legacy
-- installation keeps its original clock until the testing policy is selected.
BEGIN;

CREATE FUNCTION public.keep_selected_discovery_request_clock() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.flag IS DISTINCT FROM OLD.flag
    OR NEW.metadata->>'clock' IS DISTINCT FROM 'served_at' THEN
    RAISE EXCEPTION 'The selected event clock is required by the request-log testing policy; pause cleanup with enabled=false'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.keep_selected_discovery_request_clock()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER keep_selected_discovery_request_clock
  BEFORE UPDATE OF flag, metadata OR DELETE ON public.feature_flags
  FOR EACH ROW WHEN (OLD.flag = 'discovery_serve_log_retention_enabled' AND OLD.metadata->>'clock' = 'served_at')
  EXECUTE FUNCTION public.keep_selected_discovery_request_clock();

COMMIT;
