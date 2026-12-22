BEGIN;

INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_activity_enabled',false) ON CONFLICT(flag) DO NOTHING;

-- Capture actual recipients inside the owner's write transaction. A traveler
-- joining a party tomorrow does not acquire yesterday's private notices.
CREATE TABLE public.roam_activity_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 recipient uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 outing uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 topic text NOT NULL CHECK(topic IN ('meeting_point','join_decision','album')),
 sender uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE, source uuid NOT NULL, source_kind text NOT NULL,
 request_id uuid, revision integer NOT NULL, sent timestamptz NOT NULL,
 UNIQUE(recipient,outing,topic,source_kind,sender,source)
);
CREATE INDEX roam_activity_recipient ON public.roam_activity_deliveries(recipient,outing,topic,revision DESC,sent DESC);
ALTER TABLE public.roam_activity_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_activity_deliveries FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_activity_party(o public.roam_occurrences)
RETURNS TABLE(person uuid,request_id uuid,state text,deadline timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT traveler,p.request_id,p.state,p.deadline FROM public.roam_parties p
 LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
 CROSS JOIN LATERAL unnest(CASE WHEN l.id IS NULL THEN ARRAY[p.booker_id] ELSE l.people END) traveler
 WHERE p.outing_id=o.id AND (l.id IS NULL OR (l.people <@ l.consented AND p.party=cardinality(l.people) AND public.roam_trip_scope(l)))
$$;
REVOKE ALL ON FUNCTION public.roam_activity_party(public.roam_occurrences) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.roam_route_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences; key uuid; sent_at timestamptz; topic_name text; req uuid; sender uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='roam_admission_receipts' THEN
   IF NEW.outcome->>'outcome'='moved' THEN topic_name:='meeting_point';
   ELSIF NEW.outcome->>'outcome' IN ('approved','held') THEN topic_name:='join_decision'; req:=(NEW.outcome->>'requestId')::uuid;
   ELSE RETURN NEW; END IF;
   SELECT * INTO STRICT o FROM public.roam_occurrences WHERE id=NEW.outing_id;
   key:=NEW.action_key; sent_at:=NEW.recorded_at; sender:=NEW.actor_id;
 ELSE
   topic_name:='album'; key:=NEW.id; sent_at:=NEW.received_at; sender:=NEW.contributor;
   SELECT * INTO STRICT o FROM public.roam_occurrences WHERE id=NEW.outing;
 END IF;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT r.person,o.id,topic_name,sender,key,TG_TABLE_NAME,r.request_id,o.checkpoint,sent_at
 FROM (
   SELECT a.person,a.request_id FROM public.roam_activity_party(o) a WHERE
     CASE topic_name WHEN 'join_decision' THEN a.request_id=req
       WHEN 'meeting_point' THEN a.state IN ('approved','checked_in') OR (a.state='reconfirm' AND a.deadline>sent_at)
       ELSE public.roam_media_member(o,a.person,false) END
   UNION ALL SELECT leader,NULL::uuid FROM unnest(o.cohosts||ARRAY[o.host_id]) leader WHERE topic_name<>'join_decision'
 ) r WHERE r.person<>sender AND public.roam_can_view(o,r.person) AND NOT authz.is_blocked(sender,r.person)
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.roam_route_activity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_activity_decision AFTER INSERT ON public.roam_admission_receipts FOR EACH ROW EXECUTE FUNCTION public.roam_route_activity();
CREATE TRIGGER roam_activity_album AFTER INSERT ON public.roam_outing_media FOR EACH ROW EXECUTE FUNCTION public.roam_route_activity();
CREATE TRIGGER roam_activity_group AFTER INSERT ON public.roam_group_uploads FOR EACH ROW EXECUTE FUNCTION public.roam_route_activity();

CREATE FUNCTION public.roam_activity(actor uuid,country text,age_years integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH addressed AS MATERIALIZED (
   SELECT d.*,o AS occurrence FROM public.roam_activity_deliveries d JOIN public.roam_occurrences o ON o.id=d.outing
   WHERE d.recipient=actor AND d.sent<=statement_timestamp() AND public.roam_can_view(o,actor) AND NOT authz.is_blocked(d.sender,actor)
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
 ), social AS (
   SELECT n.id,n.created_at,n.event_type,n.source_type,n.source_id,n.actor_id,c.id AS comment_id,c.parent_comment_id,
     CASE WHEN n.source_type='post' THEN n.source_id ELSE c.post_id::text END AS post_key
   FROM public.notifications n LEFT JOIN public.posts_comments c ON n.source_type='comment' AND c.id::text=n.source_id
   WHERE n.user_id=actor AND n.dismissed_at IS NULL AND n.created_at<=statement_timestamp()
     AND (n.expires_at IS NULL OR n.expires_at>statement_timestamp()) AND n.actor_id IS NOT NULL
     AND NOT authz.is_blocked(n.actor_id,actor)
     AND (n.source_type='post' OR (c.id IS NOT NULL AND c.deleted_at IS NULL AND c.user_id=n.actor_id
       AND (c.parent_comment_id IS NULL OR EXISTS(SELECT FROM public.posts_comments parent WHERE parent.id=c.parent_comment_id
         AND parent.post_id=c.post_id AND parent.deleted_at IS NULL AND NOT authz.is_blocked(parent.user_id,actor)))))
     AND (n.event_type='pulse.post_comment' AND n.source_type='comment' OR
       (n.event_type='pulse.user_tagged' AND EXISTS(SELECT FROM public.tags t WHERE t.tagged_user_id=actor
         AND t.tagger_id=n.actor_id AND t.source_type=n.source_type AND t.source_id=n.source_id AND NOT t.suppressed AND t.status='approved')))
 ), social_notices AS (
   SELECT n.id,CASE WHEN n.event_type='pulse.user_tagged' THEN 'mention' ELSE 'reply' END topic,p.id object,'post' kind,1 revision,n.created_at sent
   FROM social n JOIN public.posts p ON p.id::text=n.post_key JOIN public.profiles h ON h.id=p.author_id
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
 SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY CASE WHEN topic IN ('meeting_point','join_decision') THEN 0 WHEN topic='album' THEN 2 ELSE 1 END,sent DESC,id),'[]')
 FROM digest d
$$;
REVOKE ALL ON FUNCTION public.roam_activity(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_activity(uuid,text,integer) TO service_role;
CREATE FUNCTION public.roam_open_activity(actor uuid,notice uuid,country text,age_years integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item jsonb; side jsonb;
BEGIN
 SELECT n INTO item FROM jsonb_array_elements(public.roam_activity(actor,country,age_years)) n WHERE n->>'id'=notice::text;
 IF item IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF item->>'topic' IN ('meeting_point','join_decision') THEN
   side:=public.roam_read_admission((item->>'object')::uuid,actor);
   IF side IS NULL OR side ? 'error' THEN RETURN '{"error":"not_found"}'; END IF;
   RETURN jsonb_build_object('item',item,'detail',jsonb_build_object('meeting',side->'meeting','checkpoint',side->'checkpoint','state',side->'mine'->'state'));
 END IF;
 RETURN jsonb_build_object('item',item);
END $$;
REVOKE ALL ON FUNCTION public.roam_open_activity(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_open_activity(uuid,uuid,text,integer) TO service_role;
COMMIT;
