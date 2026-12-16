-- Reconcile an OSM place's unique traveler saves with its authoritative wishlists.
BEGIN;
CREATE FUNCTION public.sync_discovery_osm_bookmark(p_user_id uuid, p_osm_id text, p_details jsonb, p_source_id uuid)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $sync$
DECLARE
  place_key uuid;
  total integer;
  in_wishlist boolean;
BEGIN
  IF p_user_id IS NULL OR p_osm_id IS NULL OR p_osm_id !~ '^(node|way|relation)/[0-9]+$' THEN
    RAISE EXCEPTION 'Invalid Discovery bookmark' USING ERRCODE='22023';
  END IF;

  -- 0086 enforces uniqueness only for non-null OSM identifiers. A seed is
  -- supplied only after a successful save and never overwrites an existing place.
  IF p_details IS NOT NULL AND EXISTS (
    SELECT FROM public.wishlist_places WHERE user_id=p_user_id
      AND place_id IN (p_osm_id, 'osm/' || p_osm_id) AND list_id <> '__portava_collection_place_ref_v1__'
  ) THEN
    INSERT INTO public.discovery_places(osm_id,name,city,place_type,category,source,source_id,status,saved_count,lat,lng)
    VALUES (p_osm_id,coalesce(p_details->>'name',p_osm_id),'',coalesce(p_details->>'type','place'),
      coalesce(p_details->>'category','places'),'osm',p_source_id,'active',0,
      CASE WHEN jsonb_typeof(p_details->'lat')='number' THEN (p_details->>'lat')::double precision END,
      CASE WHEN jsonb_typeof(p_details->'lng')='number' THEN (p_details->>'lng')::double precision END)
    ON CONFLICT (osm_id) WHERE osm_id IS NOT NULL DO NOTHING;
  END IF;

  SELECT id,saved_count INTO place_key,total FROM public.discovery_places WHERE osm_id=p_osm_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT EXISTS (SELECT FROM public.wishlist_places WHERE user_id=p_user_id
    AND place_id IN (p_osm_id,'osm/' || p_osm_id) AND list_id <> '__portava_collection_place_ref_v1__') INTO in_wishlist;

  IF in_wishlist AND p_details IS NOT NULL THEN
    INSERT INTO public.discovery_place_saves(user_id,place_id) VALUES(p_user_id,place_key)
      ON CONFLICT (user_id,place_id) DO NOTHING;
    IF FOUND THEN
      UPDATE public.discovery_places SET saved_count=saved_count+1 WHERE id=place_key RETURNING saved_count INTO total;
    END IF;
  ELSIF NOT in_wishlist THEN
    DELETE FROM public.discovery_place_saves WHERE user_id=p_user_id AND place_id=place_key;
    IF FOUND THEN
      UPDATE public.discovery_places SET saved_count=greatest(0,saved_count-1) WHERE id=place_key RETURNING saved_count INTO total;
    END IF;
  END IF;
  RETURN total;
END
$sync$;
REVOKE ALL ON FUNCTION public.sync_discovery_osm_bookmark(uuid,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sync_discovery_osm_bookmark(uuid,text,jsonb,uuid) TO service_role;

-- A clear-all, account cleanup or direct deletion may remove many wishlist
-- rows in one statement. Process each affected owner/place pair once in order.
CREATE FUNCTION public.remove_deleted_discovery_osm_bookmarks()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $removed$
DECLARE bookmark record;
BEGIN
  FOR bookmark IN
    SELECT DISTINCT user_id, regexp_replace(place_id,'^osm/','') AS osm_id FROM removed_wishlist
      WHERE place_id ~ '^(osm/)?(node|way|relation)/[0-9]+$' AND list_id <> '__portava_collection_place_ref_v1__'
      ORDER BY osm_id,user_id
  LOOP
    PERFORM public.sync_discovery_osm_bookmark(bookmark.user_id,bookmark.osm_id,NULL,NULL);
  END LOOP;
  RETURN NULL;
END
$removed$;
REVOKE ALL ON FUNCTION public.remove_deleted_discovery_osm_bookmarks() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER remove_deleted_discovery_osm_bookmarks AFTER DELETE ON public.wishlist_places
  REFERENCING OLD TABLE AS removed_wishlist FOR EACH STATEMENT EXECUTE FUNCTION public.remove_deleted_discovery_osm_bookmarks();
COMMIT;
