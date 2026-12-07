-- Owner decisions 10–11 set one consent policy for every viewer.
-- The approved relationship rules, and hiding existing tags under Nobody,
-- apply independently of this former rollout switch.
DELETE FROM public.feature_flags WHERE flag = 'tag_permission_consent_copy_enabled';
