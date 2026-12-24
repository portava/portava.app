-- PROPOSAL, not a migration. No number is claimed: the release assigns one, after account_table_rulings.sql, which it needs.
-- Nothing applies this file except the database tests of these rulings.
--
-- Six tables refuse a change that the owner can say yes to. Here each of them lets through exactly that change, for one
-- person, while apply_account_table_ruling makes it. Everything else is refused as before, by the same rule and with the
-- same words. Until then the question before the claim says no for these tables, so no deletion gets stuck at one of them.
-- And a trip, a group or a meeting point that stays without its organizer does not stand open to everybody.
--
--   canonical_events         a row that names the person goes, or loses actor_id, subject_kind, subject_id and payload
--   trend_integrity_reviews  loses reviewed_by
--   trip_reservation_events  loses actor_user_id
--   trip_events              loses actor_user_id, or has the number where the person stood in payload_json
--   moderation_actions       a measure stays without the person it was about
--   message_threads          a circle's chat stays without its owner
--   trips                    a public trip that loses its organizer becomes private in the same moment
--
-- THE KEY. For the time of one statement that function writes into account_table_ruling_now who is leaving, and which
-- table it is changing. Only the owner of these functions can write there or read it, and no other transaction ever sees
-- the row. A guard that may not read the table, or finds nothing in it, refuses. A setting would not be enough: the server
-- can set one itself.
--
-- One thing here is a repair and works at once, also without a yes: the history of a reservation goes with its trip,
-- whichever of the two keys the database made first.
--
-- One guard of the same kind is opened somewhere else. Whoever answered a request to join an event, or confirmed a guest,
-- cannot be deleted before fixtures/eventManagerErasureProposal.sql is applied. account_table_doors_ready() asks for both.
--
-- Rollback: account_table_doors.rollback.sql, before the one of account_table_rulings.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $guard$
DECLARE c record; body text;
BEGIN
  IF to_regclass('public.account_table_ruling_now') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (account_table_doors): account_table_rulings.sql is not applied'; END IF;
  -- Each of these is written out again below, so it has to be the text that was read, or the one of this file.
  FOR c IN SELECT * FROM (VALUES ('canonical_events_append_only','3bdbf1f2e8abf571fd4e138b9f64620d','account_table_ruling_now'),('discovery_admin_audit_append_only','5d1ac29d8b28eea6f8cda6f053b6bfdb','account_table_ruling_now'),
      ('trip_reservation_events_append_only','dd8442fe36456142a03af818ee985c79','account_table_ruling_now'),('trip_reservation_events_no_direct_delete','ae2eeee60777287a62a7a47ed7ff7c99','public.trips'),('trip_events_refuse_update','5fb0235b9dbb95d8d8b8a1007b7dcf88','account_table_ruling_now')) v(name,known,door) LOOP
    SELECT p.prosrc INTO body FROM pg_proc p WHERE p.oid=to_regprocedure(format('public.%I()',c.name));
    IF body IS NULL OR (md5(body)<>c.known AND strpos(body,c.door)=0) THEN RAISE EXCEPTION 'PRECONDITION FAILED (account_table_doors): % is not the text that this file was written for',c.name; END IF;
  END LOOP;
END $guard$;

-- ── 1. Four guards that refuse every change ──────────────────────────────────
-- Each asks for the row first, and compares the whole row: nothing but the named columns may differ.
CREATE OR REPLACE FUNCTION public.canonical_events_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  IF TG_OP<>'TRUNCATE' AND has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    IF TG_LEVEL='STATEMENT' THEN
      -- The rows are asked about one by one.
      IF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='canonical_events') THEN RETURN NULL; END IF;
    ELSIF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='canonical_events' AND strpos(lower(to_jsonb(OLD)::text),n.user_id::text)>0) THEN
      IF TG_OP='DELETE' THEN RETURN OLD; END IF;
      IF to_jsonb(NEW)=to_jsonb(OLD)||'{"actor_id":null,"subject_kind":null,"subject_id":null}'||jsonb_build_object('payload',NEW.payload) AND NEW.payload IN ('{}','[]') THEN RETURN NEW; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION
    'canonical_events is an append-only ingestion spine: % is not permitted', TG_OP;
END;
$fn$;

