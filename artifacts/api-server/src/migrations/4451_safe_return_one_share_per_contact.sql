-- One active Safe Return share per contact.
--
-- Owner decision, 22 December 2026 (final on 27 December): a second share to the same contact replaces the first.
-- The server reads the session and the contact, then inserts the share. Either can change in between, and two
-- shares to one contact both stay active. This trigger checks both again under lock, in the transaction of the
-- insert, and ends the earlier share there. A refused or failed insert changes nothing.
--
-- "The same contact" is the same contact row or the same person, within one session.
-- The server needs no new call: without this file the same insert behaves as before. An older server that is
-- refused answers that the share did not start.
-- Shares that are doubled today are left alone. Those the server made end within four hours, and the next share
-- to that contact ends them. No stored row changes here.
-- Needs 0167. It uses no new privilege and is not callable by a client. Server and database can go in either order.
-- Rollback: db/rollback/2026-12-27-4451-safe-return-one-share-per-contact-rollback.sql, after the one of 4452.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.safe_return_live_shares') IS NULL OR to_regclass('public.safe_return_sessions') IS NULL
     OR to_regclass('public.safe_return_contacts') IS NULL OR to_regclass('public.safe_return_events') IS NULL THEN
    RAISE EXCEPTION 'the Safe Return tables of 0167 are missing';
  END IF;
  IF to_regprocedure('public.start_safe_return_share()') IS NOT NULL THEN
    RAISE EXCEPTION 'start_safe_return_share is already installed';
  END IF;
END
$guard$;

CREATE FUNCTION public.start_safe_return_share()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  timer public.safe_return_sessions;
  friend public.safe_return_contacts;
  at_end timestamptz;
BEGIN
  -- Under a fixed snapshot a start that waited for another one would not see the share it left.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'A location share needs READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  -- Session first, then contact, then shares. Every way to close a session updates this row, and so waits here
  -- or is waited for. A second start on the session waits here as well.
  SELECT * INTO timer FROM public.safe_return_sessions WHERE id=NEW.session_id FOR NO KEY UPDATE;
  IF NOT FOUND OR timer.user_id IS DISTINCT FROM NEW.user_id OR timer.live_share_enabled IS NOT TRUE
     OR timer.status NOT IN ('pending','active','missed') THEN
    RAISE EXCEPTION 'safe_return_share_refused' USING ERRCODE='PT409', DETAIL='session';
  END IF;
  SELECT * INTO friend FROM public.safe_return_contacts
    WHERE id=NEW.recipient_contact_id AND session_id=NEW.session_id FOR SHARE;
  IF NOT FOUND OR friend.can_receive_live_location IS NOT TRUE
     OR friend.contact_user_id IS DISTINCT FROM NEW.recipient_user_id THEN
    RAISE EXCEPTION 'safe_return_share_refused' USING ERRCODE='PT409', DETAIL='contact';
  END IF;
  at_end:=clock_timestamp();
  WITH ended AS (
    UPDATE public.safe_return_live_shares s
       SET status=CASE WHEN s.expires_at<at_end THEN 'expired' ELSE 'stopped' END,
           stopped_at=CASE WHEN s.expires_at<at_end THEN s.stopped_at ELSE at_end END
     WHERE s.session_id=NEW.session_id AND s.status='active' AND s.id<>NEW.id
       AND (s.recipient_contact_id=NEW.recipient_contact_id OR s.recipient_user_id=NEW.recipient_user_id)
    RETURNING s.id,s.user_id,s.status
  )
  INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata)
    SELECT NEW.session_id,e.user_id,
           CASE e.status WHEN 'expired' THEN 'live_share_expired' ELSE 'live_share_stopped' END,
           jsonb_build_object('shareId',e.id)||CASE e.status WHEN 'expired' THEN '{}'::jsonb
             ELSE jsonb_build_object('reason','replaced','replacedBy',NEW.id) END
      FROM ended e;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.start_safe_return_share() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER start_safe_return_share BEFORE INSERT ON public.safe_return_live_shares
  FOR EACH ROW WHEN (NEW.status='active') EXECUTE FUNCTION public.start_safe_return_share();
DO $post$
BEGIN
  IF has_function_privilege('anon','public.start_safe_return_share()','EXECUTE')
     OR has_function_privilege('authenticated','public.start_safe_return_share()','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4451): a client can call the check of a share';
  END IF;
END $post$;
COMMIT;
