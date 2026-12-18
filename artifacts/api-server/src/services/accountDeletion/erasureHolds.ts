/** Records the database refuses to lose, read before anything is erased.
 *
 * The last step of a deletion removes the Auth identity, and the database
 * cascades from it. Some rows refuse that cascade: 3510 refuses every ledger
 * delete until the owner answers C-11, and the foreign keys below neither
 * cascade nor let go. The refusal rolls the identity deletion back after the
 * content is gone and the one dispatch is recorded, so the request can be
 * neither retried nor finished. Reading the same rows first leaves the account
 * whole and recoverable.
 *
 * This decides nothing about those records. It reports the refusal the schema
 * already makes, before the first irreversible step instead of after the last.
 * Whoever decides what happens to one of them wires that into the service and
 * removes its entry. The list is checked against the live catalog by
 * test/db/accountDeletionInterruption.db.test.ts, so a new refusing key fails. */
export const ERASURE_HELD = 'erasure_held';
export const ERASURE_HOLD_UNREADABLE = 'erasure_hold_unreadable';
export type ErasureHold = 'ledger_records' | 'rent_a_buddy_records' | 'report_evidence' | 'moment_recap' | 'trust_restriction';

const OWN_LEDGERS = ['creator_attributions', 'creator_earning_entries', 'rent_buddy_earnings_entries'] as const;

/** Rows that go with the account, and the references to them that do not.
 * rab_unsubmitted_releases refuses too, but is private and always sits beside a
 * rab_payer_reservations row for the same booking. rab_rescue_responses (4306) is
 * private with nothing readable beside it, so where it exists a Buddy's holds
 * cannot be read and their deletion stops. `GRANT SELECT (buddy)` would fix that. */
export const REFUSING_REFERENCES: ReadonlyArray<{ hold: ErasureHold; owned: string; by: string; references: ReadonlyArray<readonly [table: string, column: string]> }> = [
  { hold: 'report_evidence', owned: 'reports', by: 'reporter_id', references: [['report_evidence', 'report_id']] },
  { hold: 'moment_recap', owned: 'shared_moments', by: 'owner_id', references: [['live_place_recaps', 'moment_id']] },
  { hold: 'trust_restriction', owned: 'trust_events', by: 'user_id', references: [['trust_restrictions', 'source_event_id']] },
  { hold: 'rent_a_buddy_records', owned: 'rent_buddy_profiles', by: 'user_id', references: [
    ['rent_buddy_bookings', 'buddy_id'], ['rab_accepted_segment_terms', 'buddy_id'], ['rab_experience_editions', 'buddy_id'],
    ['rab_introductions', 'recipient'], ['rab_proposal_effort', 'buddy_id'], ['rab_provider_evidence', 'buddy_id'],
    ['rab_radar_deliveries', 'buddy_id'], ['rab_radar_preferences', 'buddy_id'], ['rab_rescue_responses', 'buddy']] },
  { hold: 'ledger_records', owned: 'rent_buddy_bookings', by: 'traveler_id', references: [['rent_buddy_earnings_entries', 'booking_id']] },
  { hold: 'rent_a_buddy_records', owned: 'rent_buddy_bookings', by: 'traveler_id', references: [
    ['rent_buddy_booking_payments', 'booking_id'], ['rent_buddy_policy_flags', 'booking_id'], ['rent_buddy_safety_events', 'booking_id'],
    ['rent_buddy_support_reports', 'booking_id'], ['rab_accepted_segment_terms', 'booking_id'], ['rab_appointment_notices', 'offer_id'],
    ['rab_approach_grants', 'booking_id'], ['rab_cash_reports', 'booking_id'], ['rab_gap_feedback', 'booking_id'],
    ['rab_gap_recovery_consents', 'booking_id'], ['rab_intro_trials', 'booking_id'], ['rab_introductions', 'booking_id'],
    ['rab_late_rescues', 'offer_id'], ['rab_late_rescues', 'successor'], ['rab_meetup_devices', 'booking_id'],
    ['rab_owner_absences', 'booking_id'], ['rab_owner_operations', 'booking_id'], ['rab_payer_reservations', 'booking_id'],
    ['rab_pilot_delays', 'booking_id'], ['rab_plan_positions', 'origin'], ['rab_referral_requests', 'booking_id'],
    ['rab_rescue_meetups', 'offer_id'], ['rab_rescue_routes', 'booking_id'], ['rab_served_segments', 'booking_id'],
    ['rab_service_members', 'booking_id'], ['rab_service_plans', 'anchor'], ['rab_trip_projections', 'offer_id'],
    ['rab_trip_projections', 'request_id']] },
  { hold: 'rent_a_buddy_records', owned: 'rent_buddy_requests', by: 'traveler_id', references: [
    ['rab_gap_briefs', 'request_id'], ['rab_pilot_enrollments', 'request_id'], ['rab_radar_deliveries', 'request_id']] },
  ...(['reviewer_id', 'reviewee_id'] as const).map(by => ({ hold: 'rent_a_buddy_records' as const, owned: 'rent_buddy_reviews', by,
    references: [['rab_review_appeals', 'review_id'], ['rab_review_effects', 'review_id']] as const })),
];

