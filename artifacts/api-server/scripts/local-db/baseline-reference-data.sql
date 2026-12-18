-- The August 19 dump contains structure only. Restore the flags whose
-- continued presence 2080, 2086 and 2087 check, using their original defaults
-- from 0090, 0117 and 2064. The 2084 and 2085 files seed their own defaults.
INSERT INTO public.feature_flags (flag, enabled, description) VALUES
  ('push_notifications_enabled', true, 'Enable notification delivery'),
  ('disable_signups', false, 'Stop signups'),
  ('disable_posting', false, 'Stop posting'),
  ('disable_messaging', false, 'Stop messaging'),
  ('disable_rent_buddy_booking', false, 'Stop new bookings'),
  ('invite_only_beta', false, 'Require an invitation'),
  ('RENT_BUDDY_PACKAGES_ENABLED', false, 'Enable booking packages'),
  ('shared_moments_chat_enabled', false, 'Enable shared moment chat')
ON CONFLICT (flag) DO NOTHING;
\ir ../../src/migrations/2084_codify_live_read_flags.sql
\ir ../../src/migrations/2085_converge_absent_seeded_flags.sql
