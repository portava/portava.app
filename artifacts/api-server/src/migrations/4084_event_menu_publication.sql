BEGIN;
-- The owner records an immutable command receipt. Retries never reapply a
-- superseded session, a withdrawn consent or an older quote.
CREATE TABLE public.event_menu_publications (
  command_id uuid PRIMARY KEY, kind text NOT NULL, actor uuid REFERENCES public.profiles ON DELETE CASCADE, fingerprint bytea NOT NULL, resource_key text NOT NULL, source_receipt text,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE public.event_menu_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_menu_publications FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT, INSERT ON public.event_menu_publications TO service_role;

-- A measured round-trip quote may refer to the two canonical stops of a plan
-- originally drawn with approximate legs. Keep it private to the menu context.
ALTER TABLE public.event_menu_route_terms
 ALTER COLUMN outward DROP NOT NULL, ALTER COLUMN homeward DROP NOT NULL,
 ADD COLUMN quote_plan uuid REFERENCES public.route_plans ON DELETE CASCADE,
 ADD COLUMN origin_stop uuid REFERENCES public.route_stops ON DELETE CASCADE,
 ADD COLUMN visit_stop uuid REFERENCES public.route_stops ON DELETE CASCADE,
 ADD COLUMN origin_revision timestamptz, ADD COLUMN visit_revision timestamptz,
 ADD CONSTRAINT menu_route_evidence CHECK (
 (quote_plan IS NULL AND outward IS NOT NULL AND homeward IS NOT NULL) OR
 (quote_plan IS NOT NULL AND outward IS NULL AND homeward IS NULL AND origin_stop IS NOT NULL AND visit_stop IS NOT NULL
 AND origin_stop<>visit_stop AND origin_revision IS NOT NULL AND visit_revision IS NOT NULL));

-- On a Trips route built from plan items, resolve the canonical place through
-- the viewer's own active item. Never resolve another member's private anchor.
CREATE FUNCTION public.event_menu_stop_matches(s public.route_stops, place_key uuid, c public.event_menu_contexts)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT (s.source_type='place' AND s.source_id=place_key::text) OR
   (s.source_type='plan_item' AND c.trip IS NOT NULL AND EXISTS (
     SELECT FROM public.trip_plan_items i WHERE i.id::text=s.source_id AND i.trip_id=c.trip AND i.creator_id=c.viewer
       AND i.removed_at IS NULL AND i.source_type='place' AND i.source_id=place_key::text))
$$;
REVOKE ALL ON FUNCTION public.event_menu_stop_matches(public.route_stops,uuid,public.event_menu_contexts) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_stop_matches(public.route_stops,uuid,public.event_menu_contexts) TO service_role;

CREATE FUNCTION public.event_menu_quoted_routes(c public.event_menu_contexts)
RETURNS TABLE(place_id uuid, terms jsonb) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT q.place_id,jsonb_build_object('origin_id',c.origin,'out_s',q.out_seconds,'return_s',q.return_seconds,
   'cost_minor',q.cost_minor,'observed_s',q.observed_s,'valid_until_s',q.until_s)
 FROM public.event_menu_route_terms q JOIN public.route_plans p ON p.id=q.quote_plan
 JOIN public.route_stops a ON a.id=q.origin_stop AND a.route_plan_id=p.id
 JOIN public.route_stops b ON b.id=q.visit_stop AND b.route_plan_id=p.id
 WHERE q.context_id=c.id AND p.owner_user_id=c.viewer AND p.trip_id IS NOT DISTINCT FROM c.trip
 AND p.status IN ('draft','active') AND p.updated_at=q.plan_updated_at
 AND a.updated_at=q.origin_revision AND b.updated_at=q.visit_revision
 AND public.event_menu_stop_matches(a,c.origin,c) AND public.event_menu_stop_matches(b,q.place_id,c) AND q.party=c.party AND q.currency=c.currency
$$;
REVOKE ALL ON FUNCTION public.event_menu_quoted_routes(public.event_menu_contexts) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_quoted_routes(public.event_menu_contexts) TO service_role;

DO $migration$
DECLARE definition text; anchor text := '), candidates AS (';
BEGIN
 SELECT pg_get_functiondef('public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)'::regprocedure) INTO definition;
 IF (length(definition)-length(replace(definition,anchor,'')))<>length(anchor) THEN
   RAISE EXCEPTION '4083 event menu route join has changed';
 END IF;
 IF strpos(definition,$old$m.role IN ('owner','member')$old$)=0 THEN RAISE EXCEPTION '4083 trip scope has changed'; END IF;
 definition:=replace(definition,$old$m.role IN ('owner','member')$old$,
   $new$m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'$new$);
 EXECUTE replace(definition,anchor,' UNION ALL SELECT r.place_id,r.terms FROM ctx c JOIN public.event_menu_contexts owner_ctx ON owner_ctx.id=c.id CROSS JOIN LATERAL public.event_menu_quoted_routes(owner_ctx) r
 WHERE r.place_id IN (SELECT place_id FROM event_rows)
'||anchor);
END $migration$;

CREATE FUNCTION public.publish_event_menu(p_kind text,p_actor uuid,p_device uuid,p_command uuid,p jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 t bigint := floor(extract(epoch FROM statement_timestamp())); scope text:=p->>'surface'; trip_key uuid:=(p->>'trip')::uuid;
 fingerprint bytea:=sha256(convert_to(jsonb_build_array(p_kind,p_actor,p_device,p)::text,'UTF8'));
 previous public.event_menu_publications; ctx public.event_menu_contexts; old_grant public.event_menu_history_grants;
 ev public.events; plan public.route_plans; a public.route_stops; b public.route_stops;
 observed bigint:=(p->>'observed_s')::bigint; deadline bigint:=(p->>'until_s')::bigint; history jsonb; seen uuid[];
BEGIN
 IF p_command IS NULL OR p_kind NOT IN ('session','source','fare','grant','withdraw') OR
    (p_kind<>'fare' AND p_actor IS NULL) THEN RETURN 'invalid'; END IF;
 IF p_kind='source' AND NOT EXISTS(SELECT FROM public.profiles WHERE id=p_actor AND role='admin') THEN RETURN 'forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_command::text,4084));
 SELECT * INTO previous FROM public.event_menu_publications WHERE command_id=p_command;
 IF FOUND THEN RETURN CASE WHEN previous.fingerprint=fingerprint THEN 'replayed' ELSE 'conflict' END; END IF;
 IF p_kind<>'withdraw' AND (deadline IS NULL OR deadline<=t) THEN RETURN 'expired'; END IF;
 IF p_kind IN ('source','fare') AND (observed IS NULL OR observed>t OR observed>=deadline) THEN RETURN 'invalid'; END IF;

 IF p_kind='session' THEN
   IF p_device IS NULL OR scope NOT IN ('pulse','trip_planning') OR (scope='pulse')<>(trip_key IS NULL)
     OR (p->>'ends_s')::bigint<=greatest(t,(p->>'starts_s')::bigint) THEN RETURN 'invalid'; END IF;
   IF trip_key IS NOT NULL AND NOT EXISTS(SELECT FROM public.trips tr JOIN public.trip_members m ON m.trip_id=tr.id
      WHERE tr.id=trip_key AND lower(tr.destination_city)=lower(p->>'city') AND m.user_id=p_actor AND m.status='accepted'
      AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN 'forbidden'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_actor,p_device,scope,trip_key,lower(p->>'city'))::text,4084));
   BEGIN
     SELECT * INTO STRICT ctx FROM public.event_menu_contexts WHERE viewer=p_actor AND device_session=p_device AND surface=scope
       AND trip IS NOT DISTINCT FROM trip_key AND lower(city)=lower(p->>'city') AND until_s>t AND ends_s>t FOR UPDATE;
   EXCEPTION WHEN no_data_found THEN ctx:=NULL;
             WHEN too_many_rows THEN RETURN 'conflict';
   END;
   seen:=ARRAY(SELECT DISTINCT item_id::uuid FROM public.rank_events WHERE user_id=p_actor AND session_id=(p->>'session')::uuid
     AND item_kind='event' AND item_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ORDER BY 1 LIMIT 2049);
   IF cardinality(seen)>2048 THEN RETURN 'invalid'; END IF;
   IF ctx.id IS DISTINCT FROM (p->>'replaces')::uuid THEN RETURN 'conflict'; END IF;
   IF ctx.id IS NOT NULL THEN DELETE FROM public.event_menu_contexts WHERE id=ctx.id; END IF;
   INSERT INTO public.event_menu_contexts VALUES (p_command,(p->>'session')::uuid,p_device,p_actor,scope,trip_key,p->>'city',
     (p->>'origin')::uuid,(p->>'starts_s')::bigint,(p->>'ends_s')::bigint,t,deadline,(p->>'budget_minor')::bigint,
     p->>'currency',(p->>'party')::integer,(p->>'menu_size')::integer,p->'interests',
     ARRAY(SELECT jsonb_array_elements_text(p->'requirements')),
     seen,
     ARRAY(SELECT jsonb_array_elements_text(p->'hidden_ids')::uuid));
 ELSIF p_kind='source' THEN
   SELECT * INTO ev FROM public.events WHERE id=(p->>'event')::uuid FOR UPDATE;
   IF NOT FOUND OR ev.updated_at<>(p->>'event_revision')::timestamptz OR observed<floor(extract(epoch FROM ev.updated_at)) THEN RETURN 'conflict'; END IF;
   IF ev.price_type IS NULL OR ev.price_type NOT IN ('free','external')
     OR (ev.price_type='external') IS DISTINCT FROM ((p->'quote'->>'minor') IS NOT NULL) THEN RETURN 'invalid'; END IF;
   INSERT INTO public.event_menu_source_terms AS s VALUES (ev.id,ev.updated_at,(p->>'place')::uuid,(p->>'revision')::bigint,observed,deadline,
      p->>'safety',ARRAY(SELECT jsonb_array_elements_text(p->'categories')),ARRAY(SELECT jsonb_array_elements_text(p->'requirements')),
      (p->>'quality_bp')::int,(p->>'exposures')::bigint,(p->>'successes')::bigint,(p->>'trend_bp')::int,
      (p->'quote'->>'minor')::bigint,p->'quote'->>'currency',(p->'quote'->>'party')::int,p->>'receipt')
   ON CONFLICT(event_id) DO UPDATE SET (event_updated_at,place_id,revision,observed_s,until_s,safety,categories,requirements,quality_bp,
     exposures,successes,trend_bp,quoted_minor,quoted_currency,quoted_party,receipt) =
     (excluded.event_updated_at,excluded.place_id,excluded.revision,excluded.observed_s,excluded.until_s,excluded.safety,excluded.categories,
      excluded.requirements,excluded.quality_bp,excluded.exposures,excluded.successes,excluded.trend_bp,excluded.quoted_minor,excluded.quoted_currency,excluded.quoted_party,excluded.receipt)
   WHERE excluded.revision>s.revision AND excluded.observed_s>=s.observed_s;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 ELSIF p_kind='fare' THEN
   SELECT * INTO ctx FROM public.event_menu_contexts WHERE id=(p->>'context')::uuid AND until_s>t AND ends_s>t FOR SHARE;
   IF NOT FOUND OR ctx.party<>(p->>'party')::int OR ctx.currency<>p->>'currency' THEN RETURN 'conflict'; END IF;
   IF ctx.trip IS NOT NULL AND NOT EXISTS(SELECT FROM public.trip_members m JOIN public.trips tr ON tr.id=m.trip_id
      WHERE m.trip_id=ctx.trip AND lower(tr.destination_city)=lower(ctx.city) AND m.user_id=ctx.viewer AND m.status='accepted'
      AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN 'forbidden'; END IF;
   SELECT * INTO plan FROM public.route_plans WHERE id=(p->>'plan')::uuid AND owner_user_id=ctx.viewer
     AND trip_id IS NOT DISTINCT FROM ctx.trip AND status IN ('draft','active') AND updated_at=(p->>'plan_revision')::timestamptz FOR SHARE;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
   SELECT * INTO a FROM public.route_stops s WHERE id=(p->>'origin_stop')::uuid AND route_plan_id=plan.id
     AND public.event_menu_stop_matches(s,ctx.origin,ctx) AND updated_at=(p->>'origin_revision')::timestamptz FOR SHARE;
   SELECT * INTO b FROM public.route_stops s WHERE id=(p->>'visit_stop')::uuid AND route_plan_id=plan.id
     AND public.event_menu_stop_matches(s,(p->>'place')::uuid,ctx) AND updated_at=(p->>'visit_revision')::timestamptz FOR SHARE;
   IF a.id IS NULL OR b.id IS NULL OR a.id=b.id OR observed<floor(extract(epoch FROM greatest(plan.updated_at,a.updated_at,b.updated_at))) THEN RETURN 'conflict'; END IF;
   INSERT INTO public.event_menu_route_terms AS q (context_id,place_id,out_provider,return_provider,out_mode,return_mode,plan_updated_at,
     out_seconds,return_seconds,cost_minor,currency,party,observed_s,until_s,receipt,quote_plan,origin_stop,visit_stop,origin_revision,visit_revision)
   VALUES(ctx.id,(p->>'place')::uuid,p->'outward'->>'provider',p->'homeward'->>'provider',p->'outward'->>'mode',p->'homeward'->>'mode',
     plan.updated_at,(p->'outward'->>'seconds')::int,(p->'homeward'->>'seconds')::int,(p->>'cost_minor')::bigint,ctx.currency,ctx.party,
     observed,deadline,p->>'receipt',plan.id,a.id,b.id,a.updated_at,b.updated_at)
   ON CONFLICT(context_id,place_id) DO UPDATE SET (outward,homeward,out_provider,return_provider,out_mode,return_mode,plan_updated_at,
     out_seconds,return_seconds,cost_minor,currency,party,observed_s,until_s,receipt,quote_plan,origin_stop,visit_stop,origin_revision,visit_revision)=
     (NULL,NULL,excluded.out_provider,excluded.return_provider,excluded.out_mode,excluded.return_mode,excluded.plan_updated_at,excluded.out_seconds,
      excluded.return_seconds,excluded.cost_minor,excluded.currency,excluded.party,excluded.observed_s,excluded.until_s,excluded.receipt,excluded.quote_plan,
      excluded.origin_stop,excluded.visit_stop,excluded.origin_revision,excluded.visit_revision) WHERE excluded.observed_s>q.observed_s;
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 ELSE
   IF p_kind='grant' AND NOT EXISTS(SELECT FROM public.compass_settings WHERE user_id=p_actor AND use_history FOR SHARE) THEN RETURN 'forbidden'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||scope,4084));
   SELECT * INTO old_grant FROM public.event_menu_history_grants WHERE viewer=p_actor AND surface=scope FOR UPDATE;
   IF p_kind='grant' THEN
     IF old_grant.receipt IS DISTINCT FROM (p->>'replaces') THEN RETURN 'conflict'; END IF;

     SELECT coalesce(jsonb_object_agg(category,least(n,10000)),'{}') INTO history FROM (
       SELECT category,count(*) AS n FROM public.event_attendee_states attendance JOIN public.events e ON e.id=attendance.event_id
       JOIN public.event_menu_source_terms s ON s.event_id=e.id AND s.event_updated_at=e.updated_at
       CROSS JOIN LATERAL unnest(s.categories) category WHERE attendance.user_id=p_actor AND e.state='completed'
       AND e.ends_at<=statement_timestamp() AND attendance.confirmed_at<=statement_timestamp() AND attendance.no_show_at IS NULL
       AND e.visibility='public' AND s.observed_s<=t AND t<s.until_s GROUP BY category) grouped;
     INSERT INTO public.event_menu_history_grants VALUES(p_actor,scope,t,deadline,NULL,p_command::text,history)
     ON CONFLICT(viewer,surface) DO UPDATE SET granted_s=t,until_s=deadline,revoked_at=NULL,receipt=p_command::text,interests=history;
   ELSE
     INSERT INTO public.event_menu_history_grants VALUES(p_actor,scope,t,t+1,statement_timestamp(),p_command::text,'{}')
     ON CONFLICT(viewer,surface) DO UPDATE SET revoked_at=statement_timestamp(),receipt=p_command::text,interests='{}';
   END IF;
 END IF;
 INSERT INTO public.event_menu_publications(command_id,kind,actor,fingerprint,resource_key,source_receipt)
 VALUES(p_command,p_kind,p_actor,fingerprint,CASE p_kind WHEN 'session' THEN p_command::text WHEN 'source' THEN p->>'event'
    WHEN 'fare' THEN (p->>'context')||'/'||(p->>'place') ELSE scope END,p->>'receipt');
 RETURN 'published';
END $$;
REVOKE ALL ON FUNCTION public.publish_event_menu(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_event_menu(text,uuid,uuid,uuid,jsonb) TO service_role;
-- Disabling global history retires every surface grant, even if the setting
-- is later re-enabled. This applies to the existing Compass settings writer.
CREATE FUNCTION public.retire_event_menu_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_RELID='public.compass_settings'::regclass THEN
   UPDATE public.event_menu_history_grants SET revoked_at=statement_timestamp(),receipt=gen_random_uuid()::text,interests='{}'
     WHERE viewer=OLD.user_id AND revoked_at IS NULL;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.retire_event_menu_history() FROM PUBLIC,anon,authenticated,service_role;
UPDATE public.event_menu_history_grants g SET revoked_at=statement_timestamp(),receipt=gen_random_uuid()::text,interests='{}'
 WHERE g.revoked_at IS NULL AND NOT EXISTS(SELECT FROM public.compass_settings prefs WHERE prefs.user_id=g.viewer AND prefs.use_history);
CREATE TRIGGER retire_event_menu_history AFTER UPDATE OF use_history ON public.compass_settings
 FOR EACH ROW WHEN (OLD.use_history AND NOT NEW.use_history) EXECUTE FUNCTION public.retire_event_menu_history();
CREATE TRIGGER retire_deleted_menu_history AFTER DELETE ON public.compass_settings
 FOR EACH ROW EXECUTE FUNCTION public.retire_event_menu_history();
COMMIT;
