-- A single opaque value changes only when an existing tag could lose consent.
-- Realtime publishes this row alone. It contains no person, source, or tag data.
BEGIN;
CREATE TABLE IF NOT EXISTS public.tag_display_revision (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
ALTER TABLE public.tag_display_revision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tag_display_revision FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tag_display_revision TO service_role;
INSERT INTO public.tag_display_revision(singleton) VALUES(true) ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.advance_tag_display_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.tag_display_revision SET revision=pg_catalog.gen_random_uuid() WHERE singleton;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.advance_tag_display_revision() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS tag_display_permission_changed ON public.profiles;
CREATE TRIGGER tag_display_permission_changed AFTER UPDATE OF tag_permission ON public.profiles
FOR EACH ROW WHEN ((OLD.tag_permission='nobody') IS DISTINCT FROM (NEW.tag_permission='nobody'))
EXECUTE FUNCTION public.advance_tag_display_revision();
DROP TRIGGER IF EXISTS tag_display_row_changed ON public.tags;
CREATE TRIGGER tag_display_row_changed AFTER UPDATE OF suppressed,status,tagged_user_id,source_id,source_type ON public.tags
FOR EACH ROW WHEN (OLD.status='approved' AND NOT OLD.suppressed AND
  ((OLD.suppressed,OLD.status,OLD.tagged_user_id,OLD.source_id,OLD.source_type) IS DISTINCT FROM
   (NEW.suppressed,NEW.status,NEW.tagged_user_id,NEW.source_id,NEW.source_type)))
EXECUTE FUNCTION public.advance_tag_display_revision();
DROP TRIGGER IF EXISTS tag_display_row_deleted ON public.tags;
CREATE TRIGGER tag_display_row_deleted AFTER DELETE ON public.tags
FOR EACH ROW WHEN (OLD.status='approved' AND NOT OLD.suppressed) EXECUTE FUNCTION public.advance_tag_display_revision();
DROP TRIGGER IF EXISTS tag_display_block_added ON public.blocks;
CREATE TRIGGER tag_display_block_added AFTER INSERT OR UPDATE ON public.blocks
FOR EACH STATEMENT EXECUTE FUNCTION public.advance_tag_display_revision();

DO $publish$
BEGIN
  IF EXISTS (SELECT FROM pg_publication WHERE pubname='supabase_realtime' AND NOT puballtables)
    AND NOT EXISTS (SELECT FROM pg_publication_tables WHERE pubname='supabase_realtime'
      AND schemaname='public' AND tablename='tag_display_revision') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tag_display_revision;
  END IF;
END $publish$;
COMMIT;
