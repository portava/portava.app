-- A full tour route is accessible through the Rent-a-Buddy API only.
-- Existing package rows and their separately advertised legacy stops are unchanged.
BEGIN;
CREATE TABLE IF NOT EXISTS public.rent_buddy_package_itineraries (
  package_id uuid PRIMARY KEY REFERENCES public.rent_buddy_packages(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  stops jsonb NOT NULL CHECK (jsonb_typeof(stops) = 'array' AND jsonb_array_length(stops) <= 20)
);
ALTER TABLE public.rent_buddy_package_itineraries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rent_buddy_package_itineraries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rent_buddy_package_itineraries TO service_role;
COMMIT;
