// A real replay can expose incompatible privileges or payout states. Its own
// ledger, triggers and functions must still agree with the generated verifier.
export function unexpectedStops(report) {
  return report.split('\n').filter(line =>
    /^STOP \| (?:function |trigger |object |receipt (?:drifted|unproven) \||receipt for a file in neither tree \|)/.test(line));
}

/**
 * Owner decision D3 of 2026-12-19: PR 827's trial fee rule stays off. `flag` holds the rows
 * feature_flags has for it, `seeded` says whether 4079, which adds the switch, has run.
 * Returns what is wrong, or null.
 */
export function feeRuleProblem(flag, seeded) {
  if (flag.some((f) => f.enabled !== false)) return 'the trial fee rule (rab_verified_booking_commission) is on. Decision D3 keeps it off';
  if (seeded !== (flag.length === 1)) return `4079 ${seeded ? 'ran' : 'did not run'}, and feature_flags has ${flag.length} rows for rab_verified_booking_commission`;
  return null;
}

const expectedStops = new Map([
  ['a receipt whose checksum differs', 'receipt drifted | 4046_rent_buddy_host_trip_sharing.sql'],
  ['a receipt from an unknown branch', 'receipt for a file in neither tree | 4365_unknown.sql'],
  ['a disabled trigger', 'trigger not enabled | mention_notice_consent on public.notifications'],
  ['a function body changed outside the ledger', 'function body is not the expected one | public.trip_kernel_execute(jsonb)'],
  ['a grant changed outside the ledger', 'service_role SELECT on public.recommendations | granted'],
  ['a PR 827 feature switched on', 'PR 827 feature flag rab_verified_booking_commission | ON'],
  ['a role that can read neither the receipts nor the rows', 'ledger is fully visible to this role'],
  ['a role that reads the receipts but not the rows', 'rows: booked chargebacks; 4344 compares each with its payment and may change that payment\'s state | this role cannot count them'],
]);
// The second role must really see the receipts, or it proves the same thing as the first.
const unwanted = new Map([['a role that reads the receipts but not the rows', 'ledger is fully visible to this role']]);

export function controlProblems(results) {
  const problems = [];
  for (const [name, expected] of expectedStops) {
    if (!results[name]?.noticed?.some(line => line.startsWith('STOP | ' + expected))) {
      problems.push('verifier missed ' + name + (results[name]?.result?.startsWith('error') ? ': ' + results[name].result : ''));
    }
    const other = unwanted.get(name);
    if (other && results[name]?.noticed?.some(line => line.startsWith('STOP | ' + other))) problems.push(`${name}: stopped for the wrong reason, ${other}`);
  }
  const before = results.untouched, after = results['after undoing every change'];
  if (!before || !after || before.result !== after.result ||
      JSON.stringify([...before.stops].sort()) !== JSON.stringify([...after.stops].sort())) {
    problems.push('verifier did not return to its original verdict after the controls');
  }
  return problems;
}