-- It guards trend_integrity_reviews and no other table. Its message names the one it was first written for.
CREATE OR REPLACE FUNCTION public.discovery_admin_audit_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND TG_TABLE_NAME='trend_integrity_reviews' AND has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    IF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='trend_integrity_reviews' AND n.user_id=OLD.reviewed_by
      AND to_jsonb(NEW)=to_jsonb(OLD)||'{"reviewed_by":null}') THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'discovery_admin_audit_events is append-only (%)', TG_OP USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.trip_reservation_events_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    IF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='trip_reservation_events' AND n.user_id=OLD.actor_user_id
      AND to_jsonb(NEW)=to_jsonb(OLD)||'{"actor_user_id":null}') THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'trip_reservation_events is append-only (Trips spec §15.4): % refused', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.trip_events_refuse_update() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $fn$
BEGIN
  -- 3976: the one UPDATE allowed is the redaction: every column but
  -- payload_json unchanged, and payload_json exactly the forced minimisation
  -- of the old one. Nothing else can be written through this.
  IF (to_jsonb(NEW) - 'payload_json') = (to_jsonb(OLD) - 'payload_json')
     AND NEW.payload_json = public.trip_event_minimised(OLD.type, OLD.payload_json, true) THEN
    RETURN NEW;
  END IF;
  -- And while a person leaves for good: their name, or their id in the payload where the number takes its place.
  IF has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    IF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='trip_events' AND (
      (n.user_id=OLD.actor_user_id AND to_jsonb(NEW)=to_jsonb(OLD)||'{"actor_user_id":null}')
      OR to_jsonb(NEW)=to_jsonb(OLD)||jsonb_build_object('payload_json',regexp_replace(OLD.payload_json::text,n.user_id::text,n.number::text,'gi')::jsonb))) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'trip_events is append-only: UPDATE refused (event_id=%)', OLD.event_id
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

-- ── 2. The history of a reservation goes with its trip ───────────────────────
-- A trip that goes takes both along. If its key to the history was made first, the reservation is still there then, and the
-- whole trip was refused. The trip itself is gone in that moment. Whoever deletes the history directly has both.
CREATE OR REPLACE FUNCTION public.trip_reservation_events_no_direct_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.trip_reservations r WHERE r.id = OLD.reservation_id)
    AND EXISTS (SELECT 1 FROM public.trips t WHERE t.id = OLD.trip_id) THEN
    RAISE EXCEPTION 'trip_reservation_events is append-only (Trips spec §15.4): DELETE refused while the reservation exists'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$fn$;

-- ── 3. Two row rules that need the person ────────────────────────────────────
-- A measure needs somebody it is about, and a circle's chat an owner. An ordinary row without them is still refused. The new
-- column says that the person was there and left, and nothing can write it but this trigger: whatever a statement says about
-- it, it is worked out here. The argument is the column that names the person.
CREATE OR REPLACE FUNCTION public.account_table_ruling_person_left() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  IF TG_OP='INSERT' OR to_jsonb(NEW)->>TG_ARGV[0] IS NOT NULL THEN NEW.person_left := false; RETURN NEW; END IF;
  NEW.person_left := OLD.person_left;
  IF NOT OLD.person_left AND has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    NEW.person_left := EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name=TG_TABLE_NAME AND n.user_id::text=to_jsonb(OLD)->>TG_ARGV[0]);
  END IF;
  RETURN NEW;
END;
$fn$;

DO $rules$
DECLARE
  target CONSTANT text := $d$CHECK (((target_user_id IS NOT NULL) OR (action_type = 'account_permanent_deletion_reconciled'::text)))$d$;
  target_left CONSTANT text := $d$CHECK (((target_user_id IS NOT NULL) OR (action_type = 'account_permanent_deletion_reconciled'::text) OR person_left))$d$;
  -- Only the part about circles is changed. The rule keeps every other kind of chat that it has by now.
  owned CONSTANT text := $d$((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL))$d$;
  owner_left CONSTANT text := $d$((thread_type = 'circle'::text) AND ((circle_owner_id IS NOT NULL) OR person_left) AND (trip_id IS NULL))$d$;
  now_is text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO now_is FROM pg_constraint WHERE conrelid='public.moderation_actions'::regclass AND conname='moderation_actions_terminal_target';
  IF now_is=target THEN
    ALTER TABLE public.moderation_actions ADD COLUMN person_left boolean NOT NULL DEFAULT false;
    EXECUTE 'ALTER TABLE public.moderation_actions DROP CONSTRAINT moderation_actions_terminal_target, ADD CONSTRAINT moderation_actions_terminal_target '||target_left;
  ELSIF now_is IS DISTINCT FROM target_left THEN RAISE EXCEPTION 'PRECONDITION FAILED (account_table_doors): moderation_actions_terminal_target is %',coalesce(now_is,'missing'); END IF;
  SELECT pg_get_constraintdef(oid) INTO now_is FROM pg_constraint WHERE conrelid='public.message_threads'::regclass AND conname='chk_thread_context';
  IF strpos(now_is,owned)>0 THEN
    ALTER TABLE public.message_threads ADD COLUMN person_left boolean NOT NULL DEFAULT false;
    EXECUTE 'ALTER TABLE public.message_threads DROP CONSTRAINT chk_thread_context, ADD CONSTRAINT chk_thread_context '||replace(now_is,owned,owner_left);
  ELSIF strpos(coalesce(now_is,''),owner_left)=0 THEN RAISE EXCEPTION 'PRECONDITION FAILED (account_table_doors): chk_thread_context is %',coalesce(now_is,'missing'); END IF;
