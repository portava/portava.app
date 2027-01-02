-- Owner decision, 27 December 2026: every location share has an end time.
--
-- The server has always written one, between five minutes and four hours after the start. But the column of 0167 takes
-- NULL, and a share stored without an end was shown to its contact for ever. A crew share has its end by NOT NULL.
--
-- An open share without an end stops here. Four ways were weighed:
--   Give it an end now, or some hours after its start. Both store a time that nobody agreed to, and the second one
--     goes on showing the area.
--   Leave the row and refuse it only when it is read. The row stays "active" for whatever reads it next.
--   Delete it. That takes the history away.
--   Stop it (taken): status and stopped_at, as the person's own stop writes them. The end time stays empty, the row
--     stays, and an event says why. It is the soonest end of the four.
-- The person can start a new share, which has an end. Closed shares do not change, also those without an end.
--
-- Needs 0167. The server may be deployed before or after: every version of it writes an end time, and the version that
-- comes with this file refuses a share without one by itself.
-- It adds no function and no privilege.
-- Rollback: db/rollback/2026-12-27-4450-safe-return-share-end-time-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.safe_return_live_shares') IS NULL OR to_regclass('public.safe_return_events') IS NULL THEN
    RAISE EXCEPTION 'the Safe Return tables of 0167 are missing';
  END IF;
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.safe_return_live_shares'::regclass
      AND conname='safe_return_live_shares_active_has_end') THEN
    RAISE EXCEPTION 'the end time of a location share is already required';
  END IF;
END
$guard$;

-- No share starts or ends between the stop and the check.
LOCK TABLE public.safe_return_live_shares IN SHARE ROW EXCLUSIVE MODE;
WITH stopped AS (
  UPDATE public.safe_return_live_shares SET status='stopped',stopped_at=clock_timestamp()
    WHERE status='active' AND expires_at IS NULL
    RETURNING id,session_id,user_id
)
INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata)
  SELECT session_id,user_id,'live_share_stopped',jsonb_build_object('shareId',id,'reason','no_end_time') FROM stopped;

ALTER TABLE public.safe_return_live_shares ADD CONSTRAINT safe_return_live_shares_active_has_end
  CHECK (status<>'active' OR expires_at IS NOT NULL);
COMMIT;
