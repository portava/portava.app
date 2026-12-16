-- Authorship is known only for a revision saved by an authenticated host on the new writer.
BEGIN;
ALTER TABLE public.rent_buddy_package_itineraries
  ADD COLUMN author_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN author_revision integer,
  ADD CONSTRAINT tour_author_matches_revision CHECK (
    (author_user_id IS NULL AND author_revision IS NULL) OR
    (author_user_id IS NOT NULL AND author_revision IS NOT NULL AND author_revision = revision)
  );
CREATE INDEX tour_itineraries_by_author ON public.rent_buddy_package_itineraries(author_user_id)
  WHERE author_user_id IS NOT NULL;

CREATE FUNCTION public.verify_tour_revision_author()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $author$
BEGIN
  -- An older writer omits both fields. An UPDATE then carries the previous
  -- fields over, but that previous revision cannot certify the replacement.
  IF NEW.author_user_id IS NULL OR NEW.author_revision IS DISTINCT FROM NEW.revision OR
     (CASE WHEN TG_OP='INSERT' THEN NEW.revision <> 1
           ELSE NEW.package_id IS DISTINCT FROM OLD.package_id OR NEW.revision::bigint <> OLD.revision::bigint + 1 END)
  THEN
    NEW.author_user_id := NULL;
    NEW.author_revision := NULL;
    RETURN NEW;
  END IF;

  -- Hold these rows through commit so a reassignment, deactivation, or
  -- anonymisation cannot invalidate the editor's check before the save.
  PERFORM 1 FROM public.rent_buddy_packages p
    JOIN public.rent_buddy_profiles h ON h.id=p.buddy_id
    JOIN public.profiles a ON a.id=h.user_id
    WHERE p.id=NEW.package_id AND h.user_id=NEW.author_user_id AND h.status='active'
      AND a.account_status IS DISTINCT FROM 'deleted'
    FOR SHARE OF p,h,a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tour author is no longer its host' USING ERRCODE='P0002';
  END IF;
  RETURN NEW;
END
$author$;
REVOKE ALL ON FUNCTION public.verify_tour_revision_author() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER tour_revision_author BEFORE INSERT OR UPDATE OF package_id, revision, stops, author_user_id, author_revision
  ON public.rent_buddy_package_itineraries FOR EACH ROW EXECUTE FUNCTION public.verify_tour_revision_author();

CREATE FUNCTION public.erase_tour_revision_author()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $erase$
BEGIN
  UPDATE public.rent_buddy_package_itineraries SET author_user_id=NULL, author_revision=NULL
    WHERE author_user_id=NEW.id;
  RETURN NEW;
END
$erase$;
REVOKE ALL ON FUNCTION public.erase_tour_revision_author() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER erase_tour_author_on_tombstone AFTER UPDATE OF account_status ON public.profiles
  FOR EACH ROW WHEN (NEW.account_status='deleted' AND OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION public.erase_tour_revision_author();

COMMENT ON COLUMN public.rent_buddy_package_itineraries.author_user_id IS
  'Private account of the signed host who saved this revision. Unknown on legacy writes or after author erasure. Authorship alone records no traveler action.';
COMMIT;