END $rules$;
COMMENT ON COLUMN public.moderation_actions.person_left IS 'The person this measure was about deleted the account. Written by a trigger only.';
COMMENT ON COLUMN public.message_threads.person_left IS 'The owner of this circle deleted the account, and the others keep the chat. Written by a trigger only.';
CREATE OR REPLACE TRIGGER account_table_ruling_person_left BEFORE INSERT OR UPDATE OF target_user_id,person_left ON public.moderation_actions
  FOR EACH ROW EXECUTE FUNCTION public.account_table_ruling_person_left('target_user_id');
CREATE OR REPLACE TRIGGER account_table_ruling_person_left BEFORE INSERT OR UPDATE OF circle_owner_id,person_left ON public.message_threads
  FOR EACH ROW EXECUTE FUNCTION public.account_table_ruling_person_left('circle_owner_id');

-- A block between somebody and the owner keeps them out of the circle's chat, also when their seat was never closed: every
-- door of a chat asks for the owner (lib/circleSeat.ts). Without an owner nothing would keep them out. So such a seat is
-- closed in the same moment. The blocks are still there then: they go with the identity.
CREATE OR REPLACE FUNCTION public.circle_chat_lost_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  UPDATE public.message_thread_members m SET left_at=now() WHERE m.thread_id=NEW.id AND m.left_at IS NULL
    AND EXISTS(SELECT 1 FROM public.blocks b WHERE (b.blocker_id=OLD.circle_owner_id AND b.blocked_id=m.user_id) OR (b.blocker_id=m.user_id AND b.blocked_id=OLD.circle_owner_id));
  RETURN NULL;
END;
$fn$;
CREATE OR REPLACE TRIGGER circle_chat_lost_owner AFTER UPDATE OF circle_owner_id ON public.message_threads
  FOR EACH ROW WHEN (NEW.person_left AND NOT OLD.person_left) EXECUTE FUNCTION public.circle_chat_lost_owner();

-- ── 4. A trip, a group and a meeting point without their organizer ───────────
-- Only the organizer can make a public trip private, and it stands on pages that need no account (routes/og.ts,
-- routes/wellKnownShare.ts). So it becomes private in the moment in which the step takes the organizer out. Whoever is on
-- it keeps it. When a key empties the column, because there is no yes, everything is as before.
CREATE OR REPLACE FUNCTION public.trip_lost_organizer() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  IF has_table_privilege('public.account_table_ruling_now','SELECT') THEN
    IF EXISTS(SELECT 1 FROM public.account_table_ruling_now n WHERE n.table_name='trips' AND n.user_id=OLD.owner_id) THEN NEW.visibility := 'private'; END IF;
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE OR REPLACE TRIGGER trip_lost_organizer BEFORE UPDATE OF owner_id ON public.trips
  FOR EACH ROW WHEN (NEW.owner_id IS NULL AND OLD.owner_id IS NOT NULL AND NEW.visibility='public') EXECUTE FUNCTION public.trip_lost_organizer();

-- Who may end a group of the trip or a meeting point (2780, 2794): the person who made it, the organizer and a co-host.
-- `<>` with nobody is not true, so with an empty founder everybody could. Changed in place, so that a newer text of the
-- rest is kept, and one that looks different stops this file.
DO $patch$
DECLARE e record; body text;
BEGIN
  FOR e IN SELECT * FROM (VALUES ('IF v_uid <> v_actor AND NOT (v_is_owner','IF v_uid IS DISTINCT FROM v_actor AND NOT (v_is_owner'),
      ('IF v_cp.created_by <> v_actor AND NOT (v_is_owner','IF v_cp.created_by IS DISTINCT FROM v_actor AND NOT (v_is_owner')) v(old_text,new_text) LOOP
    body := pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
    CONTINUE WHEN strpos(body,e.new_text)>0; -- applied before
    IF length(body)-length(replace(body,e.old_text,''))<>length(e.old_text)
      THEN RAISE EXCEPTION 'PRECONDITION FAILED (account_table_doors): trip_kernel_execute is not the text this was written for: %',e.old_text; END IF;
    EXECUTE replace(body,e.old_text,e.new_text);
  END LOOP;