// One object or receipt of each file that follows both histories is taken away and put back. A rename does
// that without losing anything. 4407 removes a function, so its control brings one back.
const bare = (name) => /^[a-z0-9_]+/.exec(name)[0];
const gone = (type, name) => [`ALTER ${type} public.${name} RENAME TO crosswalk_gone`, `ALTER ${type} public.crosswalk_gone${name.slice(bare(name).length)} RENAME TO ${bare(name)}`];
const fnGone = (name) => ['function missing | public.' + name, ...gone('FUNCTION', name)];
const tableGone = (name) => ['object missing | table public.' + name, ...gone('TABLE', name)];
const indexGone = (name) => ['object missing | index public.' + name, ...gone('INDEX', name)];
const triggerGone = (table, name) => [`trigger missing | ${name} on public.${table}`, `ALTER TRIGGER ${name} ON public.${table} RENAME TO crosswalk_gone`, `ALTER TRIGGER crosswalk_gone ON public.${table} RENAME TO ${name}`];
const constraintGone = (table, name) => [`object missing | constraint public.${table}.${name}`, `ALTER TABLE public.${table} RENAME CONSTRAINT ${name} TO crosswalk_gone`, `ALTER TABLE public.${table} RENAME CONSTRAINT crosswalk_gone TO ${name}`];
// 4428 and 4432 change rows only. A later transaction can legitimately change
// those same rows. Check the individual receipt without assuming a current row
// count proves the historical operation. This substitution is its own inverse.
const changedReceipt = (filename) => {
  const change = `UPDATE public.schema_migration_ledger SET checksum = translate(checksum, '0123456789abcdef', 'fedcba9876543210') WHERE filename = '${filename}'`;
  return ['receipt drifted | ' + filename, change, change];
};
export const followupControls = new Map([
  ['4407', ['function present, but the receipts say it should not be | public.record_verified_booking_commission(jsonb)', "CREATE FUNCTION public.record_verified_booking_commission(jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT $1'", 'DROP FUNCTION public.record_verified_booking_commission(jsonb)']],
  ['4408', ['object missing | view public.discovery_qualified_referral_sources', ...gone('VIEW', 'discovery_qualified_referral_sources')]],
  ['4410', tableGone('story_publication_receipts')],
  ['4411', triggerGone('user_deletion_requests', 'refuse_claim_while_operator_needed')],
  ['4412', triggerGone('rent_buddy_booking_payments', 'rab_check_addon_charge')],
  ['4413', tableGone('safe_return_pending_alerts')],
  ['4414', fnGone('auth_sessions_ended(uuid[])')],
  ['4415', constraintGone('intel_historical_patterns', 'intel_historical_patterns_min_contributors')],
  ['4416', fnGone('rab_repair_trip_projection(uuid)')],
  ['4417', fnGone('trip_kernel_execute(jsonb)')],
  ['4418', fnGone('event_guard_manager_decision()')],
  ['4419', triggerGone('rent_buddy_bookings', 'booking_lost_traveler')],
  ['4420', tableGone('account_table_ruling_numbers')],
  ['4421', ['object missing | column public.message_threads.person_left', 'ALTER TABLE public.message_threads RENAME person_left TO crosswalk_gone', 'ALTER TABLE public.message_threads RENAME crosswalk_gone TO person_left']],
  ['4422', indexGone('ban_return_signs_code')],
  ['4423', indexGone('events_not_over_idx')],
  ['4424', ['object is not the expected one | column public.trips.show_in_discovery', 'ALTER TABLE public.trips ALTER show_in_discovery DROP DEFAULT', 'ALTER TABLE public.trips ALTER show_in_discovery SET DEFAULT true']],
  ['4425', fnGone('can_see_postcard(uuid)')],
  ['4426', fnGone('system_promote_admissible_intel_claims(timestamp with time zone)')],
  ['4427', triggerGone('trip_members', 'trip_members_max_members_guard_update')],
  ['4428', changedReceipt('4428_roam_retirement_reconciliation.sql')],
  ['4429', fnGone('trail_mixed_register(uuid, uuid, uuid, jsonb)')],
  ['4430', tableGone('roam_approval_restarts')],
  ['4431', fnGone('trail_dispatch_digest(public.trail_mixed_recoveries, text, jsonb, jsonb)')],
  ['4432', changedReceipt('4432_roam_fresh_handover.sql')],
  ['4433', triggerGone('rab_source_contracts', 'rab_retire_coordinator_holds')],
  ['4434', triggerGone('roam_core_jobs', 'roam_close_expired_review')],
  ['4440', fnGone('trip_apply_departure(uuid, uuid, timestamp with time zone)')],
  ['4441', tableGone('trip_departure_notices')],
  ['4442', triggerGone('feature_flags', 'resume_trip_chats_after_protection')],
  ['4443', triggerGone('trip_members', 'resume_trip_chat_after_removal')],
  ['4450', constraintGone('safe_return_live_shares', 'safe_return_live_shares_active_has_end')],
  ['4451', triggerGone('safe_return_live_shares', 'start_safe_return_share')],
  ['4452', indexGone('sre_live_share_start_request')],
  ['4453', triggerGone('trip_plan_items', 'check_telegraph_plan_suggestion')],
  ['4454', triggerGone('messages', 'check_telegraph_poll_suggestion')],
  ['4455', triggerGone('user_deletion_requests', 'mark_unknown_deletion_counts')],
  ['4460', fnGone('trail_departure_facts(uuid, uuid, uuid, uuid)')],
  ['4461', tableGone('event_menu_community_assignments')],
  ['4462', ['object missing | column public.notification_devices.layover_return_reminders_capable',
    'ALTER TABLE public.notification_devices RENAME layover_return_reminders_capable TO crosswalk_gone',
    'ALTER TABLE public.notification_devices RENAME crosswalk_gone TO layover_return_reminders_capable']],
  ['4463', fnGone('save_passport_stamp_style(uuid, uuid, jsonb, integer)')],
  ['4464', constraintGone('passport_stamp_styles', 'stamp_style_shape')],
  ['4465', ['stamp service permissions differ | public.passport_stamp_styles (4465)',
    'GRANT DELETE ON public.passport_stamp_styles TO service_role',
    'REVOKE DELETE ON public.passport_stamp_styles FROM service_role']],
  ['4466', fnGone('store_discovery_osm_tiles(jsonb)')],
  ['4467', indexGone('buddy_booking_change_requests_one_open')],
  ['4468', constraintGone('rent_buddy_bookings', 'rab_local_booking_no_overlap')],
  ['4469', triggerGone('blocks', 'friend_pair_blocked')],
  ['4470', triggerGone('trip_members', 'trip_members_open_link_guard')],
  ['4471', fnGone('trip_kernel_execute(jsonb)')],
  ['4472', fnGone('rab_set_public_rating(uuid)')],
  ['4473', triggerGone('trip_members', 'trip_members_place_guard')],
  ['4474', fnGone('trip_plan_item_audience_decided(uuid, uuid, uuid[], text)')],
  ['4475', fnGone('memory_kernel_execute(jsonb)')],
  ['4476', fnGone('telegraph_form_group(uuid, uuid, text, uuid[], timestamp with time zone, jsonb)')],
  ['4477', fnGone('layover_session_start(uuid, jsonb, jsonb)')],
  ['4478', fnGone('layover_crew_join(uuid, uuid, uuid, text)')],
  ['4479', indexGone('trust_restrictions_one_active')],
  ['4480', fnGone('meetup_invites_open_meetup()')],
  ['4481', triggerGone('shared_moment_memberships', 'shared_moment_memberships_open_guard')],
  ['4482', constraintGone('rent_buddy_city_restrictions', 'rent_buddy_city_restrictions_key_nnd')],
  ['4483', fnGone('rb_accumulate_booking_tip_once(uuid, uuid, numeric, text, text)')],
  ['4484', fnGone('replace_stamp_showcase(uuid, uuid[], timestamp with time zone, timestamp with time zone)')],
  ['4485', fnGone('rab_decide_application(uuid, jsonb, jsonb)')],
  ['4486', triggerGone('trip_members', 'trip_removal_like_leaving_status')],
  ['4487', fnGone('reconcile_invite_link_slots(integer)')],
  ['4488', fnGone('trip_place_snapshot(uuid, uuid, bigint, uuid[], uuid)')],
  ['4490', fnGone('layover_disruption_move(uuid, uuid, uuid, jsonb, jsonb, jsonb)')],
  ['4491', fnGone('rab_check_coordinated_charge()')],
  ['4492', fnGone('rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb)')],
  ['4493', indexGone('rank_events_behavior_observations_idx')],
  ['4494', fnGone('rebuild_place_momentum_canonical(timestamp with time zone)')],
  ['4495', indexGone('rank_events_discovery_item_served_idx')],
  ['4496', fnGone('discovery_trend_windows_v2_canonical(timestamp with time zone, text)')],
  // These two replace an existing view and defaults. Verify the exact receipts here.
  // The target comparison checks the live definitions separately.
  ['4497', changedReceipt('4497_exclude_graph_ranker_telemetry.sql')],
  ['4498', changedReceipt('4498_localize_momentum_index_writes.sql')],
  ['4499', fnGone('telegraph_keep_group_host(uuid)')],
  ['4500', triggerGone('trip_plan_items', 'trip_plan_items_shared_source_once')],
  ['4501', triggerGone('user_location_state', 'note_location_off')],
  ['4505', fnGone('guard_safe_return_cancellation()')],
]);

/** What the check missed, for the results of the controls above, by the number of the file. */
export const followupProblems = (results) => [...followupControls].filter(([file, [expected]]) => !results[file]?.noticed?.some((line) => line.startsWith('STOP | ' + expected)))
  .map(([file]) => `verifier missed an object of ${file}${results[file]?.result?.startsWith('error') ? ': ' + results[file].result : ''}`);
