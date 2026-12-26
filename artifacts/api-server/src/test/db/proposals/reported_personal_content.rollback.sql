-- PROPOSAL, not a migration. Takes back reported_personal_content.sql.
--
-- First put back a server that does not know the four kinds.
--
-- It refuses while something needs what it takes away: a report of one of the four kinds, an objection about a story or a
-- shared moment, or a shared moment that is taken down. These are cases of people, so decide them first. Everything that a
-- moderator took down has its report, so nothing that is down can be opened by this.
--
-- One kind of report is no reason to refuse: one that was only brought over from highlight_reports and that nobody has
-- touched. It goes, because the original is still there.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $guard$
DECLARE f record; body text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
      ('public.read_reported_content_target(text,uuid,boolean)','4a27d73d857351b98965cac3eb9c8201','00ac36e0a678a028d59eac100d7d51a3'),
      ('public.get_reported_content_removal_context(uuid,text,uuid,uuid)','6049aa67ca8e3e739259b7f6223d9fd0','6cf6eb9655749587efcae008377e9f7d'),
      ('public.remove_reported_content(uuid,text,uuid,uuid,uuid,text,text,text)','10441f83f36586584c709662bf581242','50447e88d246e2eef1df1ed8d7849c0b'),
      ('public.guard_reported_content_client_write()','da95ad186fdd65f4c997e9b7f1d3860b','9c1a5a261ff97f13d4ce3096610d4f9a')) known(name,before,after) LOOP
    SELECT p.prosrc INTO body FROM pg_proc p WHERE p.oid=to_regprocedure(f.name);
    IF body IS NULL OR md5(body) NOT IN (f.before,f.after) THEN
      RAISE EXCEPTION 'ROLLBACK REFUSED (reported_personal_content): % was changed after that file',f.name; END IF;
  END LOOP;
END $guard$;

-- Nobody files or decides one between the question and the answer.
LOCK TABLE public.moderation_reports, public.appeals, public.shared_moments IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM public.moderation_reports m USING public.highlight_reports r
  WHERE m.subject_type='highlight' AND m.subject_id=r.highlight_id::text AND m.created_at=r.created_at AND m.reporter_id IS NOT DISTINCT FROM r.reporter_id
    AND m.status='open' AND m.resolver_id IS NULL AND m.resolver_note IS NULL AND m.thread_id IS NULL AND m.image_url IS NULL
    AND m.details IS NOT DISTINCT FROM CASE WHEN btrim(r.reason,E' \t\n\r') NOT IN ('','inappropriate','spam') THEN left(btrim(r.reason,E' \t\n\r'),500) END
    AND NOT EXISTS(SELECT 1 FROM public.moderation_report_captures c WHERE c.report_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM public.moderation_actions a WHERE a.report_id=m.id);
DO $needed$
BEGIN
  IF EXISTS(SELECT 1 FROM public.moderation_reports WHERE subject_type IN ('story','highlight','memory','shared_moment')) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (reported_personal_content): there are reports of a story, highlight, memory or shared moment'; END IF;
  IF EXISTS(SELECT 1 FROM public.appeals WHERE target_type::text IN ('story','shared_moment')) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (reported_personal_content): somebody objected about a story or a shared moment'; END IF;
  IF EXISTS(SELECT 1 FROM public.shared_moments WHERE status='removed') THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (reported_personal_content): a shared moment is taken down'; END IF;
END $needed$;

DROP TRIGGER IF EXISTS reported_content_client_guard ON public.stories;
DROP TRIGGER IF EXISTS reported_content_client_guard ON public.highlights;
DROP TRIGGER IF EXISTS reported_content_client_guard ON public.memories;