const PAGE = 200, MAX_PAGES = 50;
/** A database from before a feature existed holds nothing for it. */
const absent = (error: any) => ['42P01', 'PGRST205'].includes(error?.code);

async function anyRow(query: PromiseLike<{ data: unknown[] | null; error: any }>): Promise<boolean> {
  const { data, error } = await query;
  if (error) { if (absent(error)) return false; throw new Error('hold unreadable'); }
  if (!Array.isArray(data)) throw new Error('hold unreadable');
  return data.length > 0;
}

/** Ids of the rows the cascade will remove, a page at a time. */
async function* ownedIds(sc: any, table: string, by: string, userId: string): AsyncGenerator<string[]> {
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    let query = sc.from(table).select('id').eq(by, userId).order('id', { ascending: true }).limit(PAGE);
    if (after) query = query.gt('id', after);
    const { data, error } = await query;
    if (error) { if (absent(error)) return; throw new Error('hold unreadable'); }
    if (!Array.isArray(data)) throw new Error('hold unreadable');
    if (data.length > 0) yield data.map(({ id }: { id: string }) => id);
    if (data.length < PAGE) return;
    after = data.at(-1).id;
  }
  throw new Error('hold unreadable');
}

async function isHeld(sc: any, userId: string, { owned, by, references }: typeof REFUSING_REFERENCES[number]): Promise<boolean> {
  for await (const ids of ownedIds(sc, owned, by, userId)) {
    for (const [table, column] of references) {
      let query = sc.from(table).select(column).in(column, ids);
      // A booking with oneself goes with the account; only another person's stays.
      if (owned === 'rent_buddy_profiles' && table === 'rent_buddy_bookings') query = query.neq('traveler_id', userId);
      if (await anyRow(query.limit(1))) return true;
    }
  }
  return false;
}

/** Every hold on this account. Throws when any of them cannot be read. */
export async function readErasureHolds(sc: any, userId: string): Promise<ErasureHold[]> {
  const holds = new Set<ErasureHold>();
  for (const table of OWN_LEDGERS) {
    if (await anyRow(sc.from(table).select('id').eq('beneficiary_user_id', userId).limit(1))) { holds.add('ledger_records'); break; }
  }
  for (const entry of REFUSING_REFERENCES) {
    if (!holds.has(entry.hold) && await isHeld(sc, userId, entry)) holds.add(entry.hold);
  }
  return [...holds].sort();
}

/** A reason to stop, or null. A hold that cannot be read is a reason to stop. */
export async function accountErasureHold(sc: any, userId: string): Promise<string | null> {
  try {
    const holds = await readErasureHolds(sc, userId);
    return holds.length > 0 ? `${ERASURE_HELD}:${holds.join(',')}` : null;
  } catch { return ERASURE_HOLD_UNREADABLE; }
}

/** The words for an operator when nothing was erased because of a hold. */
export function erasureHoldRefusal(outcome: { ok: boolean; deletionRequestId?: string; steps: ReadonlyArray<{ error?: string }> }): string | null {
  const error = outcome.steps[0]?.error ?? '';
  if (outcome.ok || outcome.deletionRequestId) return null;
  if (error === ERASURE_HOLD_UNREADABLE) return 'Records that could block this deletion could not be read. Nothing was erased.';
  return error.startsWith(`${ERASURE_HELD}:`)
    ? `Nothing was erased. These records cannot be deleted until the owner decides what happens to them: ${error.slice(ERASURE_HELD.length + 1).replaceAll('_', ' ').replaceAll(',', ', ')}.` : null;
}
