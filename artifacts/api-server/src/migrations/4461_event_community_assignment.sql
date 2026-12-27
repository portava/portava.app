-- Owner decision, 27 December 2026: only administrators assign people to local communities for event signals.
-- Tested by src/test/db/eventCommunityAssignment.db.test.ts.
--
-- event_menu_evidence_actors (4263, 4341) holds which person counts for event trends, and in which community. Until now any
-- server code could write it, nothing asked who was writing, and nothing was kept about it. No screen, route or job did.
--
-- From here the one way in is assign_event_menu_community. It asks the database whether the person who assigns is an
-- active administrator, and writes the assignment and a line in event_menu_community_assignments in one transaction: who,
-- whom, which community, whether their actions count, the reason, and when.
--   assigned   written.
--   replayed   the same command with the same content was carried out before. Nothing was written now.
--   conflict   the command was used for something else, or the person already has another community (4341 lets nobody move).
--   not_found  there is no active account with this number.
--   forbidden  the one who assigns is not an active administrator, or is suspended or banned.
--   invalid    something is missing, or the reason is shorter than 5 or longer than 500 characters.
-- `qualified` and the reason come from the administrator each time. Nothing here derives them, and nothing says which
-- communities exist or who belongs to one: no such list or rule has been decided. A community is only a number.
--
-- A person's lines go with their account. The line of an administrator who leaves stays without them: for that reason no
-- hash of a command is kept here, and a repeat is compared with the columns themselves.
-- Assignments that were written before this file stay as they are, without a line.
--
-- Rollback: db/rollback/2026-12-27-4461-event-community-assignment-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regclass('public.event_menu_community_assignments') IS NOT NULL
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='assign_event_menu_community') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4461): assigning people to communities is already installed';
  END IF;
  -- The 4341 trigger sets the time and refuses another community.
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.event_menu_evidence_actors') AND tgname='event_menu_community'
       AND tgfoid=to_regprocedure('public.event_menu_stamp_evidence()') AND tgenabled='O') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4461): the community column of 4341 or its trigger is missing';
  END IF;
END $pre$;

CREATE TABLE public.event_menu_community_assignments (
  command_id uuid PRIMARY KEY,
  person uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  community_id uuid NOT NULL,
  qualified boolean NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  assigned_by uuid REFERENCES public.profiles ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX event_menu_community_assignments_person ON public.event_menu_community_assignments(person,recorded_at);
CREATE INDEX event_menu_community_assignments_by ON public.event_menu_community_assignments(assigned_by) WHERE assigned_by IS NOT NULL;
COMMENT ON TABLE public.event_menu_community_assignments IS
  '4461: every assignment of a person to a local community for event signals, with the administrator and the reason. Written by assign_event_menu_community only.';
ALTER TABLE public.event_menu_community_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_menu_community_assignments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.event_menu_community_assignments TO service_role;

-- Reading stays: the lists and signals ask this table with the service role.
REVOKE INSERT,UPDATE ON public.event_menu_evidence_actors FROM service_role;

CREATE FUNCTION public.assign_event_menu_community(p_actor uuid,p_command uuid,p_person uuid,p_community uuid,p_qualified boolean,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  prior public.event_menu_community_assignments;
  said text:=btrim(p_reason);
  held uuid;
BEGIN
  IF p_command IS NULL OR p_person IS NULL OR p_community IS NULL OR p_qualified IS NULL OR coalesce(length(said),0) NOT BETWEEN 5 AND 500 THEN
    RETURN 'invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_command::text,4461));
  -- Both people, always in the same order, so that two administrators never wait for each other. What is read below stays
  -- true until this is written: nobody loses the role or the account in between.
  PERFORM FROM public.profiles WHERE id IN (p_actor,p_person) ORDER BY id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_actor AND role='admin' AND account_status='active') OR EXISTS (
       SELECT FROM public.user_account_states s WHERE s.user_id=p_actor AND s.state IN ('suspended','banned') AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp())) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO prior FROM public.event_menu_community_assignments WHERE command_id=p_command;
  IF FOUND THEN
    RETURN CASE WHEN (prior.assigned_by,prior.person,prior.community_id,prior.qualified,prior.reason)
      IS NOT DISTINCT FROM (p_actor,p_person,p_community,p_qualified,said) THEN 'replayed' ELSE 'conflict' END;
  END IF;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_person AND account_status='active') THEN RETURN 'not_found'; END IF;
  SELECT community_id INTO held FROM public.event_menu_evidence_actors WHERE viewer=p_person FOR UPDATE;
  IF held IS NOT NULL AND held<>p_community THEN RETURN 'conflict'; END IF;
  INSERT INTO public.event_menu_evidence_actors(viewer,qualified,community_id) VALUES (p_person,p_qualified,p_community)
    ON CONFLICT(viewer) DO UPDATE SET qualified=excluded.qualified,community_id=excluded.community_id;
  INSERT INTO public.event_menu_community_assignments(command_id,person,community_id,qualified,reason,assigned_by)
    VALUES (p_command,p_person,p_community,p_qualified,said,p_actor);
  RETURN 'assigned';
END;
$$;
REVOKE ALL ON FUNCTION public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text) TO service_role;

DO $post$
DECLARE
  f pg_proc%ROWTYPE;
  t record;
BEGIN
  SELECT * INTO f FROM pg_proc WHERE oid=to_regprocedure('public.assign_event_menu_community(uuid,uuid,uuid,uuid,boolean,text)');
  IF f.oid IS NULL OR NOT f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4461): the function is not SECURITY DEFINER with a fixed search_path';
  END IF;
  IF NOT has_function_privilege('service_role',f.oid,'EXECUTE') OR f.proacl IS NULL OR EXISTS (
       SELECT FROM aclexplode(f.proacl) g WHERE g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4461): EXECUTE must be held by service_role and nobody else';
  END IF;
  -- Nobody but the owner writes either table, not even one column of it, and the service role reads both.
  FOR t IN SELECT c.oid,c.relname,c.relowner,c.relacl,c.relrowsecurity FROM pg_class c
      WHERE c.oid IN ('public.event_menu_evidence_actors'::regclass,'public.event_menu_community_assignments'::regclass) LOOP
    IF NOT t.relrowsecurity OR NOT has_table_privilege('service_role',t.oid,'SELECT')
       OR EXISTS (SELECT FROM aclexplode(t.relacl) g WHERE g.grantee<>t.relowner AND NOT (g.grantee='service_role'::regrole AND g.privilege_type='SELECT'))
       OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attacl IS NOT NULL) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4461): somebody else has a right to %',t.relname;
    END IF;
  END LOOP;
  -- The function writes as its owner. Row security must not hide the rows from it.
  IF EXISTS (SELECT FROM pg_class c WHERE c.oid IN ('public.event_menu_evidence_actors'::regclass,'public.event_menu_community_assignments'::regclass)
       AND (c.relowner<>f.proowner OR c.relforcerowsecurity)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4461): the owner of the function does not own both tables';
  END IF;
END $post$;
COMMIT;
