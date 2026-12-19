-- 4396_trip_invite_access.sql (provisional number)
-- Trip invite links are read and written by the API only, and a client may create a trip only
-- in its own name.
--
-- trip_invite_links: 0079 gave every role a read of all open links, token included, and let a
-- signed-in person write a row naming themselves as its creator for any trip. The token is the
-- right to join, so either one opened private trips. No client uses the table: the app calls
-- /api/trips/:id/invite-link(s) and /api/trips/invite-link/:token, which use the service role.
-- So no client right stays and no policy is needed. Both go, not the rights alone, so that a
-- later GRANT cannot bring the old rows back into view.
--
-- trips: trips_insert_test (INSERT, WITH CHECK (true)) exists in the baseline only. Permissive
-- policies are ORed, so it switched off trips_insert, which asks for owner_id = auth.uid().
--
-- The slot functions (0109-0113) were taken from clients by 2973. The revoke is repeated here
-- because they run as their owner and change the table this file closes.
--
-- Every link that exists is cancelled (owner's decision, 2026-12-18): its token could have been
-- read while the table was open. This is what the revoke route does, revoked_at and nothing else, so
-- preview and accept answer 410 and the owner's list shows it as revoked. Expired and used-up links
-- too: a released slot would make a used-up one work again. People who joined stay on the trip.
--   * The tables are locked first. A client write under way finishes before the lock and is cancelled
--     with the rest; one that waits for it finds the rights gone. A link the API makes after the
--     commit, from an older server too, was never readable and stays good.
--   * A reserved slot (trip_invite_link_attempts) is left alone and admits nobody: accept refuses a
--     cancelled link before it looks at the slot, and JOIN_VIA_LINK asks for a link not revoked.
--     Releasing a slot changes the count only. A join already past that first check when the lock
--     comes can still finish while trip_kernel_enabled is off, as when an owner revokes a link.
--   * The table's comment records that this was done. It outlives the rollback and tells a second
--     install not to cancel the links made since. If clients hold rights on the table again by then,
--     a second install does cancel them. The text is fixed, without a time or a number, so that two
--     databases built from the same files stay alike; revoked_at has the time, the notice the number.
--
-- Locks: everything this file locks, it locks at the start and at once. The slot functions take the
-- attempts and then the links, a join its trip and then both, so no single order suits them all.
--   * It waits at most 0.2 seconds for each table. If one stays in use, it lets go of all three, pauses
--     and tries again, 20 times in all. It never waits long enough while holding a table for
--     PostgreSQL to call a deadlock (deadlock_timeout, 1 second), and a join goes first.
--   * If no try succeeds, after 5 to 17 seconds, it stops with lock_not_available. Nothing has changed
--     and no receipt is written; install it again. The reason is a transaction left open, or joins
--     without a pause (thousands a second locally; at 200 statements a second the first try did it).
--   * Once locked, invite links and trips wait until the commit, for a time that grows with the number
--     of open links: 200,000 took 1 to 15 seconds locally. The report named below counts them.
--
-- Report: artifacts/api-server/sql/trip-invite-link-authority.sql.
-- Safe to run again. Rollback: db/rollback/2026-12-18-4396-trip-invite-access-rollback.sql. It does
-- not bring a cancelled link back.
BEGIN;
SET LOCAL lock_timeout='200ms';
DO $lock$
BEGIN
 FOR try IN 1..20 LOOP
   BEGIN
     LOCK TABLE public.trip_invite_link_attempts, public.trip_invite_links, public.trips IN ACCESS EXCLUSIVE MODE;
     RETURN;
   EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
     PERFORM pg_sleep(0.25); -- the failed try has given back what it held
   END;
 END LOOP;
 RAISE EXCEPTION '4396: invite links or trips stayed in use. Nothing was changed; install it again'
   USING ERRCODE='lock_not_available', HINT='Look for a transaction left open: pg_stat_activity.xact_start.';
END $lock$;

DO $pre$
DECLARE bad text;
BEGIN
 IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid='public.trips'::regclass AND polname='trips_insert'
   AND polcmd='a' AND pg_get_expr(polwithcheck,polrelid)='(owner_id = auth.uid())') THEN
   RAISE EXCEPTION 'PRECONDITION FAILED (4396): trips_insert does not hold a new trip to its own owner';
 END IF;
 -- REVOKE reaches only what this role or the owner granted.
 SELECT string_agg(DISTINCT a.grantor::regrole::text,', ') INTO bad
 FROM pg_class c, LATERAL (
   SELECT * FROM aclexplode(c.relacl) UNION ALL
   SELECT x.* FROM pg_attribute t, LATERAL aclexplode(t.attacl) x WHERE t.attrelid=c.oid
 ) a
 WHERE c.oid='public.trip_invite_links'::regclass AND a.grantor<>c.relowner
   AND (a.grantee=0 OR a.grantee IN ('anon'::regrole,'authenticated'::regrole));
 IF bad IS NOT NULL THEN
   RAISE EXCEPTION 'PRECONDITION FAILED (4396): client rights on trip_invite_links were granted by %',bad;
 END IF;
END $pre$;

DO $cancel$
DECLARE
 prior text:=obj_description('public.trip_invite_links'::regclass,'pg_class');
 note constant text:='Read and written by the API only. Links older than this rule were cancelled.';
 installed constant boolean:=coalesce(strpos(prior,note)>0,false);
 at timestamptz:=clock_timestamp(); -- after the lock: later than every link it finds
 n bigint;
