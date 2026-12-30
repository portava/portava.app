-- Local review only. This candidate cannot replace the recorded 4485 migration.
-- Preserve the locked application and page during the decision. No rows or grants are changed.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE f oid := to_regprocedure('public.rab_decide_application(uuid,jsonb,jsonb)');
BEGIN
  IF f IS NULL OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) NOT IN ('5489548ec7d41522c84aa07d578a4321','1162a71dde8e05d0392ba27d0f5fb910')
    OR (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='rab_decide_application')<>1 THEN
    RAISE EXCEPTION 'Unrecognized Buddy decision function. Check 4485 and subsequent changes.';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=f AND NOT prosecdef AND provolatile='v'
      AND proconfig=ARRAY['search_path=pg_catalog, public'] AND proowner='postgres'::regrole) THEN
    RAISE EXCEPTION 'Unexpected Buddy decision owner, security, volatility or search path';
  END IF;
  IF NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4485_rab_application_decision.sql'
      AND checksum='c1e3214061461cce1fe0f4668359964de2ec81ba730176890595fe41df246483' FOR SHARE) THEN
    RAISE EXCEPTION 'The receipt for 4485 does not match the approved source';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.rab_decide_application(p_application uuid,p_seen jsonb DEFAULT NULL,p_decision jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE state jsonb; app public.rent_buddy_applications; page public.rent_buddy_profiles;
  wanted jsonb := nullif(p_decision->'page','null'); decision text := p_decision->>'status'; at timestamptz;
BEGIN
  IF (p_seen IS NULL)<>(p_decision IS NULL) OR (p_decision IS NOT NULL AND (p_decision->>'admin_id' IS NULL OR p_decision->>'decide' IS NULL
       OR p_decision->>'record' IS NULL OR decision IS NULL OR decision NOT IN ('approved','rejected','under_review'))) THEN
    RAISE EXCEPTION 'rab_decide_application: what was seen, and a whole decision, are needed' USING ERRCODE='22023';
  END IF;
  IF p_decision IS NOT NULL THEN
    PERFORM 1 FROM public.profiles WHERE id=(SELECT user_id FROM public.rent_buddy_applications WHERE id=p_application) FOR KEY SHARE;
    SELECT * INTO app FROM public.rent_buddy_applications WHERE id=p_application FOR NO KEY UPDATE;
    -- Use only the page we locked. If it was missing, a concurrent insert must cause
    -- ON CONFLICT below to return changed, even if it commits after the state comparison.
    SELECT * INTO page FROM public.rent_buddy_profiles WHERE user_id=app.user_id FOR NO KEY UPDATE;
  END IF;

  -- p_seen must match this capability as well. A concurrent reversal cannot
  -- turn a note into a new decision between the server's read and write.
  SELECT jsonb_build_object(
    'notice_version',1,
    'application',jsonb_build_object('user_id',a.user_id,'status',a.status,'city',a.city,'categories',a.categories,'languages',a.languages,
      'review_notes',a.review_notes,'reviewed_by',a.reviewed_by,'reviewed_at',a.reviewed_at,'updated_at',a.updated_at),
    'page',CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('id',b.id,'status',b.status,'admin_status',b.admin_status,'risk_hold',b.risk_hold,
      'city',b.city,'categories',b.categories,'languages',b.languages,'updated_at',b.updated_at) END,
    'recorded',EXISTS (SELECT FROM public.rent_buddy_admin_actions r WHERE r.target_type='application' AND r.target_id=a.id::text
      AND r.action='status_changed_to_'||a.status AND (a.reviewed_at IS NULL OR r.created_at>=a.reviewed_at OR r.id=k.id)))
    INTO state
    FROM public.rent_buddy_applications a LEFT JOIN public.rent_buddy_profiles b ON b.user_id=a.user_id
    CROSS JOIN LATERAL (SELECT overlay(overlay(left(encode(sha256(convert_to('rent_buddy_admin_action:application:'||a.id||':status_changed_to_'||a.status
      ||':'||floor(extract(epoch FROM a.reviewed_at)*1000)::bigint,'UTF8')),'hex'),32) placing '8' FROM 13) placing 'a' FROM 17)::uuid AS id) k
    WHERE a.id=p_application;
  IF state IS NULL THEN RETURN jsonb_build_object('outcome','none'); END IF;
  IF p_decision IS NULL THEN RETURN jsonb_build_object('outcome','read','state',state); END IF;
  IF state<>p_seen THEN RETURN jsonb_build_object('outcome','changed'); END IF;

  -- In whole milliseconds, as the server writes and reads times, and later than whatever is stored.
  at := date_trunc('milliseconds',greatest(clock_timestamp(),app.updated_at,page.updated_at))+interval '1 millisecond';

  -- The page comes first: when somebody makes one at this moment, nothing else is written yet.
  IF wanted IS NOT NULL AND page.id IS NULL THEN
    INSERT INTO public.rent_buddy_profiles(user_id,city,categories,languages,status,admin_status,updated_at)
      VALUES(app.user_id,wanted->>'city',ARRAY(SELECT jsonb_array_elements_text(wanted->'categories')),ARRAY(SELECT jsonb_array_elements_text(wanted->'languages')),
        (wanted->>'status')::public.rent_buddy_status,wanted->>'admin_status',at)
      ON CONFLICT (user_id) DO NOTHING RETURNING * INTO page;
    IF page.id IS NULL THEN RETURN jsonb_build_object('outcome','changed'); END IF;
  ELSIF wanted IS NOT NULL THEN
    UPDATE public.rent_buddy_profiles SET city=coalesce(wanted->>'city',city),
        categories=CASE WHEN wanted ? 'categories' THEN ARRAY(SELECT jsonb_array_elements_text(wanted->'categories')) ELSE categories END,
        languages=CASE WHEN wanted ? 'languages' THEN ARRAY(SELECT jsonb_array_elements_text(wanted->'languages')) ELSE languages END,
        status=coalesce((wanted->>'status')::public.rent_buddy_status,status),admin_status=coalesce(wanted->>'admin_status',admin_status),updated_at=at
      WHERE id=page.id RETURNING * INTO page;
  END IF;

  IF (p_decision->>'decide')::boolean THEN
    UPDATE public.rent_buddy_applications SET status=decision::public.rent_buddy_application_status,review_notes=p_decision->>'notes',
      reviewed_by=CASE WHEN app.status::text=decision THEN reviewed_by ELSE (p_decision->>'admin_id')::uuid END,
      reviewed_at=CASE WHEN app.status::text=decision THEN reviewed_at ELSE at END,updated_at=at WHERE id=p_application;
  END IF;

  -- The decision that was there and has no record, and then this one. Of one without a time nobody knows who made it or when:
  -- it gets a record when this press says the same.
  INSERT INTO public.rent_buddy_admin_actions(id,admin_id,target_type,target_id,action,notes,created_at)
    SELECT coalesce(overlay(overlay(left(encode(sha256(convert_to('rent_buddy_admin_action:application:'||p_application||':status_changed_to_'||d.status
        ||':'||floor(extract(epoch FROM d.decided)*1000)::bigint,'UTF8')),'hex'),32) placing '8' FROM 13) placing 'a' FROM 17)::uuid,gen_random_uuid()),
        d.admin_id,'application',p_application::text,'status_changed_to_'||d.status,d.notes,d.written
      FROM (
        SELECT app.status::text,app.reviewed_at,CASE WHEN app.reviewed_at IS NULL THEN coalesce(app.reviewed_by,(p_decision->>'admin_id')::uuid) ELSE app.reviewed_by END,
            CASE WHEN app.reviewed_at IS NULL THEN coalesce(app.review_notes,p_decision->>'notes') ELSE app.review_notes END,
            coalesce(CASE WHEN wanted ? 'status' THEN app.reviewed_at END,now())
          WHERE NOT (state->>'recorded')::boolean AND app.status<>'pending'
            AND (app.reviewed_at IS NOT NULL OR (app.status::text=decision AND NOT (p_decision->>'record')::boolean))
        UNION ALL SELECT decision,at,(p_decision->>'admin_id')::uuid,p_decision->>'notes',at WHERE (p_decision->>'record')::boolean
      ) d(status,decided,admin_id,notes,written);
  RETURN jsonb_build_object('outcome','stored','page',CASE WHEN page.id IS NOT NULL THEN
    jsonb_build_object('id',page.id,'user_id',page.user_id,'city',page.city,'categories',page.categories) END);
END
$$;
DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_decide_application(uuid,jsonb,jsonb)'::regprocedure)<>'1162a71dde8e05d0392ba27d0f5fb910' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (Buddy decision notices): the function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.rab_decide_application(uuid,jsonb,jsonb)'::regprocedure
       AND (g.grantee NOT IN (f.proowner,'service_role'::regrole::oid) OR (g.grantee='service_role'::regrole AND g.is_grantable)))
     OR has_function_privilege('anon','public.rab_decide_application(uuid,jsonb,jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.rab_decide_application(uuid,jsonb,jsonb)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.rab_decide_application(uuid,jsonb,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (Buddy decision notices): the server, and only the server, may run the function';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
