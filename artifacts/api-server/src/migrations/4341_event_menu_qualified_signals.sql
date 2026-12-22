BEGIN;
-- Keep 4336's audience protections. Metrics are selected for one reviewed
-- event revision only. Existing declarations and private choices are untouched.
DO $check$
DECLARE target regprocedure; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.event_menu_current_sources(uuid,uuid[])'::regprocedure,'92c2728dae035f4dfda6c6fb4860ce93f2da61d1c39e4b61b226a3d577b9d6a8'),
   ('public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)'::regprocedure,'002de244a30d98358f08587ace6d0a4bc0f403c76d08f81b46870fda003f5155'),
   ('public.publish_event_menu(text,uuid,uuid,uuid,jsonb)'::regprocedure,'6e0b9ef0a642ae7850e956eb5df7144dc770e8af28abb9bc588a131a375dc3cc'),
   ('public.read_event_menu_owner_4085(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)'::regprocedure,'b8e2426a636c3097977ead6e71fe56e3b7b7605ad876d328b6df1b47b77834dd'),
   ('public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)'::regprocedure,'99a1952cd894222dd9527dae35570caf9022b8cea72bc60f938f8799577e8c75')
 ) AS bodies(proc,digest) LOOP
   IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
        WHERE oid=target AND NOT prosecdef AND 'search_path=pg_catalog, public'=ANY(proconfig))
      IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Unexpected event evidence owner %',target; END IF;
 END LOOP;
END $check$;

-- A first receipt cannot be inferred from occurrence or service time. Earlier
-- actions remain available for their existing purposes (including private hides).
ALTER TABLE public.event_menu_legacy_actions ADD COLUMN received_at timestamptz;
ALTER TABLE public.event_menu_evidence_actors ADD COLUMN community_id uuid, ADD COLUMN assigned_at timestamptz;
ALTER TABLE public.event_menu_source_terms ADD COLUMN qualified_evidence boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.event_menu_stamp_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='event_menu_legacy_actions' THEN
   NEW.received_at:=clock_timestamp();
 ELSIF TG_OP='UPDATE' AND (NEW.viewer<>OLD.viewer OR
   (OLD.community_id IS NOT NULL AND NEW.community_id IS DISTINCT FROM OLD.community_id)) THEN
   RAISE EXCEPTION 'Community assignments are immutable' USING ERRCODE='23514';
 ELSIF TG_OP='UPDATE' AND OLD.community_id IS NOT NULL THEN
   NEW.assigned_at:=OLD.assigned_at;
 ELSE
   NEW.assigned_at:=CASE WHEN NEW.community_id IS NOT NULL THEN clock_timestamp() END;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.event_menu_stamp_evidence() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER event_menu_first_receipt BEFORE INSERT ON public.event_menu_legacy_actions
 FOR EACH ROW EXECUTE FUNCTION public.event_menu_stamp_evidence();
CREATE TRIGGER event_menu_community BEFORE INSERT OR UPDATE ON public.event_menu_evidence_actors
 FOR EACH ROW EXECUTE FUNCTION public.event_menu_stamp_evidence();

-- Only newly receipted contributions participate in the seven-day lookup.
CREATE INDEX event_menu_action_window ON public.event_menu_legacy_actions(event,occurred)
 WHERE kind IN ('visible_impression','save','trip_add') AND received_at IS NOT NULL;