-- The four functions as 4004 wrote them.
CREATE OR REPLACE FUNCTION public.read_reported_content_target(p_type text,p_id uuid,p_lock boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' SET lock_timeout='1000ms'
AS $fn$
DECLARE target_table text; target jsonb;
BEGIN
  IF current_user<>'service_role' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='service_role required'; END IF;
  target_table := CASE p_type WHEN 'post' THEN 'posts' WHEN 'comment' THEN 'posts_comments'
    WHEN 'message' THEN 'messages' WHEN 'buddy_listing' THEN 'rent_buddy_profiles'
    WHEN 'media' THEN 'media_assets' WHEN 'event' THEN 'events' END;
  IF target_table IS NULL OR p_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='unsupported_target'; END IF;
  -- The table is from the fixed allowlist above; never a caller-controlled identifier.
  EXECUTE pg_catalog.format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1%s',target_table,
    CASE WHEN p_lock THEN ' FOR UPDATE' ELSE '' END) INTO target USING p_id;
  IF target IS NULL AND p_type='buddy_listing' THEN
    SELECT pg_catalog.to_jsonb(t) INTO target FROM public.rent_buddy_profiles t WHERE user_id=p_id;
    IF target IS NOT NULL AND p_lock THEN
      SELECT pg_catalog.to_jsonb(t) INTO target FROM public.rent_buddy_profiles t WHERE id=(target->>'id')::uuid FOR UPDATE;
    END IF;
  END IF;
  RETURN target;
END $fn$;

CREATE OR REPLACE FUNCTION public.get_reported_content_removal_context(p_admin_id uuid,p_type text,p_id uuid,p_report_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' SET timezone='UTC' SET lock_timeout='1000ms'
AS $fn$
DECLARE target jsonb; report_row public.moderation_reports%ROWTYPE; owner_id uuid; preview text;
BEGIN
  IF current_user<>'service_role' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='service_role required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_admin_id AND role='admin') THEN
    RAISE EXCEPTION USING ERRCODE='PT403',MESSAGE='admin_role_required'; END IF;
  SELECT * INTO report_row FROM public.moderation_reports WHERE id=p_report_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='report_not_found'; END IF;
  target := public.read_reported_content_target(p_type,p_id);
  IF target IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='content_not_found'; END IF;
  owner_id := (target->>CASE p_type WHEN 'post' THEN 'author_id' WHEN 'message' THEN 'sender_id'
    WHEN 'media' THEN 'owner_user_id' WHEN 'event' THEN 'host_id' ELSE 'user_id' END)::uuid;
  IF owner_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=owner_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='content_owner_not_found'; END IF;
  IF report_row.subject_type IS DISTINCT FROM p_type OR pg_catalog.lower(report_row.subject_id) IS DISTINCT FROM p_id::text
    OR report_row.status IS NULL OR report_row.status NOT IN ('open','reviewing')
    OR (report_row.subject_user_id IS NOT NULL AND report_row.subject_user_id<>owner_id)
    OR (p_type<>'buddy_listing' AND target->>'deleted_at' IS NOT NULL)
    OR (p_type='media' AND (target->>'moderation_status' IS NULL OR target->>'moderation_status' NOT IN ('processing','active','limited','rejected','pending','approved','flagged')))
    OR (p_type='event' AND (target->>'state' IS NULL OR target->>'state' NOT IN ('draft','open','full','waitlist','started','completed','cancelled')))
    OR (p_type='buddy_listing' AND (target->>'status' IS NULL OR target->>'status'='suspended' OR target->>'admin_status'='disabled')) THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='removal_context_changed'; END IF;
  preview := CASE p_type WHEN 'post' THEN target->>'content' WHEN 'event' THEN target->>'title' WHEN 'media' THEN target->>'caption' WHEN 'buddy_listing'
    THEN pg_catalog.concat_ws(' — ',target->>'display_name',target->>'tagline') ELSE target->>'body' END;
  RETURN pg_catalog.jsonb_build_object('contractVersion',1,'subjectType',p_type,'subjectId',p_id,'reportId',p_report_id,
    'eventState',CASE WHEN p_type='event' THEN target->>'state' END,
    'reportStatus',report_row.status,'preview',pg_catalog.left(preview,2000),
    'effect',CASE WHEN p_type='buddy_listing' THEN 'suspend_listing' ELSE 'remove_content' END,
    'contentToken',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(target::text,'UTF8')),'hex'),
    'reportToken',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.to_jsonb(report_row)::text,'UTF8')),'hex'));