END $patch$;

-- ── 5. What may be counted on before the claim ───────────────────────────────
-- For account_table_rulings_ready(). For each guard of part 1 the changes that pass: the act, and every column that it
-- writes or, for a removal, looks at.
CREATE OR REPLACE FUNCTION public.account_table_ruling_doors() RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT '{"canonical_events":["delete actor_id","delete subject_id","delete payload","clear actor_id,payload,subject_id,subject_kind"],
    "trend_integrity_reviews":["clear reviewed_by"],"trip_reservation_events":["clear actor_user_id"],"trip_events":["clear actor_user_id","replace payload_json"]}'::pg_catalog.jsonb;
$fn$;
-- For the server, which asks this as well when a table with a yes needs something of this file (`asks` in its proposal).
-- False when a trigger or a rule is missing or off, or when a later migration brought a function back without its line.
CREATE OR REPLACE FUNCTION public.account_table_doors_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT NOT EXISTS(SELECT 1 FROM (VALUES ('canonical_events_append_only','public.account_table_ruling_now'),('discovery_admin_audit_append_only','public.account_table_ruling_now'),
        ('trip_reservation_events_append_only','public.account_table_ruling_now'),('trip_events_refuse_update','public.account_table_ruling_now'),('trip_reservation_events_no_direct_delete','public.trips'),
        ('trip_kernel_execute','v_uid IS DISTINCT FROM v_actor AND NOT ('),('trip_kernel_execute','v_cp.created_by IS DISTINCT FROM v_actor AND NOT ('),
        -- The guard that is opened somewhere else. Without its line it refuses when the identity goes, after everything else.
        ('event_guard_manager_decision','public.profiles')) v(name,line)
      WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc f WHERE f.pronamespace='public'::regnamespace AND f.proname=v.name AND pg_catalog.strpos(f.prosrc,v.line)>0))
    AND (SELECT count(*) FROM pg_catalog.pg_trigger t JOIN (VALUES ('moderation_actions','account_table_ruling_person_left'),('message_threads','account_table_ruling_person_left'),
        ('message_threads','circle_chat_lost_owner'),('trips','trip_lost_organizer')) v(tab,name) ON t.tgrelid=pg_catalog.to_regclass('public.'||v.tab) AND t.tgname=v.name WHERE t.tgenabled IN ('O','A'))=4
    AND (SELECT count(*) FROM pg_catalog.pg_constraint c JOIN (VALUES ('moderation_actions','moderation_actions_terminal_target'),('message_threads','chk_thread_context')) v(tab,name)
        ON c.conrelid=pg_catalog.to_regclass('public.'||v.tab) AND c.conname=v.name WHERE c.convalidated AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(c.oid),'person_left')>0)=2;
$fn$;
REVOKE ALL ON FUNCTION public.account_table_ruling_doors(),public.account_table_ruling_person_left(),public.circle_chat_lost_owner(),public.trip_lost_organizer(),
  public.account_table_doors_ready() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.account_table_doors_ready() TO service_role;

DO $check$
DECLARE unfit text;
BEGIN
  SELECT string_agg(l.table_name,', ' ORDER BY l.table_name) INTO unfit FROM public.account_table_rulings() l
    WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(l.steps) s(step) WHERE public.account_table_ruling_sql(l.table_name,s.step) IS NULL);
  IF unfit IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_doors): this database still cannot do what the list says for %',unfit; END IF;
  IF NOT public.account_deletion_terminal_ready() THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_doors): 4043 does not find its rule any more'; END IF;
  IF public.account_table_doors_ready() IS DISTINCT FROM true THEN
    IF (SELECT strpos(prosrc,'public.profiles')>0 FROM pg_proc WHERE oid=to_regprocedure('public.event_guard_manager_decision()'))
      THEN RAISE EXCEPTION 'POSTCONDITION FAILED (account_table_doors): not everything is in place'; END IF;
    RAISE NOTICE 'account_table_doors: the server gets a no until fixtures/eventManagerErasureProposal.sql is applied as well';
  END IF;
END $check$;
COMMIT;