-- v2 EVIDENCE.md. Filter before counting. Each success needs its own visible
-- recommendation, including in each half-window. One person contributes at
-- most once per cohort. No identifier except the requested event leaves here.
CREATE FUNCTION public.event_menu_qualified_signals(p_events uuid[],p_now bigint,p_horizon bigint DEFAULT 604800)
RETURNS TABLE(event_id uuid,exposures bigint,successes bigint,trend_bp integer)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
WITH bounds AS (
 SELECT greatest(1,p_horizon/2) half,p_now-greatest(1,p_horizon/2) mid
 WHERE p_horizon BETWEEN 1 AND 9007199254740991 AND p_now BETWEEN 0 AND 253402300798
   AND cardinality(p_events) BETWEEN 1 AND 256
), targets AS MATERIALIZED (
 SELECT s.event_id,e.host_id,e.visibility,b.*,
   jsonb_build_array(e.host_id,to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
     e.visibility,s.revision::text) binding
 FROM bounds b JOIN public.event_menu_source_terms s ON s.qualified_evidence AND s.event_id=ANY(p_events)
 JOIN public.events e ON e.id=s.event_id AND e.updated_at=s.event_updated_at
), receipts AS (
 SELECT t.event_id,r.viewer,q.community_id,a.response,a.kind,floor(extract(epoch FROM a.occurred))::bigint at_s,t.mid
 FROM targets t JOIN public.event_menu_legacy_actions a ON a.event=t.event_id AND a.event=ANY(p_events) AND a.kind IN ('visible_impression','save','trip_add')
 JOIN public.event_menu_legacy_responses r ON r.id=a.response AND r.qualified_at_issue AND a.event=ANY(r.items)
   AND r.source_bindings->(t.event_id::text)=t.binding
 JOIN public.event_menu_evidence_actors q ON q.viewer=r.viewer AND q.qualified AND q.community_id IS NOT NULL AND q.assigned_at<=r.issued
 JOIN public.profiles u ON u.id=q.viewer AND u.account_status='active'
 WHERE a.occurred>=to_timestamp(greatest(0,p_now-p_horizon)) AND a.occurred<to_timestamp(p_now+1)
   AND a.received_at<to_timestamp(p_now+1) AND a.occurred>=r.issued AND a.occurred<r.expires
   AND (r.trip IS NULL OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=r.trip AND m.user_id=r.viewer
     AND m.status='accepted' AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'))
   AND (t.visibility='public' OR (t.visibility='friends_only' AND (r.viewer=t.host_id OR EXISTS(
     SELECT FROM public.user_friendships f WHERE (f.user_a,f.user_b) IN ((r.viewer,t.host_id),(t.host_id,r.viewer))))))
   AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((r.viewer,t.host_id),(t.host_id,r.viewer)))
   AND NOT EXISTS(SELECT FROM public.event_roles er WHERE er.event_id=t.event_id AND er.user_id=r.viewer AND er.role='banned')
   AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id=r.viewer AND st.state IN ('suspended','banned')
     AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()))
), recommendations AS (
 -- One row per response and event, including the exposure if it fell in
 -- this horizon. Do not join all of a popular event's actions to one another.
 SELECT event_id,viewer,community_id,mid,response,
   min(at_s) FILTER(WHERE kind='visible_impression') seen,
   min(at_s) FILTER(WHERE kind='save') saved,min(at_s) FILTER(WHERE kind='trip_add') added
 FROM receipts GROUP BY event_id,viewer,community_id,mid,response
), qualified AS (
 SELECT event_id,viewer,community_id,mid,seen,
   least(CASE WHEN saved>=seen THEN saved END,CASE WHEN added>=seen THEN added END) action_s
 FROM recommendations WHERE seen IS NOT NULL
), people AS (
 SELECT event_id,viewer,community_id,
  bool_or(seen>=mid) now_seen,bool_or(seen<mid) prev_seen,
  bool_or(action_s IS NOT NULL) success,
  min(action_s) FILTER(WHERE seen>=mid) first_success,
  bool_or(action_s<mid) prev_success
 FROM qualified GROUP BY event_id,viewer,community_id
), counts AS (
 SELECT e.event_id,count(p.viewer) n,count(*) FILTER(WHERE success) s,
   count(*) FILTER(WHERE now_seen) nc,count(first_success) sc,count(*) FILTER(WHERE prev_seen) np,
   count(*) FILTER(WHERE prev_success) sp,count(DISTINCT p.community_id) FILTER(WHERE first_success IS NOT NULL) g,
   sum(p.first_success-e.mid) recency,e.half
 FROM targets e LEFT JOIN people p ON p.event_id=e.event_id GROUP BY e.event_id,e.half
)
SELECT event_id,n,s,CASE WHEN sc=0 OR g<3 THEN 0 ELSE
 least(10000,div(greatest(0,(sc+1)*10000/(nc+4)-(sp+1)*10000/(np+4))::numeric *
   (sc*10000/(sc+8)) * (least(4,g)*2500) * div(recency*10000,sc::numeric*half),1000000000000))::integer END
