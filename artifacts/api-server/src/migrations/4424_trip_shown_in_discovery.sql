-- A new trip starts with show_in_discovery on. It needs only public.trips with that column (0077). Tested by
-- src/test/db/tripShownInDiscovery.db.test.ts.
--
-- The owner's decision of 2026-12-24: a public trip can be found in Discover and in search until its owner switches that
-- off. 0077 made the setting start off, so a public trip was hidden until somebody found the switch.
--
-- Only the value a new trip starts with changes. It has no effect while a trip is not public: every reader of the setting
-- asks for visibility = 'public' as well. Trips that exist keep theirs: the edit form writes the setting whenever anything
-- else is saved, so a stored false does not tell whether the owner chose it.
-- Rollback: db/rollback/2026-12-26-4424-trip-shown-in-discovery-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.trips ALTER COLUMN show_in_discovery SET DEFAULT true;
COMMIT;
