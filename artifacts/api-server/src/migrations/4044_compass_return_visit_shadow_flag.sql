-- Default-off capability row for the return-visit observation draft (PR 868).
-- Depends only on public.feature_flags (flag, enabled, description), already
-- created by the canonical chain. No tables, grants or notification writes.
-- This file has not been applied by the author. A new row stays OFF; an existing
-- operator choice is preserved. The environment gate must also be enabled before
-- observations can run, and neither gate changes real notification delivery.

BEGIN;

INSERT INTO public.feature_flags (flag, enabled, description) VALUES (
  'compass_return_visit_shadow_enabled',
  false,
  'Read-only Compass saved-event reminder observations. Default OFF. Also requires RUMAZI_RETURN_VISIT_SHADOW=1. Produces aggregate diagnostics only; never authorizes or sends notifications. Enable only after review of the target environment and consent checks.'
)
ON CONFLICT (flag) DO NOTHING;

COMMIT;
