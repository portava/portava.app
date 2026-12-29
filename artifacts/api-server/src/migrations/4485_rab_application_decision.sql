-- The decision about an application to become a Buddy is stored in one step. Tested by
-- src/test/db/rentBuddyAdminDecisions.db.test.ts. Applied nowhere.
--
-- The server wrote the decision, the public page and the record of the decision one after the other. When the second or
-- the third of them failed, an approval stayed without its page or without its record, and every later press had to guess
-- what had happened.
--
-- rab_decide_application writes them together. It is called twice for one press:
--   1  with the application alone it writes nothing. It answers {outcome: read, state}: the application, the page, and
--      whether the decision that the application has now is on record. The server decides by its rules what the press means.
--   2  with that state as p_seen, and with p_decision, it locks the application and the page, looks at the same things
--      again and writes only when all of them are still as they were. It answers in a word:
--        stored    everything was written. `page` is the page as it is now, if there is one
--        changed   somebody was faster: nothing was written
--      none        there is no such application
-- Any other failure is an error, and leaves nothing behind.
--
-- p_decision:
--   admin_id    who presses
--   status      approved, rejected or under_review
--   notes       their words, or null
--   decide      true: the application gets this decision and these words. One that it has already gets the words alone: who
--               decided, and when, stays. false: neither
--   page        what the page gets, or null: any of city, categories, languages, status, admin_status. Without a page one
--               is made of it
--   record      true: this press is a decision of its own and goes on record
--
-- A decision from before this file may be without a record. The first press that writes something puts it on record, in the
-- name and the words of whoever made it, before it is replaced: that is the one record such a decision gets. It has the time
-- of the decision when this press opens or closes the page, and otherwise the time at which it is written: from that the
-- server knows whether the decision may still be news to the person.
-- A record has the id that recordDecision of the server gives it, so that a server without this function finds it as well.
--
-- Locks: the account of the applicant, the application, the page. The deletion of an account takes them in this order, and
-- no other function locks an application.
-- SECURITY INVOKER: the server may write all three tables itself.
-- Rows: none is changed. The earlier server works on with it and does not call it. Safe to run again.
-- Rollback: db/rollback/2026-12-29-4485-rab-application-decision-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE missing text; installed text;
BEGIN
  SELECT string_agg(v.t||'.'||v.c,', ' ORDER BY v.t,v.c) INTO missing FROM (VALUES
      ('rent_buddy_applications','id','uuid'),('rent_buddy_applications','user_id','uuid'),
      ('rent_buddy_applications','status','rent_buddy_application_status'),('rent_buddy_applications','city','text'),
      ('rent_buddy_applications','categories','text[]'),('rent_buddy_applications','languages','text[]'),
      ('rent_buddy_applications','review_notes','text'),('rent_buddy_applications','reviewed_by','uuid'),
      ('rent_buddy_applications','reviewed_at','timestamp with time zone'),('rent_buddy_applications','updated_at','timestamp with time zone'),
      ('rent_buddy_profiles','id','uuid'),('rent_buddy_profiles','user_id','uuid'),('rent_buddy_profiles','city','text'),
      ('rent_buddy_profiles','categories','text[]'),('rent_buddy_profiles','languages','text[]'),
      ('rent_buddy_profiles','status','rent_buddy_status'),('rent_buddy_profiles','admin_status','text'),
      ('rent_buddy_profiles','risk_hold','boolean'),('rent_buddy_profiles','updated_at','timestamp with time zone'),
      ('rent_buddy_admin_actions','id','uuid'),('rent_buddy_admin_actions','admin_id','uuid'),
      ('rent_buddy_admin_actions','target_type','text'),('rent_buddy_admin_actions','target_id','text'),
      ('rent_buddy_admin_actions','action','text'),('rent_buddy_admin_actions','notes','text'),
      ('rent_buddy_admin_actions','created_at','timestamp with time zone')) v(t,c,kind)
    WHERE NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=to_regclass('public.'||v.t) AND a.attname=v.c AND NOT a.attisdropped
      AND a.atttypid=to_regtype(CASE WHEN v.kind LIKE 'rent\_buddy\_%' THEN 'public.'||v.kind ELSE v.kind END));
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4485): columns that this function needs are missing or of another type (%)',missing; END IF;
  -- One page for each person, one row for each id: ON CONFLICT below needs them.
  SELECT string_agg(v.t||'('||v.c||')',', ' ORDER BY v.t) INTO missing FROM (VALUES
      ('rent_buddy_profiles','user_id'),('rent_buddy_applications','id'),('rent_buddy_admin_actions','id')) v(t,c)
    WHERE NOT EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid=to_regclass('public.'||v.t) AND k.contype IN ('p','u')
      AND k.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=k.conrelid AND attname=v.c)]);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4485): a unique key that this function needs is missing (%)',missing; END IF;
  -- Nothing is replaced that is not the text of this file.
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='rab_decide_application';
  IF installed<>'093c96abe32428a6889570cbc2a68da0' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4485): rab_decide_application is not a text this file knows (found %)',installed;
  END IF;
END
$guard$;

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
    PERFORM 1 FROM public.rent_buddy_applications WHERE id=p_application FOR NO KEY UPDATE;
    PERFORM 1 FROM public.rent_buddy_profiles WHERE user_id=(SELECT user_id FROM public.rent_buddy_applications WHERE id=p_application) FOR NO KEY UPDATE;
  END IF;

  SELECT jsonb_build_object(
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

  SELECT * INTO app FROM public.rent_buddy_applications WHERE id=p_application;
  SELECT * INTO page FROM public.rent_buddy_profiles WHERE user_id=app.user_id;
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
COMMENT ON FUNCTION public.rab_decide_application(uuid,jsonb,jsonb) IS
  'Stores the decision about an application, the page and the record of the decision together, over the state it was decided on (4485).';
REVOKE ALL ON FUNCTION public.rab_decide_application(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_decide_application(uuid,jsonb,jsonb) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_decide_application(uuid,jsonb,jsonb)'::regprocedure)<>'093c96abe32428a6889570cbc2a68da0' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4485): the function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.rab_decide_application(uuid,jsonb,jsonb)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role','public.rab_decide_application(uuid,jsonb,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4485): the server, and only the server, may run the function';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
