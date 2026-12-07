BEGIN;

-- The snapshot imports bucket rows before running this chain. A missing bucket
-- is created through Storage on the first host upload. Lock down imported rows
-- now and require the same settings for every later create or update.
UPDATE storage.buckets SET public = false, file_size_limit = 262144, allowed_mime_types = ARRAY['image/jpeg']
  WHERE id = 'rent-buddy-landmarks';
ALTER TABLE storage.buckets ADD CONSTRAINT rent_buddy_landmark_bucket_private
  CHECK (id <> 'rent-buddy-landmarks' OR (public IS FALSE AND file_size_limit IS NOT DISTINCT FROM 262144
    AND allowed_mime_types IS NOT DISTINCT FROM ARRAY['image/jpeg']::text[]));

-- Even an unrelated permissive Storage policy must never publish these images.
CREATE POLICY rent_buddy_landmark_photos_private ON storage.objects
  AS RESTRICTIVE FOR ALL TO authenticated, anon
  USING (bucket_id <> 'rent-buddy-landmarks')
  WITH CHECK (bucket_id <> 'rent-buddy-landmarks');

-- Receipts survive a package deletion until the worker removes the Storage bytes.
CREATE TABLE public.rent_buddy_landmark_photos (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  package_id uuid NOT NULL,
  ready boolean NOT NULL DEFAULT false,
  removing boolean NOT NULL DEFAULT false,
  expires_at timestamptz DEFAULT (now() + interval '1 day')
);
CREATE INDEX rent_buddy_landmark_photos_expiry ON public.rent_buddy_landmark_photos(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX rent_buddy_landmark_photos_package ON public.rent_buddy_landmark_photos(package_id);
ALTER TABLE public.rent_buddy_landmark_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rent_buddy_landmark_photos FROM PUBLIC, authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rent_buddy_landmark_photos TO service_role;

-- Bind attachments to the current host and package in the itinerary write transaction.
-- Cleanup and attachment both lock the receipt. A claimed object cannot be reattached.
CREATE FUNCTION public.sync_rent_buddy_landmark_photos()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  wanted uuid[];
  owner uuid;
  matched integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.rent_buddy_landmark_photos SET expires_at = now() WHERE package_id = OLD.package_id AND expires_at IS NULL;
    RETURN OLD;
  END IF;
  SELECT ARRAY(SELECT DISTINCT (s->>'photoId')::uuid FROM jsonb_array_elements(NEW.stops) AS s WHERE s ? 'photoId') INTO wanted;
  IF cardinality(wanted) > 0 THEN
    SELECT h.user_id INTO owner FROM public.rent_buddy_packages p JOIN public.rent_buddy_profiles h ON p.buddy_id = h.id WHERE p.id = NEW.package_id;
    UPDATE public.rent_buddy_landmark_photos SET expires_at = NULL
      WHERE id = ANY(wanted) AND package_id = NEW.package_id AND owner_id = owner AND ready AND NOT removing
        AND (expires_at IS NULL OR expires_at > now());
    GET DIAGNOSTICS matched = ROW_COUNT;
    IF matched <> cardinality(wanted) THEN
      RAISE EXCEPTION 'Invalid itinerary photo' USING ERRCODE = '23514';
    END IF;
  END IF;
  UPDATE public.rent_buddy_landmark_photos SET expires_at = now() + interval '1 day'
    WHERE package_id = NEW.package_id AND expires_at IS NULL AND NOT (id = ANY(wanted));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_rent_buddy_landmark_photos() FROM PUBLIC, authenticated, anon;
CREATE TRIGGER rent_buddy_sync_landmark_photos AFTER INSERT OR UPDATE OF stops OR DELETE ON public.rent_buddy_package_itineraries
  FOR EACH ROW EXECUTE FUNCTION public.sync_rent_buddy_landmark_photos();
COMMIT;
