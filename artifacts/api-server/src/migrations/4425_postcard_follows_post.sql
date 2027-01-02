-- A passport postcard is seen by nobody but its author while its post is not out. Tested by
-- src/test/db/waitingPostPassport.db.test.ts.
--
-- passport_postcards holds a copy of a post: caption, photo, town and audience, written when the post is made. can_see_postcard,
-- which the policy postcards_select asks, looked at the copy alone. So the copy of a post that waits until its author has left
-- ("Publish after I leave"), is under review, was cancelled, hidden or deleted, or was made private afterwards, was readable
-- through the database API by anybody whom the copy's own audience admits, signed in or not. 3925 closed the same gap for posts
-- and post_media and left this function as it was.
--
-- After this file somebody else reads a copy only while they can see its post, by the post's own rule (can_see_post) and 3925's
-- (released), and the copy's own audience still admits them. The author reads their own copies as before.
--
-- No row, column, right or policy changes: rows written earlier are covered, because the post is asked at each read. The API
-- reads with the service role and has the same rule in lib/postcardRelease.ts; server and file can go out in either order.
-- 4399 takes the client roles' right to read this table away as a whole; where it is applied nothing is open, and this is the second lock.
-- Safe to run again. Rollback: db/rollback/2026-12-26-4425-postcard-follows-post-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regprocedure('public.can_see_post(uuid)') IS NULL OR to_regprocedure('public.can_see_postcard(uuid)') IS NULL
     OR to_regprocedure('public.is_accepted_trip_member(uuid)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4425): can_see_post, can_see_postcard and is_accepted_trip_member must exist'; END IF;
  IF (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.posts'::regclass AND attname = 'post_status' AND NOT attisdropped)
     IS DISTINCT FROM to_regtype('public.delayed_post_status') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4425): posts.post_status must be a delayed_post_status'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.can_see_postcard(pc_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select exists (
    select 1 from passport_postcards pc
    left join posts p on p.id = pc.post_id
    where pc.id = pc_id and (
      pc.user_id = auth.uid()
      or (
        pc.status = 'active' and pc.deleted_at is null
        and (p.post_status is null or p.post_status = 'published') and can_see_post(p.id)
        and (
          pc.visibility = 'public'
          or (pc.visibility = 'trip_only' and p.trip_id is not null and is_accepted_trip_member(p.trip_id))
        )
      )
    )
  );
$function$;
COMMENT ON FUNCTION public.can_see_postcard(uuid) IS
  '4425: the copy of a post in the passport: its author, or whoever can see the released post now, within the copy''s own audience. Same rule as lib/postcardRelease.ts.';
COMMIT;

DO $post$
DECLARE f record;
BEGIN
  SELECT p.prosecdef, p.provolatile, p.proconfig, p.prosrc INTO f FROM pg_proc p WHERE p.oid = 'public.can_see_postcard(uuid)'::regprocedure;
  IF NOT f.prosecdef OR f.provolatile <> 's' OR f.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_catalog']
     OR position('can_see_post(p.id)' IN f.prosrc) = 0 OR position('p.post_status = ''published''' IN f.prosrc) = 0 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4425): can_see_postcard does not ask the post'; END IF;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname = 'public' AND tablename = 'passport_postcards' AND policyname = 'postcards_select'
                  AND qual LIKE '%can_see_postcard(id)%') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4425): postcards_select does not ask can_see_postcard'; END IF;
END $post$;
