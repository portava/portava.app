BEGIN;
-- An independent post has no required reference. A profile share depends on every source in its chain.
CREATE FUNCTION public.roam_media_parents(viewer uuid,ids uuid[],country text,age_years integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH RECURSIVE chain(root,id,ref,author,seen,ok) AS (
  SELECT p.id,p.id,p.post_reference_id,p.author_id,ARRAY[p.id],true FROM public.posts p WHERE p.id=ANY(ids)
  UNION ALL
  SELECT c.root,p.id,p.post_reference_id,p.author_id,c.seen||p.id,
   p.id IS NOT NULL AND NOT p.id=ANY(c.seen) AND p.status='active' AND p.post_status='published'
   AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL AND coalesce(p.publish_at,'-infinity')<=statement_timestamp()
   AND (p.author_id=viewer OR (p.visibility='public' AND NOT p.sharing_disabled AND NOT p.reposting_disabled))
   AND h.account_status='active' AND (p.author_id=viewer OR NOT h.is_private OR EXISTS(SELECT FROM public.user_follows WHERE follower_id=viewer AND following_id=h.id))
   AND NOT authz.is_blocked(p.author_id,viewer) AND NOT EXISTS(SELECT FROM public.user_mutes WHERE muter_id=viewer AND muted_id=h.id)
   AND NOT EXISTS(SELECT FROM public.post_hides WHERE user_id=viewer AND post_id=p.id)
   AND NOT EXISTS(SELECT FROM public.user_account_states WHERE user_id=h.id AND state IN('suspended','banned') AND (expires_at IS NULL OR expires_at>statement_timestamp()))
   AND (p.geo_restriction IS NULL OR upper(country)=ANY(regexp_split_to_array(upper(p.geo_restriction),'\s*,\s*')))
   AND (NOT coalesce(p.age_restriction_enabled,false) OR age_years BETWEEN coalesce(p.age_min,0) AND coalesce(p.age_max,2147483647))
   AND NOT EXISTS(SELECT FROM public.post_media WHERE post_id=p.id AND (processing_status<>'ready' OR moderation_status IS DISTINCT FROM 'approved'))
  FROM chain c LEFT JOIN public.post_destination_references r ON r.id=c.ref AND r.profile_post_id=c.id AND r.owner_id=c.author
  LEFT JOIN public.posts p ON p.id=r.post_id LEFT JOIN public.profiles h ON h.id=p.author_id WHERE c.ok AND c.ref IS NOT NULL
 )
 SELECT coalesce(jsonb_agg(root),'[]') FROM chain WHERE ok AND ref IS NULL
$$;
REVOKE ALL ON FUNCTION public.roam_media_parents(uuid,uuid[],text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_media_parents(uuid,uuid[],text,integer) TO service_role;
COMMIT;
