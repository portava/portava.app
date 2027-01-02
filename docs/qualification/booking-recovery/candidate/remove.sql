DROP TRIGGER trail_require_fresh_pair ON public.trail_mixed_recoveries;
DROP FUNCTION public.trail_require_fresh_pair();
DROP FUNCTION public.trail_close_unused_pair(uuid,uuid,uuid);
DROP TABLE public.trail_closed_pairs;
DROP TRIGGER trail_pair_buddy_effect ON public.rab_owner_operations;
DROP TRIGGER trail_pair_roam_effect ON public.roam_coord_operations;
DROP FUNCTION public.trail_pair_effect_clock();
DROP TRIGGER trail_pair_revoke_buddy ON public.rab_source_contracts;
DROP TRIGGER trail_pair_revoke_roam ON public.roam_trip_coordinators;
DROP FUNCTION public.trail_pair_revoke();
DROP TRIGGER trail_pair_clock ON public.trail_mixed_recoveries;
DROP FUNCTION public.trail_pair_clock();
DROP FUNCTION public.trail_stop_pair(uuid,boolean,boolean);
DROP FUNCTION public.trail_pair_sent(public.trail_mixed_recoveries);
DROP FUNCTION public.trail_pair_deadline(public.trail_mixed_recoveries);
ALTER TABLE public.trail_mixed_recoveries DROP COLUMN stopped_for,
 DROP COLUMN roam_approval_reset,DROP COLUMN enqueued_at;
ALTER TABLE public.rab_owner_operations DROP COLUMN pair_created_at;