FROM counts
$$;
REVOKE ALL ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_qualified_signals(uuid[],bigint,bigint) TO service_role;

-- Keep the existing publisher, receipt fingerprint, event lock and reviewed
-- creator check. The two evidence inputs are mutually exclusive and a manual
-- revision ends the previous opt-in. Never mix overlapping denominators.
DO $patch$
DECLARE body text; anchor text;
BEGIN
 body:=pg_get_functiondef('public.publish_event_menu(text,uuid,uuid,uuid,jsonb)'::regprocedure);
 anchor:='INSERT INTO public.event_menu_source_terms AS s VALUES';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Source insert changed'; END IF;
 body:=replace(body,anchor,$add$IF p ? 'evidence_source' THEN
     IF NOT has_function_privilege(current_user,'public.event_menu_qualified_signals(uuid[],bigint,bigint)','EXECUTE')
       OR p->>'evidence_source' IS DISTINCT FROM 'qualified_actions' OR p ?| ARRAY['exposures','successes','trend_bp']
       THEN RETURN 'invalid'; END IF;
     p:=p||'{"exposures":0,"successes":0,"trend_bp":0}'::jsonb;
   END IF;
   $add$||anchor);
 anchor:='ELSIF p_kind=''fare'' THEN';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Source update changed'; END IF;
 EXECUTE replace(body,anchor,$add$  UPDATE public.event_menu_source_terms SET qualified_evidence=(p ? 'evidence_source')
     WHERE event_id=ev.id AND qualified_evidence IS DISTINCT FROM (p ? 'evidence_source');
 $add$||anchor);

 -- Compute all selected event facts together in the owner's statement.
 body:=pg_get_functiondef('public.read_event_menu_owner_4085(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)'::regprocedure);
 anchor:='s.exposures,s.successes,s.trend_bp,';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Evidence projection changed'; END IF;
 body:=replace(body,anchor,$add$CASE WHEN s.qualified_evidence THEN signal.exposures ELSE s.exposures END exposures,
   CASE WHEN s.qualified_evidence THEN signal.successes ELSE s.successes END successes,
   CASE WHEN s.qualified_evidence THEN signal.trend_bp ELSE s.trend_bp END trend_bp,$add$);
 anchor:='WHERE e.visibility IN';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Event authorization changed'; END IF;
 EXECUTE replace(body,anchor,$add$LEFT JOIN public.event_menu_qualified_signals(p_events,p_now) signal ON signal.event_id=e.id
 $add$||anchor);

 -- Emerging retrieval uses the same denominator before ranking. Partition
 -- authorized event IDs only, so nobody can elevate a hidden or conflicting
 -- ID and a large catalog cannot be silently cut to the first 256.
 body:=pg_get_functiondef('public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)'::regprocedure);
 anchor:='), hits AS (';
 IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Catalog scope changed'; END IF;
 body:=replace(body,anchor,$add$), batches AS (
 SELECT array_agg(id) ids FROM (
   SELECT o.id,(row_number() OVER (ORDER BY o.id)-1)/256 batch
   FROM canonical o JOIN public.event_menu_source_terms s ON s.event_id=o.id AND s.qualified_evidence
   WHERE o.kind='outing'
 ) local_events GROUP BY batch
), qualified AS MATERIALIZED (
 SELECT q.event_id,q.exposures FROM batches b CROSS JOIN LATERAL public.event_menu_qualified_signals(b.ids,p_now) q
$add$||anchor);
 anchor:='FROM canonical o CROSS JOIN (VALUES';
 IF strpos(body,anchor)=0 OR strpos(body,'o.exposures<20')=0 THEN RAISE EXCEPTION 'Emerging channel changed'; END IF;
 body:=replace(body,anchor,'FROM canonical o LEFT JOIN qualified q ON q.event_id=o.id CROSS JOIN (VALUES');
 EXECUTE replace(body,'o.exposures<20','coalesce(q.exposures,o.exposures)<20');
END $patch$;
COMMIT;