END $fn$;

CREATE OR REPLACE FUNCTION public.remove_reported_content(p_admin_id uuid,p_type text,p_id uuid,p_report_id uuid,p_operation_id uuid,
  p_reason text,p_expected_content_token text,p_expected_report_token text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' SET timezone='UTC' SET lock_timeout='1000ms'
AS $fn$
DECLARE target jsonb; target_after jsonb; context jsonb; owner_id uuid; target_id uuid;
  receipt public.moderation_actions%ROWTYPE; report_row public.moderation_reports%ROWTYPE;
  normalized_reason text; committed_at timestamptz; affected bigint; replayed boolean:=false; metadata_value jsonb;
BEGIN
  IF current_user<>'service_role' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='service_role required'; END IF;
  normalized_reason := pg_catalog.btrim(p_reason,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
  IF p_admin_id IS NULL OR p_id IS NULL OR p_report_id IS NULL OR p_operation_id IS NULL
    OR p_type IS NULL OR p_type NOT IN ('post','comment','message','buddy_listing','media','event')
    OR normalized_reason IS NULL OR pg_catalog.char_length(normalized_reason) NOT BETWEEN 1 AND 1000
    OR p_expected_content_token IS NULL OR p_expected_content_token !~ '^[0-9a-f]{64}$'
    OR p_expected_report_token IS NULL OR p_expected_report_token !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='invalid_removal_intent'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('REMOVE_REPORTED_CONTENT_V1:'||p_admin_id::text||':'||p_operation_id::text,0));
  PERFORM 1 FROM public.profiles WHERE id=p_admin_id AND role='admin' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT403',MESSAGE='admin_role_required'; END IF;
  SELECT * INTO receipt FROM public.moderation_actions WHERE performed_by=p_admin_id
    AND metadata->>'command'='REMOVE_REPORTED_CONTENT_V1' AND metadata->>'operation_id'=p_operation_id::text FOR SHARE;
  IF FOUND THEN
    IF receipt.action_type IS DISTINCT FROM (CASE WHEN p_type='event' THEN 'event_remove' ELSE 'content_removed' END) OR receipt.target_user_id IS NULL OR receipt.created_at IS NULL
      OR receipt.metadata->>'target_type' IS DISTINCT FROM p_type OR receipt.metadata->>'target_id' IS DISTINCT FROM p_id::text
      OR receipt.metadata->>'report_id' IS DISTINCT FROM p_report_id::text OR receipt.reason IS DISTINCT FROM normalized_reason
      OR receipt.metadata->>'expected_content_token' IS DISTINCT FROM p_expected_content_token
      OR receipt.metadata->>'expected_report_token' IS DISTINCT FROM p_expected_report_token THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='removal_intent_conflict'; END IF;
    replayed:=true;
  ELSE
    SELECT * INTO report_row FROM public.moderation_reports WHERE id=p_report_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='report_not_found'; END IF;
    target:=public.read_reported_content_target(p_type,p_id,true);
    context:=public.get_reported_content_removal_context(p_admin_id,p_type,p_id,p_report_id);
    IF context->>'contentToken' IS DISTINCT FROM p_expected_content_token OR context->>'reportToken' IS DISTINCT FROM p_expected_report_token THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='removal_context_changed'; END IF;
    target_id:=(target->>'id')::uuid;
    owner_id:=(target->>CASE p_type WHEN 'post' THEN 'author_id' WHEN 'message' THEN 'sender_id' WHEN 'media' THEN 'owner_user_id' WHEN 'event' THEN 'host_id' ELSE 'user_id' END)::uuid;
    PERFORM 1 FROM public.profiles WHERE id=owner_id FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='content_owner_not_found'; END IF;
    committed_at:=pg_catalog.clock_timestamp();
    CASE p_type
      WHEN 'post' THEN UPDATE public.posts SET deleted_at=committed_at,status='deleted',updated_at=committed_at WHERE id=target_id;
      WHEN 'comment' THEN UPDATE public.posts_comments SET deleted_at=committed_at WHERE id=target_id;
      WHEN 'message' THEN UPDATE public.messages SET deleted_at=committed_at WHERE id=target_id;
      WHEN 'buddy_listing' THEN UPDATE public.rent_buddy_profiles SET status='suspended',admin_status='disabled',updated_at=committed_at WHERE id=target_id;
      -- The canonical moderation transition to removed is terminal, except for
      -- later owner deletion. Version advances so an in-flight classifier loses CAS.
      WHEN 'media' THEN UPDATE public.media_assets SET moderation_status='removed',version=version+1,updated_at=committed_at WHERE id=target_id;
      -- Archive is legal from every non-archived event state in the canonical
      -- lifecycle authority. The API checks that authority; this locked command
      -- checks the same finite vocabulary and confirmed version before writing.
      WHEN 'event' THEN UPDATE public.events SET state='archived',visibility='invite_only',updated_at=committed_at WHERE id=target_id;
    END CASE;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>1 THEN RAISE EXCEPTION USING ERRCODE='PT503',MESSAGE='removal_write_incomplete'; END IF;
    target_after:=public.read_reported_content_target(p_type,p_id);
    IF target_after IS NULL OR (p_type NOT IN ('buddy_listing','media','event') AND (target_after->>'deleted_at')::timestamptz IS DISTINCT FROM committed_at)
      OR (p_type='media' AND target_after->>'moderation_status' IS DISTINCT FROM 'removed')
      OR (p_type='event' AND (target_after->>'state' IS DISTINCT FROM 'archived' OR target_after->>'visibility' IS DISTINCT FROM 'invite_only'))
      OR (p_type='buddy_listing' AND (target_after->>'status' IS DISTINCT FROM 'suspended' OR target_after->>'admin_status' IS DISTINCT FROM 'disabled')) THEN
      RAISE EXCEPTION USING ERRCODE='PT503',MESSAGE='removal_write_incomplete'; END IF;
    IF p_type='media' THEN
      -- Legacy readers consult post_media, while canonical/Telegraph readers
      -- consult media_assets. Both stores must stop distributing the same file.
      UPDATE public.post_media SET moderation_status='rejected',updated_at=committed_at
        WHERE storage_bucket=target->>'storage_bucket' AND storage_path=target->>'storage_path';
    END IF;
    metadata_value:=pg_catalog.jsonb_build_object('command','REMOVE_REPORTED_CONTENT_V1','receipt_version',1,'operation_id',p_operation_id,
      'report_table','moderation_reports','report_id',p_report_id,'target_type',p_type,'target_id',p_id,'resolved_target_id',target_id,
      'expected_content_token',p_expected_content_token,'expected_report_token',p_expected_report_token,
      'effect',context->>'effect','previous_status',target->>'status','previous_admin_status',target->>'admin_status',
      'previous_post_status',target->>'post_status');
    IF p_type='event' THEN
      metadata_value:=metadata_value||pg_catalog.jsonb_build_object('event_id',target_id,'from_state',target->>'state','to_state','archived',
        'from_visibility',target->>'visibility','to_visibility','invite_only');
      INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata)
        VALUES(target_id,p_admin_id,'admin_remove',metadata_value||pg_catalog.jsonb_build_object('reason',normalized_reason));
      GET DIAGNOSTICS affected=ROW_COUNT;
      IF affected<>1 THEN RAISE EXCEPTION USING ERRCODE='PT503',MESSAGE='event_activity_incomplete'; END IF;
    END IF;
    INSERT INTO public.moderation_actions(target_user_id,performed_by,report_id,action_type,reason,created_at,metadata)
      VALUES(owner_id,p_admin_id,p_report_id,CASE WHEN p_type='event' THEN 'event_remove' ELSE 'content_removed' END,normalized_reason,committed_at,metadata_value) RETURNING * INTO receipt;
    IF receipt.id IS NULL OR receipt.metadata IS DISTINCT FROM metadata_value OR receipt.reason IS DISTINCT FROM normalized_reason THEN
      RAISE EXCEPTION USING ERRCODE='PT503',MESSAGE='removal_audit_incomplete'; END IF;
    IF p_type='buddy_listing' THEN
      INSERT INTO public.rent_buddy_admin_actions(admin_id,target_type,target_id,action,notes)
        VALUES(p_admin_id,'buddy',target_id,'suspended',normalized_reason);
      GET DIAGNOSTICS affected=ROW_COUNT;
      IF affected<>1 THEN RAISE EXCEPTION USING ERRCODE='PT503',MESSAGE='listing_audit_incomplete'; END IF;
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok',true,'contractVersion',1,'operationId',p_operation_id,'subjectType',p_type,'subjectId',p_id,
    'reportId',p_report_id,'auditId',receipt.id,'committedAt',receipt.created_at,'replayed',replayed,
    'effect',receipt.metadata->>'effect','ownerId',receipt.target_user_id);
