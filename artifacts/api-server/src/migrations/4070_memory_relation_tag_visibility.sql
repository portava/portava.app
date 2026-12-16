-- The graph mirror stores a PERSON edge for each approved Memory tag.
-- Authenticated owners can read memory_relations directly, so the stored edge
-- must recheck the same current consent as the API graph projection.
BEGIN;
ALTER TABLE public.memory_relations ADD COLUMN IF NOT EXISTS tag_source_approved boolean NOT NULL DEFAULT false;

-- Only server writers can create graph rows. Attest the existence of the
-- original, approved tag at that boundary, before a legacy edge can be served.
CREATE OR REPLACE FUNCTION public.verify_memory_relation_tag() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  NEW.tag_source_approved := false;
  IF NEW.source_mode='LEGACY_IMPORTED' AND NEW.source_type='MEMORY' AND NEW.target_type='PERSON' THEN
    PERFORM 1 FROM public.memory_tags tag WHERE tag.memory_id=NEW.source_id
      AND tag.tagged_user_id::text=NEW.target_id AND tag.status='approved' FOR SHARE;
    NEW.tag_source_approved := FOUND;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.verify_memory_relation_tag() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS verify_memory_relation_tag ON public.memory_relations;
CREATE TRIGGER verify_memory_relation_tag BEFORE INSERT OR UPDATE OF source_id,source_type,target_type,target_id,source_mode,tag_source_approved ON public.memory_relations
FOR EACH ROW EXECUTE FUNCTION public.verify_memory_relation_tag();

-- 3674 removes a person's edges on withdrawal, deletion or reassignment. On
-- approval its mirror may encounter an existing orphan and take ON CONFLICT DO
-- NOTHING. Revalidate precisely that retained edge after the mirror has run.
CREATE OR REPLACE FUNCTION public.repair_approved_memory_tag_relation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  UPDATE public.memory_relations SET tag_source_approved=true
  WHERE source_id=NEW.memory_id AND target_id=NEW.tagged_user_id::text AND NOT tag_source_approved
    AND source_mode='LEGACY_IMPORTED' AND source_type='MEMORY' AND target_type='PERSON';
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.repair_approved_memory_tag_relation() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS repair_approved_memory_tag_relation ON public.memory_tags;
CREATE TRIGGER repair_approved_memory_tag_relation AFTER INSERT OR UPDATE OF status,memory_id,tagged_user_id ON public.memory_tags
FOR EACH ROW WHEN (NEW.status='approved') EXECUTE FUNCTION public.repair_approved_memory_tag_relation();

-- Existing orphan edges and unrelated owner-authored links keep the default.
UPDATE public.memory_relations r SET tag_source_approved=true FROM public.memory_tags t
WHERE r.source_mode='LEGACY_IMPORTED' AND r.source_type='MEMORY' AND r.target_type='PERSON'
  AND NOT r.tag_source_approved AND t.memory_id=r.source_id AND t.tagged_user_id::text=r.target_id AND t.status='approved';

CREATE OR REPLACE FUNCTION public.memory_owner_can_read_tag_relation(p_relation_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (
    SELECT FROM public.memory_relations relation
    JOIN public.profiles recipient ON recipient.id =
      CASE WHEN relation.tag_source_approved THEN relation.target_id::uuid END
    LEFT JOIN public.user_privacy_settings legacy ON legacy.user_id=recipient.id
    LEFT JOIN public.profile_privacy_settings pref ON pref.user_id=recipient.id
    WHERE relation.id=p_relation_id AND relation.owner_id=(SELECT auth.uid()) AND relation.tag_source_approved
      AND relation.source_mode='LEGACY_IMPORTED' AND relation.source_type='MEMORY' AND relation.target_type='PERSON'
      AND recipient.tag_permission IN ('anyone','approval_required','friends_only','interacted')
      AND (legacy.who_can_tag IS NULL OR legacy.who_can_tag IN
        ('anyone','everyone','approval_required','followers','friends','friends_only','interacted'))
      AND pref.allow_tagging IS DISTINCT FROM FALSE
      AND NOT EXISTS (SELECT FROM public.blocks b WHERE
        (b.blocker_id=relation.owner_id AND b.blocked_id=recipient.id) OR (b.blocker_id=recipient.id AND b.blocked_id=relation.owner_id))
  )
$fn$;
-- This reader can only attest an actual mirrored relation belonging to auth.uid().
-- Unknown, withheld, and other people's relation IDs all answer false.
REVOKE ALL ON FUNCTION public.memory_owner_can_read_tag_relation(bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.memory_owner_can_read_tag_relation(bigint) TO authenticated;

DROP POLICY IF EXISTS memory_relation_tag_visibility ON public.memory_relations;
CREATE POLICY memory_relation_tag_visibility ON public.memory_relations AS RESTRICTIVE FOR SELECT TO authenticated
USING (CASE WHEN source_mode='LEGACY_IMPORTED' AND source_type='MEMORY' AND target_type='PERSON'
  THEN public.memory_owner_can_read_tag_relation(id) ELSE true END);
COMMIT;
