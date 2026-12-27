-- Puts can_see_postcard back as it was before 4425_postcard_follows_post.sql: the copy alone decides. With it, whoever may read
-- passport_postcards through the database API reads the copy of a post that is not out yet. The API keeps its own rule.
BEGIN;
SET LOCAL lock_timeout = '3s';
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
        pc.status = 'active' and pc.deleted_at is null and (
          pc.visibility = 'public'
          or (pc.visibility = 'trip_only' and p.trip_id is not null and is_accepted_trip_member(p.trip_id))
        )
      )
    )
  );
$function$;
COMMENT ON FUNCTION public.can_see_postcard(uuid) IS NULL;
DELETE FROM public.schema_migration_ledger WHERE filename='4425_postcard_follows_post.sql';
COMMIT;