END $fn$;

CREATE OR REPLACE FUNCTION public.guard_reported_content_client_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $guard$
BEGIN
  IF current_user NOT IN ('anon','authenticated') THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='events' THEN
    IF OLD.state='archived'
      AND (TG_OP='DELETE' OR NEW.state IS DISTINCT FROM OLD.state OR NEW.visibility IS DISTINCT FROM OLD.visibility) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='event_under_moderation';
    END IF;
  ELSIF TG_TABLE_NAME='media_assets' THEN
    IF TG_OP='DELETE' AND OLD.moderation_status IN ('removed','owner_deleted') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='removed_media_cannot_be_recreated';
    ELSIF TG_OP='UPDATE' AND (NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
      OR (OLD.moderation_status IN ('removed','owner_deleted') AND (NEW.storage_bucket IS DISTINCT FROM OLD.storage_bucket OR NEW.storage_path IS DISTINCT FROM OLD.storage_path))) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='media_moderation_is_server_owned';
    END IF;
  ELSIF TG_TABLE_NAME='rent_buddy_profiles' THEN
    IF TG_OP='DELETE' AND (OLD.admin_status='disabled' OR OLD.status='suspended') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='listing_under_moderation';
    ELSIF TG_OP='UPDATE' AND (NEW.admin_status IS DISTINCT FROM OLD.admin_status
      OR ((OLD.admin_status='disabled' OR OLD.status='suspended') AND NEW.status IS DISTINCT FROM OLD.status)) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='listing_under_moderation';
    END IF;
  ELSIF OLD.deleted_at IS NOT NULL AND (TG_OP='DELETE' OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='removed_content_cannot_be_restored_by_client';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $guard$;

ALTER TABLE public.moderation_reports
  DROP CONSTRAINT IF EXISTS moderation_reports_subject_type_check,
  ADD CONSTRAINT moderation_reports_subject_type_check CHECK (subject_type IN (
    'user','post','comment','message','event','review','buddy_listing','media','place'));
ALTER TABLE public.shared_moments
  DROP CONSTRAINT IF EXISTS shared_moments_status_check,
  ADD CONSTRAINT shared_moments_status_check CHECK (status IN ('active','archived'));

-- PostgreSQL cannot take a value out of a type, so the type is made again without the two, as the rollback of 3933 does.
DO $kinds$
DECLARE kept text;
BEGIN
  SELECT string_agg(quote_literal(e.enumlabel),',' ORDER BY e.enumsortorder) INTO kept FROM pg_enum e
    WHERE e.enumtypid='public.appeal_target_type'::regtype AND e.enumlabel NOT IN ('story','shared_moment');
  ALTER TYPE public.appeal_target_type RENAME TO appeal_target_type_before;
  EXECUTE format('CREATE TYPE public.appeal_target_type AS ENUM (%s)',kept);
  ALTER TABLE public.appeals ALTER COLUMN target_type TYPE public.appeal_target_type USING target_type::text::public.appeal_target_type;
  DROP TYPE public.appeal_target_type_before;
END $kinds$;

NOTIFY pgrst, 'reload schema';
COMMIT;
