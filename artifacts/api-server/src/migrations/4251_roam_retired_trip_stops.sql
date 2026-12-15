BEGIN;
-- Keep the native request, delegation lineage and coordinator receipt when Trips deletes a stop.
-- A null live stop cannot authorize a new action, even if Trips later reuses the same UUID.
CREATE TABLE public.roam_retired_trip_stops(
 link uuid PRIMARY KEY REFERENCES public.roam_trip_links ON DELETE CASCADE,
 original_stop uuid NOT NULL,
 retired_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE public.roam_retired_trip_stops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_retired_trip_stops FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.roam_trip_links DROP CONSTRAINT roam_trip_links_stop_id_fkey,
 ALTER COLUMN stop_id DROP NOT NULL,
 ADD CONSTRAINT roam_trip_links_stop_id_fkey FOREIGN KEY(stop_id) REFERENCES public.trip_plan_items(id) ON DELETE SET NULL;
CREATE FUNCTION public.roam_archive_stop_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.stop_id IS NOT NULL AND NEW.stop_id IS NULL THEN
  INSERT INTO public.roam_retired_trip_stops(link,original_stop) VALUES(OLD.id,OLD.stop_id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.roam_archive_stop_identity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_retired_trip_stop AFTER UPDATE OF stop_id ON public.roam_trip_links
 FOR EACH ROW EXECUTE FUNCTION public.roam_archive_stop_identity();
COMMIT;
