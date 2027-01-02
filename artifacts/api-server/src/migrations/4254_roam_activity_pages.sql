BEGIN;
-- Scope repeat authorization to the requested notice IDs. For outing digests
-- compare all eligible revisions of the same outing/topic before selecting its winner.
CREATE INDEX roam_activity_digest_group ON public.roam_activity_deliveries(recipient,outing,topic);
CREATE FUNCTION public.roam_activity_rows(actor uuid,country text,age_years integer,wanted uuid[])
RETURNS TABLE(id uuid,topic text,object uuid,kind text,revision integer,sent timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH addressed AS MATERIALIZED (
   SELECT d.*,o AS occurrence FROM public.roam_activity_deliveries d JOIN public.roam_occurrences o ON o.id=d.outing
   WHERE d.recipient=actor
     AND (wanted IS NULL OR EXISTS (
       SELECT FROM public.roam_activity_deliveries candidate
       WHERE candidate.id=ANY(wanted) AND candidate.recipient=actor
         AND candidate.outing=d.outing AND candidate.topic=d.topic))
     AND d.sent<=statement_timestamp() AND public.roam_can_view(o,actor) AND NOT authz.is_blocked(d.sender,actor)
     AND (o.moment_id IS NOT NULL OR public.roam_public_source(o.source_post,o.venue,o.host_id,actor))
     AND (d.request_id IS NULL AND (actor=o.host_id OR actor=ANY(o.cohosts)) OR EXISTS (
       SELECT FROM public.roam_activity_party(o) a WHERE a.person=actor AND a.request_id=d.request_id
       AND (a.state IN ('approved','checked_in') OR (a.state IN ('held','reconfirm') AND a.deadline>statement_timestamp()))))
 ), outing_notices AS (
   SELECT d.id,d.topic,d.outing object,'outing' kind,d.revision,d.sent
   FROM addressed d WHERE CASE d.topic
     WHEN 'meeting_point' THEN (d.occurrence).active AND (d.occurrence).ends_at>statement_timestamp() AND d.revision=(d.occurrence).checkpoint
     WHEN 'join_decision' THEN true
     ELSE EXISTS(SELECT FROM jsonb_array_elements(CASE WHEN d.source_kind='roam_group_uploads' THEN
        public.roam_group_upload(actor,d.outing,'list','{}')->'items' ELSE public.roam_media_action(actor,d.outing,'read','{}')->'items' END) item
        WHERE item->>'id'=d.source::text) END
 ), social_candidates AS (
   SELECT n.*,CASE WHEN n.source_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   THEN n.source_id::uuid END AS source_key
   FROM public.notifications n WHERE n.user_id=actor AND (wanted IS NULL OR n.id=ANY(wanted))
     AND n.dismissed_at IS NULL AND n.created_at<=statement_timestamp()
     AND (n.expires_at IS NULL OR n.expires_at>statement_timestamp())
 ), social AS (
   SELECT n.id,n.created_at,n.event_type,n.source_type,n.source_id,n.actor_id,c.id AS comment_id,c.parent_comment_id,
     CASE WHEN n.source_type='post' THEN n.source_key ELSE c.post_id END AS post_key
   FROM social_candidates n LEFT JOIN public.posts_comments c ON n.source_type='comment' AND c.id=n.source_key
   WHERE n.actor_id IS NOT NULL
     AND NOT authz.is_blocked(n.actor_id,actor)
     AND (n.source_type='post' OR (c.id IS NOT NULL AND c.deleted_at IS NULL AND c.user_id=n.actor_id
       AND (c.parent_comment_id IS NULL OR EXISTS(SELECT FROM public.posts_comments parent WHERE parent.id=c.parent_comment_id
         AND parent.post_id=c.post_id AND parent.deleted_at IS NULL AND NOT authz.is_blocked(parent.user_id,actor)))))
     AND (n.event_type='pulse.post_comment' AND n.source_type='comment' OR
       (n.event_type='pulse.user_tagged' AND EXISTS(SELECT FROM public.tags t WHERE t.tagged_user_id=actor
         AND t.tagger_id=n.actor_id AND t.source_type=n.source_type AND t.source_id=n.source_id AND NOT t.suppressed AND t.status='approved')))
 ), social_notices AS (
   SELECT n.id,CASE WHEN n.event_type='pulse.user_tagged' THEN 'mention' ELSE 'reply' END topic,p.id object,'post' kind,1 revision,n.created_at sent
   FROM social n JOIN public.posts p ON p.id=n.post_key JOIN public.profiles h ON h.id=p.author_id
   JOIN public.profiles actor_profile ON actor_profile.id=n.actor_id AND actor_profile.account_status='active'
   WHERE p.status='active' AND p.post_status='published' AND p.deleted_at IS NULL AND p.tombstoned_at IS NULL
     AND coalesce(p.publish_at,'-infinity')<=statement_timestamp() AND coalesce(p.published_at,'-infinity')<=statement_timestamp()
     AND h.account_status='active' AND NOT authz.is_blocked(actor,p.author_id)
     AND NOT EXISTS(SELECT FROM public.post_hides ph WHERE ph.user_id=actor AND ph.post_id=p.id)
     AND NOT EXISTS(SELECT FROM public.user_mutes m WHERE m.muter_id=actor AND m.muted_id IN(n.actor_id,p.author_id))
     AND NOT EXISTS(SELECT FROM public.user_account_states u WHERE u.user_id IN(n.actor_id,p.author_id,actor)
        AND u.state IN ('suspended','banned') AND (u.expires_at IS NULL OR u.expires_at>statement_timestamp()))
     AND (p.author_id=actor OR ((NOT h.is_private OR EXISTS(SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=p.author_id))
       AND (p.visibility='public' OR p.visibility='followers_only' AND EXISTS(SELECT FROM public.user_follows f WHERE f.follower_id=actor AND f.following_id=p.author_id)
         OR p.visibility='trip_only' AND EXISTS(SELECT FROM public.trips t WHERE t.id=p.trip_id AND (t.owner_id=actor OR EXISTS(
           SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor AND m.status='accepted'))))))
     AND (p.canonical_place_id IS NULL OR public.canonical_place_is_visible(p.canonical_place_id))
     AND (p.geo_restriction IS NULL OR upper($2)=ANY(regexp_split_to_array(upper(p.geo_restriction),'\s*,\s*')))
     AND (NOT coalesce(p.age_restriction_enabled,false) OR age_years BETWEEN coalesce(p.age_min,0) AND coalesce(p.age_max,2147483647))
     AND (p.post_reference_id IS NULL OR public.roam_media_parents(actor,ARRAY[p.id],$2,$3) ? p.id::text)
     AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=p.id AND (pm.processing_status<>'ready' OR pm.moderation_status IS DISTINCT FROM 'approved'))
 ), digest AS (
   SELECT DISTINCT ON (object,topic,CASE WHEN kind='post' THEN id END) * FROM (SELECT * FROM outing_notices UNION ALL SELECT * FROM social_notices) n
   ORDER BY object,topic,CASE WHEN kind='post' THEN id END,revision DESC,sent DESC,id DESC
 )
 SELECT * FROM digest d WHERE wanted IS NULL OR d.id=ANY(wanted)
