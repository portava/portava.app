BEGIN;
CREATE TABLE public.trail_personal_routine_decisions (
 trip uuid NOT NULL, person uuid NOT NULL, rule uuid NOT NULL, revision text NOT NULL, attending boolean NOT NULL,
 lo bigint NOT NULL, hi bigint NOT NULL, intervals jsonb NOT NULL, CHECK(hi>lo),
 PRIMARY KEY(trip,person,rule)
);
ALTER TABLE public.trail_personal_routine_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_personal_routine_decisions FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trail_calendar_rules(target uuid,lo bigint,hi bigint) RETURNS SETOF public.trip_commitment_recurrences
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT r.* FROM public.trip_commitment_recurrences r WHERE r.trip_id=target
 AND r.effective_from<=((to_timestamp(hi+extract(epoch FROM coalesce(r.arrival_lead,interval '0'))+
 extract(epoch FROM coalesce(r.prep_duration,interval '0')))-interval '1 microsecond') AT TIME ZONE r.timezone)::date
 AND r.effective_until>=(to_timestamp(lo-coalesce(extract(epoch FROM r.duration),0)) AT TIME ZONE r.timezone)::date;
$$;
CREATE FUNCTION public.trail_member_routines(actor uuid,target uuid,request_id uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
<<routine_window>>
DECLARE view jsonb; source public.trip_commitment_recurrences; digest text; lo bigint; hi bigint;
BEGIN
 view:=public.trail_review_action(actor,NULL,target,request_id,'read','{}');
 IF view?'error' OR view->>'version' IS NULL THEN RETURN '{"error":"forbidden"}'; END IF;
 lo:=least((view->>'ready')::bigint,(view#>>'{my_facts,ready_at}')::bigint);
 hi:=greatest((view->>'deadline')::bigint,(view#>>'{my_facts,deadline}')::bigint);
 IF p?'rule' THEN
  SELECT * INTO source FROM public.trip_commitment_recurrences WHERE id=(p->>'rule')::uuid AND trip_id=target FOR SHARE;
  digest:=encode(sha256(convert_to(to_jsonb(source)::text,'UTF8')),'hex');
  IF source.id IS NULL OR digest IS DISTINCT FROM p->>'revision' OR (lo,hi) IS DISTINCT FROM ((p->>'lo')::bigint,(p->>'hi')::bigint)
   OR view->'version' IS DISTINCT FROM p->'version' THEN RETURN '{"error":"conflict"}'; END IF;
  INSERT INTO public.trail_personal_routine_decisions VALUES(target,actor,source.id,digest,(p->>'attending')::boolean,lo,hi,p->'intervals')
  ON CONFLICT(trip,person,rule) DO UPDATE SET revision=excluded.revision,attending=excluded.attending,lo=excluded.lo,hi=excluded.hi,intervals=excluded.intervals;
 END IF;
 RETURN jsonb_build_object('version',view->'version','lo',lo,'hi',hi,'rules',coalesce((SELECT jsonb_agg(jsonb_build_object('source',to_jsonb(r),
 'revision',encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex'),'attending',CASE WHEN d.revision=encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex')
 AND d.lo<=routine_window.lo AND d.hi>=routine_window.hi THEN d.attending END) ORDER BY r.id)
 FROM public.trail_calendar_rules(target,lo,hi) r LEFT JOIN public.trail_personal_routine_decisions d ON d.rule=r.id AND d.trip=target AND d.person=actor),'[]'));
END; $$;

CREATE FUNCTION public.trip_group_calendar_entries(target uuid,person uuid,lo bigint,hi bigint,excluded uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH applicable AS (
 SELECT i.id,CASE WHEN i.creator_id=person OR (
   (i.privacy_scope IN ('crew','trip','public','friends_nearby') OR
     (i.privacy_scope='selected_participants' AND EXISTS(SELECT FROM public.trip_plan_item_audience a
        WHERE a.plan_item_id=i.id AND a.trip_id=target AND a.added_by=i.creator_id AND a.member_id=person)))
   AND (i.location_is_private IS FALSE OR EXISTS(SELECT FROM public.trip_private_anchor_shares s
     WHERE s.plan_item_id=i.id AND s.trip_id=target AND s.owner_id=i.creator_id AND s.member_id=person)))
   THEN i.place_id END AS place_id,floor(extract(epoch FROM i.starts_at))::bigint start_s,
  ceil(extract(epoch FROM i.ends_at))::bigint end_s FROM public.trip_plan_items i
 WHERE i.trip_id=target AND NOT (i.id=ANY(excluded)) AND i.removed_at IS NULL AND coalesce(i.status,'') NOT IN ('cancelled','canceled')
 AND ((i.privacy_scope='private' AND i.creator_id=person) OR EXISTS(SELECT FROM public.trip_plan_participants a
    WHERE a.plan_id=i.id AND a.user_id=person AND a.attendance_state='going'))
 AND (i.starts_at IS NULL OR i.starts_at<to_timestamp(hi)) AND (i.ends_at IS NULL OR i.ends_at>to_timestamp(lo))
 ), complete AS (SELECT *,place_id IS NOT NULL AND start_s IS NOT NULL AND end_s>start_s AS ok FROM applicable)
 SELECT jsonb_build_object('complete',NOT EXISTS(SELECT FROM complete WHERE ok IS NOT TRUE),
  'unassigned_commitment',EXISTS(SELECT FROM public.trip_commitments cm WHERE cm.trip_id=target
    AND (cm.starts_at IS NULL OR cm.starts_at>=to_timestamp(lo))
    AND (coalesce(cm.required_arrival_at,cm.starts_at) IS NULL OR coalesce(cm.required_arrival_at,cm.starts_at)
         - coalesce(cm.prep_duration,interval '0')<to_timestamp(hi))),
  'commitments',coalesce(jsonb_agg(jsonb_build_object('id','trip:'||id,'place',place_id,'start',start_s,'end',end_s)
   ORDER BY id) FILTER(WHERE ok),'[]'::jsonb)) FROM complete;
$$;
CREATE FUNCTION public.trip_group_calendar_for_person(target uuid,person uuid,lo bigint,hi bigint,excluded uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH base AS (SELECT public.trip_group_calendar_entries(target,person,lo,hi,excluded) v),
 decisions AS (SELECT r.id,d.rule,d.intervals FROM public.trail_calendar_rules(target,lo,hi) r LEFT JOIN public.trail_personal_routine_decisions d
 ON d.trip=target AND d.person=$2 AND d.rule=r.id AND d.lo<=$3 AND d.hi>=$4 AND d.revision=encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex'))
 SELECT v||jsonb_build_object('recurrence_complete',NOT EXISTS(SELECT FROM decisions WHERE rule IS NULL),'commitments',
 (v->'commitments')||coalesce((SELECT jsonb_agg(x ORDER BY x->>'id') FROM decisions d CROSS JOIN LATERAL jsonb_array_elements(d.intervals) x
 WHERE (x->>'start')::bigint<$4 AND (x->>'end')::bigint>$3),'[]')) FROM base;
$$;
CREATE OR REPLACE FUNCTION public.trip_group_native_calendar(target uuid,person uuid,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.trip_group_calendar_for_person(target,person,lo,hi,'{}');
$$;
REVOKE ALL ON FUNCTION public.trip_group_calendar_for_person(uuid,uuid,bigint,bigint,uuid[]),public.trip_group_calendar_entries(uuid,uuid,bigint,bigint,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.trail_calendar_rules(uuid,bigint,bigint),public.trail_member_routines(uuid,uuid,uuid,jsonb),public.trip_group_native_calendar(uuid,uuid,bigint,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_member_routines(uuid,uuid,uuid,jsonb),public.trip_group_native_calendar(uuid,uuid,bigint,bigint) TO service_role;
COMMIT;
