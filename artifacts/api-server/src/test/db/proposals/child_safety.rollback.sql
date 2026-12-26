-- Takes child_safety.sql out again. It refuses as long as one incident was ever recorded: with it the proof of what was
-- reported and preserved would go, and the barrier in front of the files. Counsel decides about that and not a rollback.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.feature_flags WHERE enabled AND flag='child_safety_desk_enabled') THEN RAISE EXCEPTION 'child_safety: turn the switch off first'; END IF;
  IF EXISTS (SELECT 1 FROM public.child_safety_incidents) THEN RAISE EXCEPTION 'child_safety: there are incidents. They stay'; END IF;
  IF EXISTS (SELECT 1 FROM public.moderation_reports WHERE category='child_safety') THEN RAISE EXCEPTION 'child_safety: reports use the category'; END IF;
END $guard$;
DROP TRIGGER IF EXISTS child_safety_deletion_guard ON public.user_deletion_requests;
DROP TRIGGER IF EXISTS child_safety_other_rejection ON public.media_assets; DROP TRIGGER IF EXISTS child_safety_other_rejection ON public.post_media;
DROP TRIGGER IF EXISTS aa_child_safety_media_guard ON public.media_assets;
DROP TRIGGER IF EXISTS aa_child_safety_media_guard ON public.post_media;
DROP POLICY IF EXISTS stored_files_open ON storage.objects; DROP POLICY IF EXISTS stored_files_new ON storage.objects; DROP POLICY IF EXISTS stored_files_change ON storage.objects; DROP POLICY IF EXISTS stored_files_go ON storage.objects;
DROP TABLE IF EXISTS public.child_safety_log, public.child_safety_duties, public.child_safety_blocked, public.child_safety_files, public.child_safety_incidents, public.child_safety_contacts, public.child_safety_staff;
DROP FUNCTION IF EXISTS authz.stored_file_opens(text,text), authz.stored_file_changes(text,text), public.child_safety_add_file(uuid,text,text), public.child_safety_other_rejection(), public.child_safety_block(uuid), public.child_safety_unblock(uuid), public.child_safety_closed_files(), public.child_safety_overdue(), public.child_safety_files_of(uuid,uuid), public.child_safety_read(uuid,uuid), public.child_safety_step(uuid,uuid,jsonb), public.child_safety_duties_set(uuid,jsonb), public.child_safety_open(jsonb), public.child_safety_deletion_guard(), public.child_safety_media_guard(), public.child_safety_account_free(uuid),
  public.child_safety_paths_held(text,text[]), public.child_safety_held(uuid), public.child_safety_trained(uuid), public.child_safety_only_grows();
ALTER TABLE public.moderation_reports DROP CONSTRAINT IF EXISTS moderation_reports_category_check;
ALTER TABLE public.moderation_reports ADD CONSTRAINT moderation_reports_category_check CHECK (category IN ('impersonation','harassment','scam_fraud','inappropriate_content','safety_concern','underage','spam','other','wrong_place','wrong_photo','duplicate','closed','incorrect_address','incorrect_category','outdated_image'));
COMMIT;