BEGIN
 IF installed AND NOT EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated']) r
   WHERE has_any_column_privilege(r,'public.trip_invite_links','SELECT,INSERT,UPDATE')) THEN
   RAISE NOTICE '4396: an earlier install cancelled the old links; those made since stay';
   RETURN;
 END IF;
 UPDATE public.trip_invite_links SET revoked_at=at WHERE revoked_at IS NULL;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF EXISTS(SELECT FROM public.trip_invite_links WHERE revoked_at IS NULL) THEN
   RAISE EXCEPTION '4396: some links could not be cancelled';
 END IF;
 IF NOT installed THEN
   EXECUTE format('COMMENT ON TABLE public.trip_invite_links IS %L',concat_ws(E'\n',prior,note));
 END IF;
 RAISE NOTICE '4396: % links cancelled',n;
END $cancel$;

REVOKE ALL ON TABLE public.trip_invite_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.trip_invite_link_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trip_invite_links TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trip_invite_link_attempts TO service_role;
ALTER TABLE public.trip_invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_invite_link_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS trip_invite_links_public_read ON public.trip_invite_links;
DROP POLICY IF EXISTS trip_invite_links_owner ON public.trip_invite_links;

REVOKE ALL ON FUNCTION public.claim_invite_link_slot(uuid), public.release_invite_link_slot(uuid),
 public.claim_invite_link_slot_for_user(uuid,uuid), public.reconcile_invite_link_slots(integer),
 public.cleanup_stale_invite_link_attempts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_invite_link_slot(uuid), public.release_invite_link_slot(uuid),
 public.claim_invite_link_slot_for_user(uuid,uuid), public.reconcile_invite_link_slots(integer),
 public.cleanup_stale_invite_link_attempts() TO service_role;

DROP POLICY IF EXISTS trips_insert_test ON public.trips;
COMMIT;

-- Postconditions: catalog reads only, so they can be run alone at any later time.
DO $post$
DECLARE bad text;
BEGIN
 SELECT string_agg(format('%s %s on %s',r,p,t),', ') INTO bad
 FROM unnest(ARRAY['anon','authenticated']) r,
   unnest(ARRAY['public.trip_invite_links','public.trip_invite_link_attempts']) t,
   unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
 WHERE CASE WHEN p IN ('DELETE','TRUNCATE','TRIGGER') THEN has_table_privilege(r,t,p)
   ELSE has_table_privilege(r,t,p) OR has_any_column_privilege(r,t,p) END;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): a client still holds %',bad; END IF;

 SELECT string_agg(format('%s on %s',polname,polrelid::regclass),', ') INTO bad FROM pg_policy
 WHERE polrelid IN ('public.trip_invite_links'::regclass,'public.trip_invite_link_attempts'::regclass);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): unexpected policy %',bad; END IF;
 IF EXISTS(SELECT FROM pg_class WHERE oid IN ('public.trip_invite_links'::regclass,
   'public.trip_invite_link_attempts'::regclass,'public.trips'::regclass) AND NOT relrowsecurity) THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4396): row security is off';
 END IF;
 -- Without this record a second install would cancel links that were never readable.
 IF coalesce(obj_description('public.trip_invite_links'::regclass,'pg_class'),'') !~ 'Links older than this rule were cancelled' THEN
   RAISE EXCEPTION 'POSTCONDITION FAILED (4396): the record of the cancelled links is missing';
 END IF;

 SELECT string_agg(DISTINCT v.oid::regclass::text,', ') INTO bad
 FROM pg_depend d JOIN pg_rewrite w ON d.classid='pg_rewrite'::regclass AND d.objid=w.oid
 JOIN pg_class v ON v.oid=w.ev_class CROSS JOIN unnest(ARRAY['anon','authenticated']) r
 WHERE d.refclassid='pg_class'::regclass AND d.refobjid='public.trip_invite_links'::regclass
   AND v.relkind IN ('v','m') AND has_any_column_privilege(r,v.oid,'SELECT');
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): clients read invite links through %',bad; END IF;

 -- By body, not by name, so that a new function over the table is seen too.
 SELECT string_agg(DISTINCT p.oid::regprocedure::text,', ') INTO bad
 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated']) r
 WHERE p.pronamespace='public'::regnamespace AND p.prosrc ~* '\mtrip_invite_link(s|_attempts)\M'
   AND has_function_privilege(r,p.oid,'EXECUTE');
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): a client may run %',bad; END IF;

 -- Any permissive policy that admits an INSERT by a client must hold the row to its owner.
 SELECT string_agg(polname,', ') INTO bad FROM pg_policy
 WHERE polrelid='public.trips'::regclass AND polcmd IN ('a','*') AND polpermissive
   AND polroles && ARRAY[0::oid,'anon'::regrole::oid,'authenticated'::regrole::oid]
   AND coalesce(pg_get_expr(polwithcheck,polrelid),pg_get_expr(polqual,polrelid)) IS DISTINCT FROM '(owner_id = auth.uid())';
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): trips accepts another owner through %',bad; END IF;

 SELECT string_agg(p||' on '||t,', ') INTO bad
 FROM unnest(ARRAY['public.trip_invite_links','public.trip_invite_link_attempts']) t,
   unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p WHERE NOT has_table_privilege('service_role',t,p);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4396): the API lost %',bad; END IF;
END $post$;
