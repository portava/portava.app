-- Prefer a working member before a suspended or banned successor.
-- Only the selection rule changes. Existing group membership stays in place.
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.telegraph_keep_group_host(uuid)'::regprocedure)
      NOT IN ('1a4fde66146a78c61b8035bdab444c62','095a3e372b808e6bea158000ecfc09d7') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4499): unrecognized host selection rule';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.telegraph_keep_group_host(p_thread_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE next_host uuid; line uuid[]; patience text:=current_setting('lock_timeout');
BEGIN
  IF NOT EXISTS (SELECT FROM public.message_threads WHERE id=p_thread_id AND thread_type='group') THEN RETURN NULL; END IF;
  -- Two hosts who leave at once: the second one waits here and then sees that the first is gone.
  PERFORM pg_advisory_xact_lock(hashtextextended('telegraph_group_host:'||p_thread_id,0));
  IF EXISTS (SELECT FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND role='admin') THEN RETURN NULL; END IF;
  FOR attempt IN 1..2 LOOP
    -- Who may follow: the members with a working account who are not muted. Only when the group has none, the next best, and
    -- of those a member whose ban or suspension has no end comes last. r.ends is the end of what is in force now.
    SELECT array_agg(q.user_id ORDER BY q.joined_at,q.user_id) INTO line FROM (
      SELECT m.user_id,m.joined_at,rank() OVER (ORDER BY (p.account_status='active' AND r.ends IS NULL) IS TRUE DESC,s.user_id IS NULL DESC,(r.ends='infinity') IS TRUE) AS kind
        FROM public.message_thread_members m LEFT JOIN public.profiles p ON p.id=m.user_id
        LEFT JOIN public.telegraph_thread_member_mutes s ON s.thread_id=m.thread_id AND s.user_id=m.user_id AND (s.muted_until IS NULL OR s.muted_until>clock_timestamp())
        CROSS JOIN LATERAL (SELECT max(coalesce(expires_at,'infinity')) AS ends FROM public.user_account_states
          WHERE user_id=m.user_id AND state IN ('banned','suspended') AND (expires_at IS NULL OR expires_at>clock_timestamp())) r
        WHERE m.thread_id=p_thread_id AND m.left_at IS NULL) q WHERE q.kind=1;
    -- The first of them whose row is free. This transaction holds the row of the one who leaves, and whoever holds the rows of
    -- the others may be waiting for that one, so nobody is waited for while one of them is free.
    SELECT user_id INTO next_host FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND user_id=ANY(line)
      ORDER BY joined_at,user_id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED;
    IF FOUND THEN
      UPDATE public.message_thread_members SET role='admin' WHERE thread_id=p_thread_id AND user_id=next_host;
      RETURN next_host;
    END IF;
    -- None of them is free: one wait for the first, shorter than deadlock_timeout. Somebody who is muted or whose account does
    -- not work is not taken instead, because a host stays host. When the wait was in vain, this transaction does not wait again
    -- in its other groups, because the waits would add up.
    EXIT WHEN attempt=2 OR current_setting('telegraph.no_host_was_free',true)='yes';
    BEGIN
      PERFORM set_config('lock_timeout','500ms',true);
      PERFORM FROM public.message_thread_members WHERE thread_id=p_thread_id AND left_at IS NULL AND user_id=line[1] FOR NO KEY UPDATE;
      PERFORM set_config('lock_timeout',patience,true);
    EXCEPTION WHEN lock_not_available THEN PERFORM set_config('telegraph.no_host_was_free','yes',true);
    END;
  END LOOP;
  RETURN NULL;
END;
$$;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.telegraph_keep_group_host(uuid)'::regprocedure) IS DISTINCT FROM '095a3e372b808e6bea158000ecfc09d7'
     OR has_function_privilege('anon','public.telegraph_keep_group_host(uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.telegraph_keep_group_host(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4499): incorrect host rule or client access';
  END IF;
END $post$;
COMMIT;
