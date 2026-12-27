-- Takes back 4421_account_table_doors.sql: five guards and two lines of trip_kernel_execute get the text that they had,
-- two row rules want the person in every row again, and two columns, five functions and four triggers go. Nothing else. No
-- row that a deletion changed comes back.
--
-- It refuses for one reason. Once a deletion has kept a measure without the person it was about, or a circle's chat without
-- its owner, the old rule does not allow that row. It names the columns and takes back nothing. Only somebody who decides
-- what happens to those rows can go further.
--
-- Afterwards the question before the claim says no for the six tables again. A deletion with a yes for one of them does not
-- start, and one that is running stops at that table, before the identity goes. A group or a meeting point that has lost
-- its founder by then can be ended by everybody on the trip. Run this before the rollback of account_table_rulings, which
-- asks for it.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $refuse$
DECLARE c record; there boolean; kept text[] := '{}';
BEGIN
  FOR c IN SELECT a.attrelid::regclass::text AS tab,CASE a.attrelid WHEN 'public.moderation_actions'::regclass THEN 'target_user_id' ELSE 'circle_owner_id' END AS col FROM pg_attribute a
    WHERE a.attrelid IN ('public.moderation_actions'::regclass,'public.message_threads'::regclass) AND a.attname='person_left' AND NOT a.attisdropped ORDER BY 1 DESC LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE person_left)',c.tab) INTO there;
    IF there THEN kept := kept||format('%s.%s',c.tab,c.col); END IF;
  END LOOP;
  IF kept<>'{}' THEN RAISE EXCEPTION 'ROLLBACK REFUSED (account_table_doors): there are rows without their person in %',array_to_string(kept,', ')
    USING HINT='A deletion kept them. Nothing was taken back. Decide what happens to these rows first, or leave the migration in place.'; END IF;
END $refuse$;

CREATE OR REPLACE FUNCTION public.canonical_events_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  RAISE EXCEPTION
    'canonical_events is an append-only ingestion spine: % is not permitted', TG_OP;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.discovery_admin_audit_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'discovery_admin_audit_events is append-only (%)', TG_OP USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.trip_reservation_events_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  RAISE EXCEPTION 'trip_reservation_events is append-only (Trips spec §15.4): % refused', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.trip_reservation_events_no_direct_delete() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.trip_reservations r WHERE r.id = OLD.reservation_id) THEN
    RAISE EXCEPTION 'trip_reservation_events is append-only (Trips spec §15.4): DELETE refused while the reservation exists'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.trip_events_refuse_update() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $fn$
BEGIN
  -- 3976: the one UPDATE allowed is the redaction: every column but
  -- payload_json unchanged, and payload_json exactly the forced minimisation
  -- of the old one. Nothing else can be written through this.
  IF (to_jsonb(NEW) - 'payload_json') = (to_jsonb(OLD) - 'payload_json')
     AND NEW.payload_json = public.trip_event_minimised(OLD.type, OLD.payload_json, true) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'trip_events is append-only: UPDATE refused (event_id=%)', OLD.event_id
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

DO $patch$
DECLARE e record; body text;
BEGIN
  FOR e IN SELECT * FROM (VALUES ('IF v_uid IS DISTINCT FROM v_actor AND NOT (v_is_owner','IF v_uid <> v_actor AND NOT (v_is_owner'),
      ('IF v_cp.created_by IS DISTINCT FROM v_actor AND NOT (v_is_owner','IF v_cp.created_by <> v_actor AND NOT (v_is_owner')) v(new_text,old_text) LOOP
    body := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
    IF strpos(body,e.new_text)>0 THEN EXECUTE replace(body,e.new_text,e.old_text); END IF;
  END LOOP;
END $patch$;

DROP TRIGGER IF EXISTS trip_lost_organizer ON public.trips;
DROP TRIGGER IF EXISTS circle_chat_lost_owner ON public.message_threads;
DROP TRIGGER IF EXISTS account_table_ruling_person_left ON public.message_threads;
DROP TRIGGER IF EXISTS account_table_ruling_person_left ON public.moderation_actions;
DROP FUNCTION IF EXISTS public.account_table_doors_ready();
DROP FUNCTION IF EXISTS public.trip_lost_organizer();
DROP FUNCTION IF EXISTS public.circle_chat_lost_owner();
DROP FUNCTION IF EXISTS public.account_table_ruling_person_left();
DROP FUNCTION IF EXISTS public.account_table_ruling_doors();

DO $rules$
DECLARE c record; now_is text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
      ('moderation_actions','moderation_actions_terminal_target',$d$ OR person_left))$d$,'))'),
      ('message_threads','chk_thread_context',$d$((circle_owner_id IS NOT NULL) OR person_left)$d$,$d$(circle_owner_id IS NOT NULL)$d$)) v(tab,rule,opened,closed) LOOP
    SELECT pg_get_constraintdef(oid) INTO now_is FROM pg_constraint WHERE conrelid=format('public.%I',c.tab)::regclass AND conname=c.rule;
    CONTINUE WHEN strpos(now_is,c.opened)=0;
    EXECUTE format('ALTER TABLE public.%1$I DROP CONSTRAINT %2$I, ADD CONSTRAINT %2$I %3$s',c.tab,c.rule,replace(now_is,c.opened,c.closed));
    EXECUTE format('ALTER TABLE public.%I DROP COLUMN person_left',c.tab);
  END LOOP;
END $rules$;
DELETE FROM public.schema_migration_ledger WHERE filename='4421_account_table_doors.sql';
COMMIT;
