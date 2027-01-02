-- Rollback of artifacts/api-server/src/migrations/4477_layover_decisions.sql.
--
-- The server may run on: without the functions it looks first and writes afterwards, as it does before 4477. The faults come
-- back with this: a double tap can start a layover twice or put an idea into the plan twice, a late delay report can stand on
-- top of a cancellation, and a layover gets no second Safe Return timer after one that was used.
--
-- It refuses while a layover has more than one Safe Return timer on record: the key from before 4477 has room for one. The
-- older links say when a return was started and exist nowhere else, so removing them is the owner's decision and not this
-- file's. To see them:
--   SELECT layover_session_id,count(*) FROM public.layover_safe_return_links GROUP BY 1 HAVING count(*)>1;
-- It also refuses when a function is no longer the text of 4477: a later migration changed it, undo that one first.
-- No row is changed. Afterwards 4477 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record; installed text; many bigint;
BEGIN
  IF to_regprocedure('public.layover_plan_stop_write(uuid,uuid,jsonb,integer)') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4477): it is not installed';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.layover_session_start(uuid,jsonb,jsonb)','bdd7dda6b8391fcfa605a66ff0824124'),
      ('public.layover_plan_stop_write(uuid,uuid,jsonb,integer)','85f3ebc2ef10369d8115056bc6a74c3a'),
      ('public.layover_disruption_record(uuid,uuid,uuid,jsonb)','6644264e790e174847472da0dec0e8d2'),
      ('public.layover_safe_return_link_next(jsonb)','b7d78a98f3f3ce7d4e8f465a0b7a9e43'),
      ('public.layover_safe_return_link_guard()','1c822cb35e08424c26600d4a61b4b94c')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION 'ROLLBACK REFUSED (4477): % is not the text of 4477 (found %)',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
  LOCK TABLE public.layover_safe_return_links IN ACCESS EXCLUSIVE MODE;
  SELECT count(*) INTO many FROM (SELECT FROM public.layover_safe_return_links GROUP BY layover_session_id HAVING count(*)>1) l;
  IF many>0 THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4477): % layover(s) have more than one Safe Return timer on record (see the head of this file). Nothing was changed.',many; END IF;
END
$guard$;
DROP FUNCTION public.layover_session_start(uuid,jsonb,jsonb);
DROP FUNCTION public.layover_plan_stop_write(uuid,uuid,jsonb,integer);
DROP FUNCTION public.layover_disruption_record(uuid,uuid,uuid,jsonb);
DROP FUNCTION public.layover_safe_return_link_next(jsonb);
ALTER TABLE public.layover_safe_return_links DROP CONSTRAINT layover_safe_return_links_pkey,
  ADD CONSTRAINT layover_safe_return_links_pkey PRIMARY KEY (layover_session_id);
DROP INDEX public.layover_safe_return_links_layover_idx;

-- The text of 3893.
CREATE OR REPLACE FUNCTION public.layover_safe_return_link_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.layover_sessions WHERE id=NEW.layover_session_id AND user_id=NEW.user_id)
     OR NOT EXISTS (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND user_id=NEW.user_id) THEN
    RAISE EXCEPTION 'layover_safe_return_owner_mismatch';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND status='pending' AND timer_end_at=NEW.certified_deadline)
       OR NEW.return_started_at IS NOT NULL THEN RAISE EXCEPTION 'layover_safe_return_reservation_invalid'; END IF;
  ELSE
    IF NEW.layover_session_id<>OLD.layover_session_id OR NEW.safe_return_session_id<>OLD.safe_return_session_id
       OR NEW.user_id<>OLD.user_id OR NEW.created_at<>OLD.created_at OR NEW.certified_deadline>OLD.certified_deadline
       OR (OLD.return_started_at IS NOT NULL AND NEW.return_started_at IS DISTINCT FROM OLD.return_started_at) THEN
      RAISE EXCEPTION 'layover_safe_return_link_immutable';
    END IF;
    IF NEW.return_started_at IS DISTINCT FROM OLD.return_started_at AND NOT EXISTS
       (SELECT 1 FROM public.safe_return_sessions WHERE id=NEW.safe_return_session_id AND status='active' AND timer_start_at=NEW.return_started_at) THEN
      RAISE EXCEPTION 'layover_safe_return_start_not_observed';
    END IF;
    IF NEW.certified_deadline<OLD.certified_deadline THEN
      UPDATE public.safe_return_sessions SET timer_end_at=least(timer_end_at,NEW.certified_deadline), updated_at=now()
        WHERE id=NEW.safe_return_session_id AND status IN ('pending','active','missed');
    END IF;
  END IF;
  RETURN NEW;
END $fn$;
DO $receipt$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.layover_safe_return_link_guard()'::regprocedure)<>'106e4be3129cfb9ee8874b1a58a29e37' THEN
    RAISE EXCEPTION 'ROLLBACK FAILED (4477): the guard is not the text of 3893';
  END IF;
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4477_layover_decisions.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
