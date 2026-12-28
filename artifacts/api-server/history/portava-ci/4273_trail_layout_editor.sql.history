BEGIN;
CREATE FUNCTION public.trail_stop_is_public(stop uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.places pl WHERE pl.id=stop AND pl.status='active'
   AND pl.merged_into_place_id IS NULL AND public.canonical_place_is_visible(pl.id))
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=stop
   AND g.sensitivity_level IS DISTINCT FROM 'public');
$$;

CREATE OR REPLACE FUNCTION public.read_trail_layout(actor uuid,item uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('layout',l.id,'trail_version',tr.updated_at,
   'can_edit',priv.can_edit,
   'editable_stops',CASE WHEN priv.can_edit AND visible.ok AND l.trail_updated=tr.updated_at THEN
     (SELECT jsonb_agg(jsonb_build_object('id',pl.id,'name',pl.name) ORDER BY s.ord)
        FROM unnest(l.places) WITH ORDINALITY s(id,ord) JOIN public.places pl ON pl.id=s.id)
   END,
   'places',CASE WHEN visible.ok AND l.trail_updated=tr.updated_at THEN l.places END)
 FROM public.trails tr JOIN public.profiles viewer ON viewer.id=actor AND viewer.account_status='active'
 JOIN public.profiles author ON author.id=tr.created_by AND author.account_status='active'
 LEFT JOIN public.trail_itinerary_layouts l ON l.trail=tr.id AND l.current
 CROSS JOIN LATERAL (SELECT coalesce(tr.created_by=actor OR viewer.role='admin',false) AS can_edit) priv
 CROSS JOIN LATERAL (SELECT NOT EXISTS(SELECT FROM unnest(l.places) stop WHERE
    NOT public.trail_stop_is_public(stop)) AS ok) visible
 WHERE tr.id=item AND tr.review_state='approved' AND tr.lifecycle_status='active'
 AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id IN (actor,tr.created_by) AND st.state IN ('banned','suspended')
    AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((actor,tr.created_by),(tr.created_by,actor)))
 AND (visible.ok OR tr.created_by=actor OR viewer.role='admin');
$$;

CREATE OR REPLACE FUNCTION public.publish_trail_layout(actor uuid,item uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE authorized jsonb; old uuid; ids uuid[]; prior public.trail_itinerary_layouts;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(item::text,4092));
 authorized:=public.read_trail_layout(actor,item);
 IF (authorized->>'can_edit') IS DISTINCT FROM 'true'
 THEN RETURN '{"error":"forbidden"}'; END IF;
 IF (authorized->>'trail_version')::timestamptz<>(p->>'trail_version')::timestamptz THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT array_agg(value::uuid ORDER BY ord) INTO ids FROM jsonb_array_elements_text(p->'places') WITH ORDINALITY e(value,ord);
 SELECT * INTO prior FROM public.trail_itinerary_layouts WHERE id=(p->>'id')::uuid;
 IF FOUND THEN
  IF prior.trail=item AND prior.author_id=actor AND prior.places=ids AND prior.trail_updated=(authorized->>'trail_version')::timestamptz
    AND prior.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid THEN RETURN jsonb_build_object('layout',prior.id,'current',prior.current); END IF;
  RETURN '{"error":"conflict"}';
 END IF;
 SELECT id INTO old FROM public.trail_itinerary_layouts WHERE trail=item AND current;
 IF old IS DISTINCT FROM (p->>'replaces')::uuid OR EXISTS(SELECT FROM unnest(ids) place WHERE NOT public.trail_stop_is_public(place))
 THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_itinerary_layouts SET current=false WHERE id=old;
 INSERT INTO public.trail_itinerary_layouts(id,trail,author_id,trail_updated,places,previous)
 VALUES((p->>'id')::uuid,item,actor,(authorized->>'trail_version')::timestamptz,ids,old);
 RETURN jsonb_build_object('layout',p->'id','current',true);
END; $$;
CREATE FUNCTION public.search_trail_layout_stops(actor uuid,item uuid,term text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN public.read_trail_layout(actor,item)->>'can_edit'='true'
 THEN jsonb_build_object('stops',coalesce((
   SELECT jsonb_agg(to_jsonb(hit) ORDER BY lower(hit.name),hit.id)
   FROM (SELECT pl.id,pl.name,pl.city FROM public.places pl
     WHERE length(btrim(term)) BETWEEN 2 AND 100
       AND strpos(lower(pl.name),lower(btrim(term)))>0 AND public.trail_stop_is_public(pl.id)
     ORDER BY lower(pl.name),pl.id LIMIT 20) hit
 ),'[]'::jsonb)) ELSE '{"error":"forbidden"}'::jsonb END;
$$;
REVOKE ALL ON FUNCTION public.search_trail_layout_stops(uuid,uuid,text),public.trail_stop_is_public(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_trail_layout_stops(uuid,uuid,text),public.trail_stop_is_public(uuid) TO service_role;
COMMIT;
