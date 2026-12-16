-- 4067 narrowed tag recipients inside memory_kernel_execute(jsonb) but did not
-- carry 4041's pinned fingerprints forward. memory_item_source_ready() pins the
-- kernel's exact definition and postcard_canonical_lifecycle_ready() pins that
-- probe, so every Memory media command was refused as degraded after 4067.
-- Re-pin only those two fingerprints, as 4042 does after its own rewrite, and
-- only for the kernel 4067 produced. Every other pin stays intact.
BEGIN;
DO $repin$
DECLARE kernel text; probe text; pinned text; old_source text;
BEGIN
  PERFORM set_config('search_path','pg_catalog,pg_temp',true);
  kernel := pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure);
  IF position('v_tag_ids := public.memory_tag_recipients(v_actor, v_tag_ids);' IN kernel)=0
     OR position('MEMORY_TAG_APPROVAL_DISABLED' IN kernel)=0
     OR position('MEMORY_FIELD_CONFLICT' IN kernel)=0 THEN
    RAISE EXCEPTION '4096 requires the 4067 Memory kernel';
  END IF;
  IF NOT public.postcard_canonical_lifecycle_ready() THEN
    RAISE EXCEPTION '4096 requires the intact 4041 retention contract';
  END IF;
  IF NOT public.memory_item_source_ready() THEN
    probe := pg_get_functiondef('public.memory_item_source_ready()'::regprocedure);
    old_source := md5(probe);
    pinned := substring(probe FROM '''public\.memory_kernel_execute\(jsonb\)'',''([0-9a-f]{32})''');
    IF pinned IS NULL OR pinned = md5(kernel) THEN
      RAISE EXCEPTION '4096 kernel fingerprint anchor changed';
    END IF;
    EXECUTE replace(probe, pinned, md5(kernel));
    probe := pg_get_functiondef('public.postcard_canonical_lifecycle_ready()'::regprocedure);
    IF position(old_source IN probe)=0 THEN RAISE EXCEPTION '4096 retention fingerprint anchor changed'; END IF;
    EXECUTE replace(probe, old_source, md5(pg_get_functiondef('public.memory_item_source_ready()'::regprocedure)));
  END IF;
  IF NOT public.memory_item_source_ready() OR NOT public.postcard_canonical_lifecycle_ready()
     OR NOT public.memory_candidate_origin_ready() OR NOT public.memory_field_edits_ready() THEN
    RAISE EXCEPTION '4096 did not restore Memory source/retention readiness';
  END IF;
END;$repin$;
COMMIT;
