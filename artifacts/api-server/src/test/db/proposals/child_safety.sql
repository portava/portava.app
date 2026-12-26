-- PROPOSAL, not a migration. Unnumbered: it goes in after market_activation.sql. Nothing applies this file except its test,
-- childSafety.db.test.ts.
--
-- Planning brief of 26 December 2026, question 10: before an upload or an account can be purged, access is blocked, a trained
-- person looks at once, and what exists is protected.
--
--   child_safety_staff      who is trained and may decide. Written by the owner of the database by hand, not by the server
--   child_safety_contacts   the current contact of each authority. Written by hand as well. Empty until somebody confirmed them
--   child_safety_incidents  what happened when: opened, blocked, known, sent, preserved. It never describes or holds content
--   child_safety_files      which files belong to it. While it is held nobody can remove, replace or open one of them
--   child_safety_duties     what has to be done until when (src/lib/markets/childSafetyDuties.ts), and what may not go before when
--   child_safety_log        who did or read what. Only grows
--
-- THE BARRIER works on three levels, because files can be removed in many places: a rule on the storage for signed-in people, a
-- trigger on the records of the files, and child_safety_paths_held(), which the server asks before every removal. A deletion of
-- the account waits until a trained person has decided, and then until the evidence is preserved and the reports are made.
--
-- Nothing here sends anything to anybody.
-- Rollback: child_safety.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$ BEGIN IF to_regprocedure('public.market_feature_ready(text)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (child_safety): market_activation.sql is not applied'; END IF; END $guard$;

CREATE TABLE IF NOT EXISTS public.child_safety_staff (user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE, trained_on date NOT NULL, trained_until date NOT NULL CHECK (trained_until>trained_on AND trained_until<=trained_on+366));
CREATE TABLE IF NOT EXISTS public.child_safety_contacts (market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')), authority text NOT NULL CHECK (length(btrim(authority)) BETWEEN 3 AND 300), channel text NOT NULL CHECK (length(btrim(channel)) BETWEEN 3 AND 500), checked_on date NOT NULL, PRIMARY KEY (market, authority));
CREATE TABLE IF NOT EXISTS public.child_safety_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^CS-[0-9A-F]{10}$'),
  source text NOT NULL CHECK (source IN ('member_report','upload_review','staff')),
  subject_type text NOT NULL CHECK (subject_type IN ('media_asset','post','message','user','event','other')),
  subject_id uuid NOT NULL,
  -- Numbers without a key: the incident outlives the upload and the account.
  media_asset_id uuid,
  account_id uuid,
  report_id uuid,
  markets text[] NOT NULL DEFAULT '{}' CHECK (markets <@ ARRAY['US','VN','JP','PH','TH']),
  state text NOT NULL DEFAULT 'triage' CHECK (state IN ('triage','known','not_confirmed','closed')),
  danger_now boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL DEFAULT now(),
  reported_by_user_at timestamptz,
  transaction_at timestamptz,
  blocked_at timestamptz,
  known_at timestamptz,
  submitted_at timestamptz,
  order_received_at timestamptz,
  preserved_at timestamptz,
  decided_at timestamptz,
  decided_by uuid,
  -- Why it was decided so. Not what is to be seen.
  decision_note text CHECK (length(btrim(decision_note)) BETWEEN 10 AND 1000),
  CONSTRAINT child_safety_incidents_known CHECK ((state='known')<=(known_at IS NOT NULL)),
  CONSTRAINT child_safety_incidents_decided CHECK (state='triage' OR (decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_note IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS child_safety_one_open ON public.child_safety_incidents (subject_type, subject_id) WHERE state IN ('triage','known');
CREATE INDEX IF NOT EXISTS child_safety_asset ON public.child_safety_incidents (media_asset_id) WHERE media_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS child_safety_account ON public.child_safety_incidents (account_id) WHERE account_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.child_safety_files (
  incident_id uuid NOT NULL REFERENCES public.child_safety_incidents(id) ON DELETE RESTRICT, bucket text NOT NULL, path text NOT NULL, kind text NOT NULL CHECK (kind IN ('original','preserved')), PRIMARY KEY (incident_id, bucket, path));
CREATE INDEX IF NOT EXISTS child_safety_files_path ON public.child_safety_files (bucket, path);
CREATE TABLE IF NOT EXISTS public.child_safety_duties (
  incident_id uuid NOT NULL REFERENCES public.child_safety_incidents(id) ON DELETE RESTRICT, duty_id text NOT NULL CHECK (duty_id ~ '^[a-z0-9_]{3,40}$'), kind text NOT NULL CHECK (kind IN ('do','keep')), due_at timestamptz NOT NULL, ours boolean NOT NULL,
  done_at timestamptz, done_by uuid, reference text CHECK (length(btrim(reference)) BETWEEN 3 AND 300), PRIMARY KEY (incident_id, duty_id), CONSTRAINT child_safety_duties_done CHECK ((done_at IS NULL)=(done_by IS NULL)));
CREATE TABLE IF NOT EXISTS public.child_safety_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, incident_id uuid NOT NULL, who uuid, what text NOT NULL CHECK (length(what)<=200), at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION public.child_safety_only_grows() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$ BEGIN RAISE EXCEPTION 'child_safety_only_grows'; END;$fn$;
CREATE OR REPLACE TRIGGER child_safety_log_only_grows BEFORE UPDATE OR DELETE ON public.child_safety_log FOR EACH ROW EXECUTE FUNCTION public.child_safety_only_grows();
CREATE OR REPLACE TRIGGER child_safety_log_not_emptied BEFORE TRUNCATE ON public.child_safety_log FOR EACH STATEMENT EXECUTE FUNCTION public.child_safety_only_grows();
CREATE OR REPLACE TRIGGER child_safety_incident_stays BEFORE DELETE ON public.child_safety_incidents FOR EACH ROW EXECUTE FUNCTION public.child_safety_only_grows();

CREATE OR REPLACE FUNCTION public.child_safety_trained(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.child_safety_staff s JOIN public.profiles p ON p.id=s.user_id WHERE s.user_id=p_user AND p.role='admin' AND p.account_status='active' AND (pg_catalog.now() AT TIME ZONE 'UTC')::date BETWEEN s.trained_on AND s.trained_until
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states x WHERE x.user_id=p.id AND x.state IN ('banned','suspended') AND (x.expires_at IS NULL OR x.expires_at>pg_catalog.now())));
$fn$;
-- Evidence is held from the first moment, and for something that is known until every period is over and every duty is done.
CREATE OR REPLACE FUNCTION public.child_safety_held(p_incident uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce((SELECT i.state='triage' OR (i.state='known' AND (i.preserved_at IS NULL OR EXISTS (SELECT 1 FROM public.child_safety_duties d WHERE d.incident_id=i.id AND ((d.kind='do' AND d.done_at IS NULL) OR (d.kind='keep' AND d.due_at>pg_catalog.now())))
      -- The company is in the United States, so its report is due wherever this happened, and its year begins only when it was sent.
      OR i.submitted_at IS NULL)) FROM public.child_safety_incidents i WHERE i.id=p_incident), false);
$fn$;
CREATE OR REPLACE FUNCTION public.child_safety_paths_held(p_bucket text, p_paths text[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.child_safety_files f WHERE f.bucket=p_bucket AND f.path=ANY(p_paths) AND public.child_safety_held(f.incident_id));
$fn$;
-- Yes: nothing about this account waits for a trained person, for its evidence to be preserved, or for a report.
CREATE OR REPLACE FUNCTION public.child_safety_account_free(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM public.child_safety_incidents i WHERE i.account_id=p_user AND (i.state='triage' OR (i.state='known' AND (i.preserved_at IS NULL OR EXISTS (SELECT 1 FROM public.child_safety_duties d WHERE d.incident_id=i.id AND d.kind='do' AND d.done_at IS NULL)))));
$fn$;

-- ── The barrier ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.child_safety_media_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE was jsonb := to_jsonb(OLD); is_now jsonb := CASE WHEN TG_OP='UPDATE' THEN to_jsonb(NEW) END;
BEGIN
  IF TG_OP='DELETE' OR (is_now->>'purge_status' IS DISTINCT FROM was->>'purge_status' AND is_now->>'purge_status' IN ('pending','completed')) OR is_now->>'storage_path' IS DISTINCT FROM was->>'storage_path'
      -- It was blocked. Nobody sets it free but the decision of a trained person.
      OR (is_now->>'moderation_status' IS DISTINCT FROM was->>'moderation_status' AND is_now->>'moderation_status' IN ('approved','active','pending','processing','limited')) THEN
    IF public.child_safety_paths_held(was->>'storage_bucket',array_remove(ARRAY[was->>'storage_path',was->>'thumbnail_path',was->>'thumbnail_storage_path',was->>'feed_storage_path'],NULL)) AND pg_catalog.current_setting('portava.child_safety_step',true) IS DISTINCT FROM 'yes' THEN
      RAISE EXCEPTION 'child_safety_hold' USING HINT='A safety check has to be finished first.'; END IF;
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;$fn$;
CREATE OR REPLACE TRIGGER aa_child_safety_media_guard BEFORE UPDATE OR DELETE ON public.media_assets FOR EACH ROW EXECUTE FUNCTION public.child_safety_media_guard();
CREATE OR REPLACE TRIGGER aa_child_safety_media_guard BEFORE UPDATE OR DELETE ON public.post_media FOR EACH ROW EXECUTE FUNCTION public.child_safety_media_guard();
-- Signed-in people reach the storage without our server. A held file is not there for them: not to open, replace or remove.
DROP POLICY IF EXISTS child_safety_held_files ON storage.objects;
CREATE POLICY child_safety_held_files ON storage.objects AS RESTRICTIVE FOR ALL TO anon, authenticated USING (NOT public.child_safety_paths_held(bucket_id, ARRAY[name])) WITH CHECK (NOT public.child_safety_paths_held(bucket_id, ARRAY[name]));
CREATE OR REPLACE FUNCTION public.child_safety_deletion_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN IF NOT public.child_safety_account_free(NEW.user_id) THEN RAISE EXCEPTION 'child_safety_hold' USING HINT='A safety check has to be finished first.'; END IF; RETURN NEW; END;$fn$;
CREATE OR REPLACE TRIGGER child_safety_deletion_guard BEFORE UPDATE ON public.user_deletion_requests FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing' AND NEW.user_id IS NOT NULL) EXECUTE FUNCTION public.child_safety_deletion_guard();

-- ── What happens ────────────────────────────────────────────────────────────
-- Opens an incident and blocks the upload in the same step. A second report about the same thing joins the open one.
CREATE OR REPLACE FUNCTION public.child_safety_open(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE i public.child_safety_incidents; kind text := p->>'subject_type'; subject uuid := (p->>'subject_id')::uuid; asset record; files integer := 0;
BEGIN
  IF public.market_feature_ready('child_safety') IS DISTINCT FROM true THEN RAISE EXCEPTION 'market_feature_not_ready: child_safety'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(kind||':'||subject,0));
  SELECT * INTO i FROM public.child_safety_incidents WHERE subject_type=kind AND subject_id=subject AND state IN ('triage','known') FOR UPDATE;
  IF FOUND THEN
    UPDATE public.child_safety_incidents SET danger_now=danger_now OR coalesce((p->>'danger_now')::boolean,false), reported_by_user_at=least(reported_by_user_at,CASE WHEN p->>'source'='member_report' THEN pg_catalog.now() END) WHERE id=i.id RETURNING * INTO i;
    INSERT INTO public.child_safety_log(incident_id,who,what) VALUES(i.id,(p->>'by')::uuid,'reported again: '||(p->>'source')); RETURN pg_catalog.jsonb_build_object('id',i.id,'reference',i.reference,'again',true);
  END IF;
  INSERT INTO public.child_safety_incidents(reference,source,subject_type,subject_id,media_asset_id,account_id,report_id,markets,danger_now,reported_by_user_at,transaction_at)
    VALUES(p->>'reference',p->>'source',kind,subject,CASE WHEN kind='media_asset' THEN subject END,(p->>'account_id')::uuid,(p->>'report_id')::uuid,coalesce((SELECT array_agg(DISTINCT m) FROM pg_catalog.jsonb_array_elements_text(p->'markets') m),'{}'),coalesce((p->>'danger_now')::boolean,false),CASE WHEN p->>'source'='member_report' THEN pg_catalog.now() END,(p->>'transaction_at')::timestamptz) RETURNING * INTO i;
  -- Every file of it, whichever of the two lists names it.
  FOR asset IN SELECT a.id,a.owner_user_id AS owner,a.storage_bucket AS bucket,ARRAY[a.storage_path,a.thumbnail_path] AS paths,a.created_at FROM public.media_assets a WHERE kind='media_asset' AND a.id=subject
      UNION ALL SELECT NULL,m.user_id,m.storage_bucket,ARRAY[m.storage_path,m.thumbnail_storage_path,m.feed_storage_path],m.created_at FROM public.post_media m WHERE (kind='post' AND m.post_id=subject) OR (kind='media_asset' AND (m.storage_bucket,m.storage_path) IN (SELECT a.storage_bucket,a.storage_path FROM public.media_assets a WHERE a.id=subject)) LOOP
    INSERT INTO public.child_safety_files(incident_id,bucket,path,kind) SELECT i.id,coalesce(asset.bucket,'post-media'),f,'original' FROM unnest(asset.paths) f WHERE f IS NOT NULL ON CONFLICT DO NOTHING; files := files+1;
    UPDATE public.child_safety_incidents SET account_id=coalesce(account_id,asset.owner), transaction_at=least(transaction_at,asset.created_at) WHERE id=i.id;
  END LOOP;
  IF files>0 THEN
    UPDATE public.media_assets a SET moderation_status='rejected', updated_at=pg_catalog.now() FROM public.child_safety_files f WHERE f.incident_id=i.id AND a.storage_bucket=f.bucket AND a.storage_path=f.path AND a.moderation_status NOT IN ('rejected','removed','owner_deleted');
    UPDATE public.post_media m SET moderation_status='rejected' FROM public.child_safety_files f WHERE f.incident_id=i.id AND coalesce(m.storage_bucket,'post-media')=f.bucket AND m.storage_path=f.path AND m.moderation_status IS DISTINCT FROM 'rejected';
    UPDATE public.child_safety_incidents SET blocked_at=pg_catalog.now() WHERE id=i.id;
  END IF;
  INSERT INTO public.child_safety_log(incident_id,who,what) VALUES(i.id,(p->>'by')::uuid,'opened: '||(p->>'source'));
  RETURN pg_catalog.jsonb_build_object('id',i.id,'reference',i.reference,'again',false);
END;$fn$;
-- The list of duties, as the server worked it out from what has happened. What has to be done is never put off, and what may
-- not go is never shortened.
CREATE OR REPLACE FUNCTION public.child_safety_duties_set(p_incident uuid, p_duties jsonb) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  INSERT INTO public.child_safety_duties AS d(incident_id,duty_id,kind,due_at,ours) SELECT p_incident,x->>'id',x->>'kind',(x->>'due')::timestamptz,(x->>'ours')::boolean FROM pg_catalog.jsonb_array_elements(p_duties) x
    ON CONFLICT (incident_id,duty_id) DO UPDATE SET due_at=CASE WHEN d.kind='do' THEN least(d.due_at,excluded.due_at) ELSE greatest(d.due_at,excluded.due_at) END;
$fn$;
CREATE OR REPLACE FUNCTION public.child_safety_step(p_incident uuid, p_by uuid, p jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE i public.child_safety_incidents; step text := p->>'step'; moved jsonb;
BEGIN
  IF public.child_safety_trained(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'child_safety_not_trained'; END IF;
  SELECT * INTO i FROM public.child_safety_incidents WHERE id=p_incident FOR UPDATE; IF NOT FOUND THEN RETURN false; END IF;
  IF i.account_id=p_by THEN RAISE EXCEPTION 'child_safety_not_trained'; END IF;
  IF step='decide' THEN
    IF i.state<>'triage' THEN RETURN false; END IF;
    UPDATE public.child_safety_incidents SET state=CASE WHEN (p->>'known')::boolean THEN 'known' ELSE 'not_confirmed' END, known_at=CASE WHEN (p->>'known')::boolean THEN pg_catalog.now() END, decided_at=pg_catalog.now(), decided_by=p_by, decision_note=p->>'note',
      markets=CASE WHEN p ? 'markets' THEN coalesce((SELECT array_agg(DISTINCT m) FROM pg_catalog.jsonb_array_elements_text(p->'markets') m),'{}') ELSE markets END WHERE id=i.id;
    UPDATE public.child_safety_duties SET done_at=pg_catalog.now(), done_by=p_by WHERE incident_id=i.id AND duty_id='triage' AND done_at IS NULL;
  ELSIF step='blocked' THEN IF i.blocked_at IS NOT NULL THEN RETURN false; END IF; UPDATE public.child_safety_incidents SET blocked_at=pg_catalog.now() WHERE id=i.id;
  ELSIF step='order' THEN UPDATE public.child_safety_incidents SET order_received_at=greatest(order_received_at,pg_catalog.now()) WHERE id=i.id;
  ELSIF step='done' THEN
    -- A report to an authority counts with the number it gave.
    IF p->>'duty' ~ '^(us_report|ph_report|ph_report_early|vn_notify|jp_police|th_report)$' AND length(btrim(coalesce(p->>'reference','')))<3 THEN RAISE EXCEPTION 'child_safety_reference_missing'; END IF;
    UPDATE public.child_safety_duties SET done_at=pg_catalog.now(), done_by=p_by, reference=p->>'reference' WHERE incident_id=i.id AND duty_id=p->>'duty' AND kind='do' AND done_at IS NULL; IF NOT FOUND THEN RETURN false; END IF;
    IF p->>'duty'='us_report' THEN UPDATE public.child_safety_incidents SET submitted_at=pg_catalog.now() WHERE id=i.id; END IF;
  ELSIF step='preserved' THEN
    IF i.state<>'known' OR i.preserved_at IS NOT NULL THEN RETURN false; END IF;
    PERFORM pg_catalog.set_config('portava.child_safety_step','yes',true);
    FOR moved IN SELECT x FROM pg_catalog.jsonb_array_elements(coalesce(p->'moved','[]')) x LOOP
      IF moved->>'toBucket' NOT IN ('post-media','generated-media-private') OR moved->>'to' NOT LIKE '\_retained/child-safety/'||i.id||'/%' OR NOT EXISTS (SELECT 1 FROM public.child_safety_files f WHERE f.incident_id=i.id AND f.bucket=moved->>'bucket' AND f.path=moved->>'from') THEN RAISE EXCEPTION 'child_safety_wrong_place'; END IF;
      INSERT INTO public.child_safety_files(incident_id,bucket,path,kind) VALUES(i.id,moved->>'toBucket',moved->>'to','preserved') ON CONFLICT DO NOTHING;
    END LOOP;
    IF EXISTS (SELECT 1 FROM public.child_safety_files f WHERE f.incident_id=i.id AND f.kind='original' AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(coalesce(p->'moved','[]')) x WHERE x->>'bucket'=f.bucket AND x->>'from'=f.path)) THEN RAISE EXCEPTION 'child_safety_not_all_preserved'; END IF;
    UPDATE public.child_safety_incidents SET preserved_at=pg_catalog.now() WHERE id=i.id;
    DELETE FROM public.child_safety_files WHERE incident_id=i.id AND kind='original'; -- nothing is there any more, so the records of the account can go
    PERFORM pg_catalog.set_config('portava.child_safety_step','',true);
  ELSIF step='close' THEN
    IF i.state<>'known' OR public.child_safety_held(i.id) THEN RAISE EXCEPTION 'child_safety_still_held'; END IF; UPDATE public.child_safety_incidents SET state='closed' WHERE id=i.id;
  ELSE RAISE EXCEPTION 'child_safety_unknown_step'; END IF;
  INSERT INTO public.child_safety_log(incident_id,who,what) VALUES(i.id,p_by,step||coalesce(': '||(p->>'duty'),'')); RETURN true;
END;$fn$;
CREATE OR REPLACE FUNCTION public.child_safety_read(p_by uuid, p_incident uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE found jsonb;
BEGIN
  IF public.child_safety_trained(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'child_safety_not_trained'; END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(i)||pg_catalog.jsonb_build_object('held',public.child_safety_held(i.id),'files',(SELECT count(*) FROM public.child_safety_files f WHERE f.incident_id=i.id),
      'duties',(SELECT coalesce(pg_catalog.jsonb_agg(to_jsonb(d)-'incident_id' ORDER BY d.due_at),'[]') FROM public.child_safety_duties d WHERE d.incident_id=i.id)) ORDER BY i.danger_now DESC,i.opened_at),'[]') INTO found
    FROM (SELECT * FROM public.child_safety_incidents x WHERE x.account_id IS DISTINCT FROM p_by AND CASE WHEN p_incident IS NULL THEN x.state IN ('triage','known') ELSE x.id=p_incident END ORDER BY x.danger_now DESC,x.opened_at LIMIT 200) i;
  IF p_incident IS NOT NULL AND pg_catalog.jsonb_array_length(found)=1 THEN INSERT INTO public.child_safety_log(incident_id,who,what) VALUES(p_incident,p_by,'read'); END IF;
  RETURN found;
END;$fn$;
-- Where the files are, for the one step that moves them.
CREATE OR REPLACE FUNCTION public.child_safety_files_of(p_incident uuid, p_by uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF public.child_safety_trained(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'child_safety_not_trained'; END IF;
  INSERT INTO public.child_safety_log(incident_id,who,what) VALUES(p_incident,p_by,'asked where the files are');
  RETURN (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('bucket',f.bucket,'path',f.path) ORDER BY f.path),'[]') FROM public.child_safety_files f JOIN public.child_safety_incidents i ON i.id=f.incident_id WHERE f.incident_id=p_incident AND f.kind='original' AND i.state='known');
END;$fn$;
CREATE OR REPLACE FUNCTION public.child_safety_overdue() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT count(*)::integer FROM public.child_safety_duties d JOIN public.child_safety_incidents i ON i.id=d.incident_id WHERE d.kind='do' AND d.done_at IS NULL AND d.due_at<=pg_catalog.now() AND i.state IN ('triage','known') AND NOT (d.duty_id='block' AND i.blocked_at IS NOT NULL);
$fn$;

-- A member can say what it is. The server takes the word only while the desk is switched on.
ALTER TABLE public.moderation_reports DROP CONSTRAINT IF EXISTS moderation_reports_category_check;
ALTER TABLE public.moderation_reports ADD CONSTRAINT moderation_reports_category_check CHECK (category IN ('impersonation','harassment','scam_fraud','inappropriate_content','safety_concern','underage','child_safety','spam','other','wrong_place','wrong_photo','duplicate','closed','incorrect_address','incorrect_category','outdated_image'));

DO $rights$
DECLARE t text; f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['child_safety_staff','child_safety_contacts','child_safety_incidents','child_safety_files','child_safety_duties','child_safety_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t); END LOOP;
  GRANT SELECT ON public.child_safety_contacts TO service_role;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'child\_safety\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
    IF f::text ~ '(paths_held|account_free|_open|duties_set|_step|_read|_files_of|_overdue)\(' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f); END IF; END LOOP;
  -- The rule on the storage is asked as the signed-in person. It answers yes or no about one name.
  GRANT EXECUTE ON FUNCTION public.child_safety_paths_held(text,text[]) TO anon, authenticated;
END $rights$;
COMMENT ON TABLE public.child_safety_incidents IS 'What happened when in a child safety incident. Never describes or holds content. Read through child_safety_read(), which logs it.';
COMMIT;
