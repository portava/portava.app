-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number. Nothing applies this file except
-- tripShownInDiscovery.db.test.ts.
--
-- The owner's decision of 2026-12-24: a public trip can be found in Discover and in search until its owner switches that
-- off. 0077 made the setting start off, so a public trip was hidden until somebody found the switch.
--
-- Only the value a new trip starts with changes. It has no effect while a trip is not public: every reader of the setting
-- asks for visibility = 'public' as well. Trips that exist keep theirs: the edit form writes the setting whenever anything
-- else is saved, so a stored false does not tell whether the owner chose it.
-- Rollback: trip_shown_in_discovery.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.trips ALTER COLUMN show_in_discovery SET DEFAULT true;
COMMIT;
