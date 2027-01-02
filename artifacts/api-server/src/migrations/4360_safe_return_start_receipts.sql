-- Keep a start fact in the SAME transaction as the pending -> active update.
-- The existing writer still attempts its normal event. The scheduler repairs
-- interrupted publication only. No backfill, contact data or alert delivery.
-- Drain before rollback (scripts/rollback/4360_safe_return_start_receipts.sql).
BEGIN;
SET LOCAL lock_timeout = '3s';

-- A drained rollback retains published receipts for reapplication.
CREATE TABLE IF NOT EXISTS public.safe_return_start_receipts (
  session_id uuid PRIMARY KEY REFERENCES public.safe_return_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  deadline timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_attempt_at timestamptz,
  published_event_id uuid UNIQUE
);
ALTER TABLE public.safe_return_start_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safe_return_start_receipts FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS safe_return_start_pending ON public.safe_return_start_receipts
  (last_attempt_at NULLS FIRST, recorded_at, session_id) WHERE published_event_id IS NULL;

CREATE FUNCTION public.capture_safe_return_start() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  INSERT INTO public.safe_return_start_receipts(session_id,user_id,started_at,deadline)
    VALUES (NEW.id, NEW.user_id, NEW.timer_start_at, NEW.timer_end_at);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.capture_safe_return_start() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER safe_return_capture_start AFTER UPDATE ON public.safe_return_sessions
  FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status='active')
  EXECUTE FUNCTION public.capture_safe_return_start();

-- Serialize the ordinary writer with recovery. A duplicate may arrive after
-- the worker has published. Mark publication only AFTER an actual insertion,
-- so an error, rollback, or suppressed insert leaves the receipt retryable.
CREATE FUNCTION public.bind_safe_return_start_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  receipt public.safe_return_start_receipts;
BEGIN
  IF TG_WHEN = 'BEFORE' THEN
    SELECT * INTO receipt FROM public.safe_return_start_receipts
      WHERE session_id=NEW.session_id FOR UPDATE;
    IF NOT FOUND THEN RETURN NEW; END IF; -- in-flight start predating the migration
    IF receipt.user_id <> NEW.user_id THEN
      RAISE EXCEPTION 'Safe Return start owner mismatch' USING ERRCODE='check_violation';
    END IF;
    IF receipt.published_event_id IS NOT NULL THEN RETURN NULL; END IF;
    NEW.created_at := receipt.recorded_at;
  ELSE
    UPDATE public.safe_return_start_receipts SET published_event_id=NEW.id
      WHERE session_id=NEW.session_id AND user_id=NEW.user_id AND published_event_id IS NULL;
    -- Multiple rows of the same statement can run BEFORE triggers before
    -- any AFTER trigger. Reject a second claim in that case as well.
    IF NOT FOUND AND EXISTS (
      SELECT FROM public.safe_return_start_receipts WHERE session_id=NEW.session_id
    ) THEN
      RAISE EXCEPTION 'Safe Return start already recorded' USING ERRCODE='unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.bind_safe_return_start_event() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER safe_return_lock_start_event BEFORE INSERT ON public.safe_return_events
  FOR EACH ROW WHEN (NEW.event_type='session_started')
  EXECUTE FUNCTION public.bind_safe_return_start_event();
CREATE TRIGGER safe_return_note_start_event AFTER INSERT ON public.safe_return_events
  FOR EACH ROW WHEN (NEW.event_type='session_started')
  EXECUTE FUNCTION public.bind_safe_return_start_event();

-- A failed row moves behind untouched work. A cancelled or checked-in session
-- still started. Neither status nor any notification is ever written here.
CREATE FUNCTION public.publish_safe_return_starts() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  receipt public.safe_return_start_receipts;
  published integer := 0;
  failed integer := 0;
BEGIN
  FOR receipt IN
    SELECT * FROM public.safe_return_start_receipts
    WHERE published_event_id IS NULL
    ORDER BY last_attempt_at NULLS FIRST, recorded_at, session_id
    LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata)
        VALUES (receipt.session_id,receipt.user_id,'session_started','{}');
      IF NOT FOUND OR NOT EXISTS (
        SELECT FROM public.safe_return_start_receipts
        WHERE session_id=receipt.session_id AND published_event_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'Safe Return start event not recorded';
      END IF;
      published := published + 1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.safe_return_start_receipts SET last_attempt_at=clock_timestamp()
        WHERE session_id=receipt.session_id;
      failed := failed + 1;
    END;
  END LOOP;
  RETURN jsonb_build_object('published',published,'failed',failed);
END
$fn$;
REVOKE ALL ON FUNCTION public.publish_safe_return_starts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_safe_return_starts() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
