-- Provisional post-batch change. Drain previous timer writers and schedulers
-- before installation. No historical missed session is assumed to owe alerts.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE public.safe_return_pending_alerts (
  session_id uuid NOT NULL REFERENCES public.safe_return_sessions(id) ON DELETE CASCADE,
  missed_at timestamptz NOT NULL,
  audience text NOT NULL CHECK (audience IN ('traveller','trustedCircle','host','crew')),
  retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  PRIMARY KEY (session_id, audience)
);
ALTER TABLE public.safe_return_pending_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.safe_return_pending_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE, UPDATE (retry_at, attempt) ON public.safe_return_pending_alerts TO service_role;
CREATE INDEX safe_return_pending_due ON public.safe_return_pending_alerts (retry_at,session_id,audience);

CREATE FUNCTION public.capture_safe_return_miss() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  -- Confirm or extend a missed session. Cancellation is available only before a miss.
  DELETE FROM public.safe_return_pending_alerts WHERE session_id = NEW.id;
  IF OLD.status = 'active' AND NEW.status = 'missed' THEN
    INSERT INTO public.safe_return_pending_alerts(session_id,missed_at,audience)
      SELECT NEW.id, NEW.last_prompt_at, a.name FROM (VALUES
        ('traveller',true),
        ('trustedCircle',NEW.escalation_level >= 1 AND NEW.trusted_circle_enabled),
        ('host',NEW.escalation_level >= 3 AND NEW.notify_host_enabled AND NEW.trip_id IS NOT NULL),
        ('crew',NEW.escalation_level >= 3 AND NEW.notify_trip_crew_enabled AND NEW.trip_id IS NOT NULL)
      ) AS a(name,enabled) WHERE a.enabled;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.capture_safe_return_miss() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER safe_return_capture_miss AFTER UPDATE OF status ON public.safe_return_sessions
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND (OLD.status='missed' OR (NEW.status='missed' AND current_user IN ('postgres','service_role'))))
  EXECUTE FUNCTION public.capture_safe_return_miss();
NOTIFY pgrst,'reload schema';
COMMIT;
