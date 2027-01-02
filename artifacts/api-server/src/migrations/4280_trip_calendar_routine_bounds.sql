BEGIN;
-- The private-day reader cannot assign trip-wide rules to a particular person.
-- Search the complete start-date range whose occupancy can intersect [lo, hi).
-- This replaces the existing invoker function in place and preserves its grants.
CREATE OR REPLACE FUNCTION public.trip_group_native_calendar(target uuid,person uuid,lo bigint,hi bigint)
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
 WHERE i.trip_id=target AND i.removed_at IS NULL AND coalesce(i.status,'') NOT IN ('cancelled','canceled')
 AND ((i.privacy_scope='private' AND i.creator_id=person) OR EXISTS(SELECT FROM public.trip_plan_participants a
    WHERE a.plan_id=i.id AND a.user_id=person AND a.attendance_state='going'))
 AND (i.starts_at IS NULL OR i.starts_at<to_timestamp(hi)) AND (i.ends_at IS NULL OR i.ends_at>to_timestamp(lo))
 ), complete AS (SELECT *,place_id IS NOT NULL AND start_s IS NOT NULL AND end_s>start_s AS ok FROM applicable)
 SELECT jsonb_build_object('complete',NOT EXISTS(SELECT FROM complete WHERE ok IS NOT TRUE),
  -- The kernel's trip-wide rules carry no personal attendance allocation.
  -- Keep a potentially applicable rule unknown instead of assuming that it belongs to everyone or nobody.
  'recurrence_complete',NOT EXISTS(SELECT FROM public.trip_commitment_recurrences rule WHERE rule.trip_id=target
    AND rule.effective_from<=((to_timestamp(hi + extract(epoch FROM coalesce(rule.arrival_lead,interval '0'))
      + extract(epoch FROM coalesce(rule.prep_duration,interval '0'))) - interval '1 microsecond') AT TIME ZONE rule.timezone)::date
    AND rule.effective_until>=(to_timestamp(lo-coalesce(extract(epoch FROM rule.duration),0)) AT TIME ZONE rule.timezone)::date),
  'unassigned_commitment',EXISTS(SELECT FROM public.trip_commitments cm WHERE cm.trip_id=target
    AND (cm.starts_at IS NULL OR cm.starts_at>=to_timestamp(lo))
    AND (coalesce(cm.required_arrival_at,cm.starts_at) IS NULL OR coalesce(cm.required_arrival_at,cm.starts_at)
         - coalesce(cm.prep_duration,interval '0')<to_timestamp(hi))),
  'commitments',coalesce(jsonb_agg(jsonb_build_object('id','trip:'||id,'place',place_id,'start',start_s,'end',end_s)
   ORDER BY id) FILTER(WHERE ok),'[]'::jsonb)) FROM complete;
$$;
COMMIT;