$$;
REVOKE ALL ON FUNCTION public.roam_activity_rows(uuid,text,integer,uuid[]) FROM PUBLIC,anon,authenticated,service_role;

-- Keep the original internal RPC compatible during rollout.
CREATE OR REPLACE FUNCTION public.roam_activity(actor uuid,country text,age_years integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY CASE WHEN topic IN ('meeting_point','join_decision') THEN 0 WHEN topic='album' THEN 2 ELSE 1 END,sent DESC,id),'[]')
 FROM public.roam_activity_rows(actor,country,age_years,NULL) d
$$;

CREATE FUNCTION public.roam_activity_snapshot(actor uuid,country text,age_years integer,identity uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE meta jsonb; activity_scope constant jsonb := '{"surface":"activity"}';
BEGIN
 IF identity IS NULL THEN
   INSERT INTO public.roam_watch_slates(viewer,scope,ids)
   SELECT actor,activity_scope,coalesce(array_agg(id ORDER BY CASE WHEN topic IN ('meeting_point','join_decision') THEN 0 WHEN topic='album' THEN 2 ELSE 1 END,sent DESC,id),'{}'::uuid[])
   FROM public.roam_activity_rows(actor,country,age_years,NULL)
   RETURNING jsonb_build_object('id',id,'key',signing_key,'size',cardinality(ids)) INTO meta;
 ELSE
   SELECT jsonb_build_object('id',s.id,'key',s.signing_key,'size',cardinality(s.ids)) INTO meta
   FROM public.roam_watch_slates s WHERE s.id=identity AND s.viewer=actor AND s.scope=activity_scope AND s.expires_at>statement_timestamp();
 END IF;
 RETURN meta;
END $$;
REVOKE ALL ON FUNCTION public.roam_activity_snapshot(uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_activity_snapshot(uuid,text,integer,uuid) TO service_role;

CREATE FUNCTION public.roam_activity_page(actor uuid,country text,age_years integer,identity uuid,start_at integer,page_size integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE frozen uuid[]; batch uuid[]; items jsonb := '[]'; portion jsonb; used integer; pos integer := start_at; needed integer; scan_end integer;
BEGIN
 IF start_at IS NULL OR start_at<0 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 50 THEN RETURN NULL; END IF;
 SELECT s.ids INTO frozen FROM public.roam_watch_slates s WHERE s.id=identity AND s.viewer=actor
   AND s.scope='{"surface":"activity"}' AND s.expires_at>statement_timestamp();
 IF frozen IS NULL OR start_at>cardinality(frozen) THEN RETURN NULL; END IF;
 -- Bound reauthorization even when a long run of this session has been withdrawn.
 scan_end:=least(cardinality(frozen)::bigint,start_at::bigint+256);
 WHILE pos<scan_end AND jsonb_array_length(items)<page_size LOOP
   needed:=page_size-jsonb_array_length(items);
   batch:=frozen[pos+1:least(pos::bigint+page_size,scan_end)];
   SELECT coalesce(jsonb_agg(item ORDER BY ord),'[]'),max(ord) INTO portion,used FROM (
     SELECT to_jsonb(n) AS item,k.ord FROM unnest(batch) WITH ORDINALITY k(id,ord)
     JOIN public.roam_activity_rows(actor,country,age_years,batch) n USING(id)
     ORDER BY k.ord LIMIT needed
   ) survivors;
   items:=items||portion;
   pos:=pos+CASE WHEN jsonb_array_length(portion)=needed THEN used ELSE cardinality(batch) END;
 END LOOP;
 RETURN jsonb_build_object('items',items,'nextOffset',CASE WHEN pos<cardinality(frozen) THEN pos END);
END $$;
REVOKE ALL ON FUNCTION public.roam_activity_page(uuid,text,integer,uuid,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_activity_page(uuid,text,integer,uuid,integer,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.roam_open_activity(actor uuid,notice uuid,country text,age_years integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item jsonb; side jsonb;
BEGIN
 SELECT to_jsonb(n) INTO item FROM public.roam_activity_rows(actor,country,age_years,ARRAY[notice]) n;
 IF item IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF item->>'topic' IN ('meeting_point','join_decision') THEN
   side:=public.roam_read_admission((item->>'object')::uuid,actor);
   IF side IS NULL OR side ? 'error' THEN RETURN '{"error":"not_found"}'; END IF;
   RETURN jsonb_build_object('item',item,'detail',jsonb_build_object('meeting',side->'meeting','checkpoint',side->'checkpoint','state',side->'mine'->'state'));
 END IF;
 RETURN jsonb_build_object('item',item);
END $$;

CREATE FUNCTION public.roam_purge_expired_slates() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH removed AS (DELETE FROM public.roam_watch_slates WHERE id IN (
   SELECT id FROM public.roam_watch_slates WHERE expires_at<=statement_timestamp()
   ORDER BY expires_at,id LIMIT 512 FOR UPDATE SKIP LOCKED) RETURNING id)
 SELECT count(*)::integer FROM removed
$$;
REVOKE ALL ON FUNCTION public.roam_purge_expired_slates() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_purge_expired_slates() TO service_role;
COMMIT;
