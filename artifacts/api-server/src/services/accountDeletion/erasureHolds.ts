/** Records the database refuses to lose, read before anything is erased.
 *
 * The last step of a deletion removes the Auth identity, and the database
 * cascades from it. Some rows refuse that cascade: 3510 refuses every ledger
 * delete until the owner answers C-11, some foreign keys below neither cascade
 * nor let go, and some let go of a column that a rule on the same row requires.
 * The refusal rolls the identity deletion back after the content is gone and the
 * one dispatch is recorded, so the request can be neither retried nor finished.
 * Reading the same rows first leaves the account whole and recoverable.
 *
 * This decides nothing about those records. It reports the refusal the schema
 * already makes, before the first irreversible step instead of after the last.
 * Whoever decides what happens to one of them wires that into the service and
 * removes its entry.
 *
 * Two holds are not refusals. An unresolved Rent-a-Buddy dispute goes with the
 * traveller's booking without a word. Nobody has ruled on that, and it cannot be
 * undone. A booking under way would go the same way, and the owner ruled it must not.
 *
 * Three are about files. A media record goes only after every object the database
 * lists for it (4041), and the removal refuses the whole list over one entry that
 * is not known to be theirs. Asking for the same list here, by the same rule, stops
 * such a deletion while the account can still be recovered.
 *
 * test/db/accountDeletionInterruption.db.test.ts compares this list with the live
 * catalog: foreign keys that refuse, columns set to null under a check, a unique
 * key that treats nulls as equal, and delete triggers that can raise. A new one of
 * those fails the test. A refusal from an update trigger is not covered. */
import { logger } from '../../lib/logger.js'; import { heldAfterApproval } from './approvedHolds.js';
import { MORE_MEDIA_RECORDS, removalAccepts } from './accountMediaDeletion.js'; import { ACCEPTED_STATUSES } from '../../lib/rentBuddyBookingStatus.js';
import { UNRESOLVED_REPORT_STATUSES } from '../../lib/moderationCounts.js';
import { goesWithAsset, LASTING_REMOVALS, namesOwnFiles, unwrittenFiles } from './accountFiles.js'; import { otherNamesOf } from '../../lib/media/purgePaths.js'; import { ownFoldersRefusal } from './ownFolders.js';
import { IDENTITY_COPY_UNSETTLED } from './identityRedactionJournal.js';
import { isServiceReference, LEDGER_READS, OWNED_READS, PRESENCE_READS, readReference, SERVICE_READS, type OwnedTable, type Reference } from './erasureHoldReads.js';

export const ERASURE_HELD = 'erasure_held';
/** A read failed. It may work later. */
export const ERASURE_HOLD_UNREADABLE = 'erasure_hold_unreadable';
/** Not a hold: the stamp an earlier attempt left could not be read after the claim. */
export const EARLIER_EVIDENCE_UNREADABLE = 'earlier_evidence_unreadable';
/** The service role has no right to read it. Asking again changes nothing. */
export const ERASURE_HOLD_FORBIDDEN = 'erasure_hold_not_permitted';
/** Not a hold: a removal failed, and the identity would go without those rows. */
export const LASTING_RECORDS = 'lasting_records_remain', /** The same, for a draft that an AI provider makes and that came too late for its step. */ GENERATED_DRAFT_MADE = 'generated_draft_made';
/** Not a hold: a file may be left that nobody could name once the rows are gone. */
export const FILE_NAMES_UNREAD = 'file_names_unread';
/** Not holds: the person asked less than a minute ago, and the account could not be closed. */
export const ASKED_JUST_NOW = 'asked_just_now', ACCOUNT_NOT_CLOSED = 'account_not_closed';
/** Not a hold either: the claim was made, its reply was lost, and it was given back. */
export const UNSTARTED_CLAIM_RELEASED = 'Deletion authorization reply was lost before any removal; the request is ready for another reviewed attempt';
/** Not a hold either: the database lacks what this worker needs, or did not say. */
import { ACCOUNT_DELETION_SETTING, DELETION_SWITCHED_OFF } from './deletionSwitch.js';
export const PERMANENT_DELETION_PAUSED = DELETION_SWITCHED_OFF;
export const RULES_UNAVAILABLE = 'Permanent deletion reconciliation schema is unavailable'; export const MARKETS_UNCONFIRMED = 'Permanent deletion is not confirmed for all five countries'; export const CHILD_SAFETY_FIRST = 'A safety check about this account has to be finished first';
export type ErasureHold = 'ledger_records' | 'rent_a_buddy_records' | 'report_evidence' | 'moment_recap' | 'trust_restriction'
  | 'circle_chat' | 'trip_subgroup_plan' | 'moment_contributions' | 'open_dispute' | 'buddy_booking' | 'trail_payment' | 'trail_payment_operator' | 'buddy_payment' | MediaHold;
/** The record names a file that is not known to be theirs. A post names the same file
 * and disagrees about whose it is. Nothing says where a copy of the file is. */
export type MediaHold = 'foreign_media_file' | 'media_post_conflict' | 'unlocated_media_copy';

/** Rows that go with the account, and the references to them that do not.
 * rab_unsubmitted_releases refuses too, but is private and always sits beside a
 * rab_payer_reservations row for the same booking. rab_rescue_responses (4306) is
 * private with nothing readable beside it. 4397 opens the one column this reads;
 * without it a Buddy's holds cannot be read, and their deletion stops. */
export const REFUSING_REFERENCES: ReadonlyArray<{ hold: ErasureHold; owned: OwnedTable; by: string; references: ReadonlyArray<Reference> }> = [
  // A circle thread must name its circle's owner (3660), and a subgroup-only plan
  // must name its subgroup (2780). Both columns are set to null instead.
  { hold: 'circle_chat', owned: 'profiles', by: 'id', references: [['message_threads', 'circle_owner_id']] },
  { hold: 'trip_subgroup_plan', owned: 'trip_subgroups', by: 'created_by', references: [['trip_plan_items', 'subgroup_id']] },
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
    ['rab_gap_recovery_consents', 'booking_id'], ['rab_internal_holds', 'booking_id'], ['rab_intro_trials', 'booking_id'], ['rab_introductions', 'booking_id'],
    ['rab_late_rescues', 'offer_id'], ['rab_late_rescues', 'successor'], ['rab_meetup_devices', 'booking_id'],
    ['rab_owner_absences', 'booking_id'], ['rab_owner_operations', 'booking_id'], ['rab_payer_reservations', 'booking_id'],
    ['rab_pilot_delays', 'booking_id'], ['rab_plan_positions', 'origin'], ['rab_referral_requests', 'booking_id'],
    ['rab_rescue_meetups', 'offer_id'], ['rab_rescue_routes', 'booking_id'], ['rab_served_segments', 'booking_id'],
    ['rab_service_members', 'booking_id'], ['rab_service_plans', 'anchor'], ['rab_trip_projections', 'offer_id'],
    ['rab_trip_projections', 'request_id']] },
  { hold: 'rent_a_buddy_records', owned: 'rent_buddy_requests', by: 'traveler_id', references: [
    ['rab_gap_briefs', 'request_id'], ['rab_pilot_enrollments', 'request_id'], ['rab_radar_deliveries', 'request_id']] },
  ...(['reviewer_id', 'reviewee_id'] as const).map(by => ({ hold: 'rent_a_buddy_records' as const, owned: 'rent_buddy_reviews' as const, by,
    references: [['rab_review_appeals', 'review_id'], ['rab_review_effects', 'review_id']] as const })),
];

/** Commitments the service role cannot read, so neither a hold nor the report can
 * speak for them. They go with the account, or stay behind naming nobody. Whoever
 * grants a read adds the check and removes the entry. */
export const UNCHECKED_RECORDS = { trail_trip_funding: 'trail_party_funding', roam_outings: 'roam_occurrences',
  roam_parties: 'roam_parties', roam_trip_links: 'roam_trip_links', trip_reservation_links: 'trip_reservation_links' } as const satisfies Record<string, keyof typeof PRESENCE_READS>;
export type UncheckedRecord = keyof typeof UNCHECKED_RECORDS;

const PAGE = 200;
/** A database from before a feature existed holds nothing for it. */
export const isAbsentTable = (error: any): boolean => ['42P01', 'PGRST205'].includes(error?.code);
class HoldUnreadable extends Error { constructor(readonly table: string, readonly sqlstate: string) { super('hold unreadable'); } }
const unreadable = (table: string, error: any) => new HoldUnreadable(table, String(error?.code ?? 'no rows'));

async function rowsOf(table: string, query: PromiseLike<{ data: unknown; error: any }>): Promise<any[]> {
  const { data, error } = await query;
  if (error && isAbsentTable(error)) return [];
  if (error || !Array.isArray(data)) throw unreadable(table, error);
  return data;
}

/** Ids of the rows that belong to an account, a page at a time, however many. */
export async function* ownedIds(sc: any, table: OwnedTable, by: string, userId: string): AsyncGenerator<string[]> {
  let after: string | undefined;
  for (;;) {
    let query = OWNED_READS[table](sc).eq(by, userId).order('id', { ascending: true }).limit(PAGE);
    if (after) query = query.gt('id', after);
    const rows = await rowsOf(table, query);
    if (rows.length > 0) yield rows.map(({ id }) => id);
    if (rows.length < PAGE) return;
    if (rows.at(-1).id === after) throw unreadable(table, { code: 'the same page twice' });
    after = rows.at(-1).id;
  }
}

async function isHeld(sc: any, userId: string, { owned, by, references }: typeof REFUSING_REFERENCES[number]): Promise<boolean> {
  for await (const ids of ownedIds(sc, owned, by, userId)) {
    for (const reference of references) {
      if (isServiceReference(reference)) {
        const [table, column] = reference, answer = await SERVICE_READS[table][column](sc, ids);
        if (answer.state === 'ok') { if (answer.cited) return true; }
        else if (!isAbsentTable(answer)) throw unreadable(table, answer);
        continue;
      }
      const [table, column] = reference;
      let query = readReference(sc, reference).in(column, ids);
      // A booking with oneself goes with the account; only another person's stays, also when that person has left. The database does not count a missing traveller as another one.
      if (owned === 'rent_buddy_profiles' && table === 'rent_buddy_bookings') { if ((await rowsOf(table, readReference(sc, reference).in(column, ids).is('traveler_id', null).limit(1))).length > 0) return true; query = query.neq('traveler_id', userId); }
      // A plan for the whole crew may lose its subgroup; only a subgroup's own cannot.
      if (table === 'trip_plan_items') query = query.eq('plan_scope', 'subgroup');
      if ((await rowsOf(table, query.limit(1))).length > 0) return true;
    }
  }
  return false;
}

/** Captioned contributions stay without the name, the post and the photo (2139).
 * One moment can keep only one such row: the key treats missing values as equal.
 * A second one, or one left by someone who is already gone, refuses this one.
 * A moment of their own goes with the account, so nothing there has to be kept. */
async function contributionsCollide(sc: any, userId: string): Promise<boolean> {
  const seen = new Set<string>(), table = 'shared_moment_contributions';
  for await (const ids of ownedIds(sc, table, 'contributor_id', userId)) {
    const captioned = await rowsOf(table, sc.from('shared_moment_contributions').select('moment_id').in('id', ids).not('caption', 'is', null));
    const own = captioned.length === 0 ? [] : await rowsOf('shared_moments', sc.from('shared_moments').select('id').eq('owner_id', userId).in('id', captioned.map(row => row.moment_id)));
    const kept = captioned.filter(row => !own.some(({ id }) => id === row.moment_id));
    for (const { moment_id } of kept) { if (seen.has(moment_id)) return true; seen.add(moment_id); }
    if (kept.length > 0 && (await rowsOf(table, sc.from('shared_moment_contributions').select('moment_id').in('moment_id', kept.map(row => row.moment_id))
      .is('contributor_id', null).is('post_id', null).is('media_asset_id', null).limit(1))).length > 0) return true;
  }
  return false;
}

/** A dispute is open until it is resolved or closed. The booking says so as well,
 * and is all there is when writing the dispute itself failed. A reported no-show
 * is one too: the sweeper turns it into a dispute when its grace period ends. */
async function disputeOpen(sc: any, userId: string): Promise<boolean> {
  for await (const ids of ownedIds(sc, 'rent_buddy_bookings', 'traveler_id', userId)) {
    if ((await rowsOf('rent_buddy_bookings', sc.from('rent_buddy_bookings').select('id').in('id', ids).in('status', ['disputed', 'no_show_pending']).limit(1))).length > 0
      || (await rowsOf('rent_buddy_disputes', sc.from('rent_buddy_disputes').select('id').in('booking_id', ids).in('status', ['open', 'reviewing']).limit(1))).length > 0) return true;
  }
  return false;
}

async function trailPaymentOpen(sc: any, userId: string): Promise<boolean> {
  const { data, error } = await sc.rpc('account_trail_payment_open', { p_user: userId });
  if (error || typeof data !== 'boolean') throw unreadable('account_trail_payment_open', error);
  return data;
}
/** Taken, and somebody still has to settle it (4411): the operators' case is open, or money
 * still has to go back. A database without that question, or with its triggers off, gives
 * no answer, and the deletion does not start. */
async function trailPaymentNeedsOperator(sc: any, userId: string): Promise<boolean> {
  const { data, error } = await sc.rpc('account_trail_payment_needs_operator', { p_user: userId });
  if (error || typeof data !== 'boolean') throw unreadable('account_trail_payment_needs_operator', error);
  return data;
}

/** Agreed and not finished. `confirmed` is on old rows; today it is `scheduled`.
 * The migration with the owner's rules keeps the same list for its two guards. */
export const BOOKING_UNDERWAY = [...ACCEPTED_STATUSES, 'in_progress', 'completed_pending_traveler_confirmation'] as const;
/** Bookings under way where they are the traveller or the Buddy. Each stops the deletion. */
export async function bookingsUnderway(sc: any, userId: string): Promise<number> {
  const found = new Set<string>(), look = async (by: string, owner: string) => { for await (const ids of ownedIds(sc, 'rent_buddy_bookings', by, owner))
    for (const { id } of await rowsOf('rent_buddy_bookings', sc.from('rent_buddy_bookings').select('id').in('id', ids).in('status', [...BOOKING_UNDERWAY]))) found.add(id); };
  await look('traveler_id', userId); for await (const ids of ownedIds(sc, 'rent_buddy_profiles', 'user_id', userId)) for (const id of ids) await look('buddy_id', id);
  return found.size;
}

/** Reports about this person that nobody has closed. They stay, and lead to nobody
 * once the account is gone. Whether one should stop a deletion is the owner's
 * question, so this is for the report and no hold. */
export async function openReportsAgainst(sc: any, userId: string): Promise<number> {
  let found = 0;
  for await (const ids of ownedIds(sc, 'reports', 'target_id', userId)) found += (await rowsOf('reports', sc.from('reports').select('id').in('id', ids).in('status', [...UNRESOLVED_REPORT_STATUSES]))).length;
  for await (const ids of ownedIds(sc, 'moderation_reports', 'subject_user_id', userId)) found += (await rowsOf('moderation_reports', sc.from('moderation_reports').select('id').in('id', ids).in('status', ['open', 'reviewing']))).length;
  return found;
}

const PATH_LIST = 'media_permanent_purge_paths', LISTS_AT_ONCE = 10;
/** Why the files of their media records could not be removed, asked the way the
 * removal asks. An empty entry in the list means the database cannot say what
 * belongs there: somebody else's post names the file, or a post that was taken down
 * showed a copy whose place was never stored. */
async function mediaHolds(sc: any, userId: string, hold: (found: MediaHold) => void): Promise<void> {
  const look = async (asset: any) => {
    if (!namesOwnFiles(asset, userId) || !removalAccepts(asset)) return hold('foreign_media_file');
    const { data: paths, error } = await sc.rpc('media_permanent_purge_paths', { p_asset: asset.id });
    // Before 4041 there is no such list. Only the report comes this far then: the
    // readiness check stops a deletion first.
    if (['PGRST202', '42883'].includes(error?.code)) return;
    if (error || !Array.isArray(paths)) throw unreadable(PATH_LIST, error);
    const doubtful = paths.filter(path => !goesWithAsset(path, asset.id, userId));
    if (doubtful.length === 0) return (await otherNamesOf(sc, asset, unwrittenFiles(paths, userId, asset.storage_bucket).guessed, userId, rowsOf)).taken.length > 0 ? hold('foreign_media_file') : undefined;
    const posts = await rowsOf('post_media', sc.from('post_media').select('user_id, thumbnail_storage_path, feed_storage_path')
      .eq('storage_bucket', asset.storage_bucket).eq('storage_path', asset.storage_path));
    const stranger = posts.some(post => post.user_id !== asset.owner_user_id), copies = posts.flatMap(post => [post.thumbnail_storage_path, post.feed_storage_path]);
    for (const path of doubtful) hold(path === null ? (stranger ? 'media_post_conflict' : 'unlocated_media_copy') : copies.includes(path) ? 'media_post_conflict' : 'foreign_media_file');
  };
  for (const by of ['owner_user_id', 'uploader_user_id']) for await (const ids of ownedIds(sc, 'media_assets', by, userId)) {
    const found = await rowsOf('media_assets', sc.from('media_assets').select('id, owner_user_id, storage_bucket, storage_path, thumbnail_path, size_bytes, version').in('id', ids));
    const assets = by === 'owner_user_id' ? found : found.filter(asset => asset.owner_user_id !== userId); // the others were asked about already
    for (let at = 0; at < assets.length; at += LISTS_AT_ONCE) await Promise.all(assets.slice(at, at + LISTS_AT_ONCE).map(look));
  }
}

/** Every hold that was found, and whether any could not be read. */
export async function readErasureHolds(sc: any, userId: string): Promise<{ holds: ErasureHold[]; unread: typeof ERASURE_HOLD_UNREADABLE | typeof ERASURE_HOLD_FORBIDDEN | null }> {
  const holds = new Set<ErasureHold>(), failures: HoldUnreadable[] = [];
  const check = async (hold: ErasureHold, held: () => Promise<boolean>) => {
    if (holds.has(hold)) return;
    try { if (await held()) holds.add(hold); }
    catch (error) { failures.push(error instanceof HoldUnreadable ? error : new HoldUnreadable(hold, 'no reply')); }
  };
  for (const [table, read] of Object.entries(LEDGER_READS)) {
    await check('ledger_records', async () => (await rowsOf(table, read(sc).eq('beneficiary_user_id', userId).limit(1))).length > 0);
  }
  const still = await heldAfterApproval(sc, REFUSING_REFERENCES); for (const entry of still.references) await check(entry.hold, () => isHeld(sc, userId, entry));
  if (still.contributions) await check('moment_contributions', () => contributionsCollide(sc, userId));
  await check('open_dispute', () => disputeOpen(sc, userId)); await check('buddy_booking', async () => await bookingsUnderway(sc, userId) > 0); await check('trail_payment', () => trailPaymentOpen(sc, userId)); await check('trail_payment_operator', () => trailPaymentNeedsOperator(sc, userId));
  await check('foreign_media_file', async () => { await mediaHolds(sc, userId, found => holds.add(found)); return false; });
  if (failures.length > 0) logger.warn({ unread: failures.map(({ table, sqlstate }) => ({ table, sqlstate })) }, 'account deletion holds could not be read');
  return { holds: [...holds].sort(), unread: failures.length === 0 ? null : failures.every(({ sqlstate }) => sqlstate === '42501') ? ERASURE_HOLD_FORBIDDEN : ERASURE_HOLD_UNREADABLE };
}

/** A reason to stop, or null. A hold that cannot be read is a reason to stop. */
export async function accountErasureHold(sc: any, userId: string): Promise<string | null> {
  const { holds, unread } = await readErasureHolds(sc, userId);
  return holds.length > 0 ? `${ERASURE_HELD}:${holds.join(',')}` : unread;
}

/** Which record types this database has that nothing here can check. */
export async function uncheckedRecords(sc: any): Promise<UncheckedRecord[]> {
  const found: UncheckedRecord[] = [];
  for (const [name, table] of Object.entries(UNCHECKED_RECORDS)) {
    const { error } = await PRESENCE_READS[table](sc);
    if (!isAbsentTable(error)) found.push(name as UncheckedRecord);
  }
  return found;
}

/** The claim's reply was lost and giving the claim back was not confirmed. */
export const CLAIM_UNCONFIRMED = 'Deletion authorization could not be confirmed; reconcile the request before retrying';
const NOTHING_NOW = 'This attempt erased nothing. An earlier attempt may already have removed content; the reconciliation report says so.';
/** 4040 closes recovery with the claim, and nothing opens it again, erased or not. */
export const RECOVERY_CLOSED = 'It had already claimed the request, so the account can no longer be recovered.';
const CONTENT_GONE = 'This attempt already erased content, so the account can no longer be recovered. The sign-in identity is still there, with everything that is only removed together with it.';
const MAY_BE_CLAIMED = 'Its release could not be confirmed, so the request may still be held. Read the reconciliation report before another attempt.';
const REFUSALS: Record<string, string> = {
  [PERMANENT_DELETION_PAUSED]: `Permanent account deletion is paused. It is switched off on this server for every account and cannot be turned on in the app. The server operator controls ${ACCOUNT_DELETION_SETTING}. A deletion that already started stays as it is pending reconciliation.`,
  [RULES_UNAVAILABLE]: 'Permanent deletion is not available on this database. The current deletion rules are not installed there, or could not be checked. Trying again helps only once they are.',
  [MARKETS_UNCONFIRMED]: 'Permanent deletion is not confirmed for all five countries yet, or the database could not say so. The list of what is missing is under Five countries. Trying again helps only once the owner has confirmed it.', [CHILD_SAFETY_FIRST]: 'A safety check about this account is not finished, or it could not be read. A trained person has to decide it, preserve the evidence and make the reports first. The account stays closed meanwhile.',
  [ERASURE_HOLD_UNREADABLE]: 'Records that could block this deletion could not be read.',
  [EARLIER_EVIDENCE_UNREADABLE]: 'What an earlier attempt could not confirm could not be read.',
  [ERASURE_HOLD_FORBIDDEN]: "This service is not allowed to read one of the record types that can block a deletion. Trying again will not help: it needs a read grant, or the owner's decision.",
  [ASKED_JUST_NOW]: 'This person asked for the deletion less than a minute ago. Until a minute has passed, one of our servers may still save what they write. The account can still be recovered. Try again in a minute.',
  [ACCOUNT_NOT_CLOSED]: 'The account could not be closed to new posts and messages. Start another reviewed attempt, which tries again.',
  [UNSTARTED_CLAIM_RELEASED]: 'The reply that authorizes this attempt was lost. The request is ready for another reviewed attempt.',
  [CLAIM_UNCONFIRMED]: 'The reply that authorizes this attempt was lost. The request may be held, and if it is, the account can no longer be recovered. Read the reconciliation report before another attempt.', [GENERATED_DRAFT_MADE]: 'An AI draft of this person, a picture or a video, was made while this attempt ran, or could not be ruled out. Start another reviewed attempt, which takes it as well.',
};
/** What each one means, and whether anybody can put it right today. The database
 * fixes whose record or post it is once the record was taken down or restored, and
 * for every post (4041), so only what can still be corrected is called that. */
export const MEDIA_REFUSALS: ReadonlyArray<readonly [hold: MediaHold, text: string]> = [
  ['foreign_media_file', 'A media record of theirs names a file that is not known to be theirs, or is written in a way the removal does not accept. Deleting the record would delete that file. Somebody with database access can correct the record as long as it was never taken down or restored and the person it has to name still has an account. Otherwise, and for a generated cover, no correction exists, and the owner has to decide.'],
  ['media_post_conflict', 'A post names the same file as a media record of theirs, and the two disagree about whose files these are. If the post is somebody else\'s, no correction exists, and the owner has to decide. If it is their own and still up, somebody with database access can correct where it says the copy is.'],
  ['unlocated_media_copy', 'A post that was taken down showed a smaller copy of their file, and where that copy is stored was never recorded. No correction exists, and the owner has to decide.'],
];
export const BOOKING_HOLDS = 'This person has a Buddy booking that is agreed, under way or waiting for confirmation, as the traveller or as the Buddy. It has to be finished or cancelled first.'; /** Money of a Buddy booking, refused by the database itself (booking_records_without_person). */ export const BUDDY_PAYMENT_HOLDS = 'This person has a Buddy booking whose money is not settled yet: a payment that can still be taken, one that the bank disputes, a refund that is owed or asked for, or cash on which the two people disagree. It has to be settled first.';
/** Sent to the payment provider and not settled there, or a refund or a dispute that
 * has no result yet. No table of Trail's payments can be read here (4403). */
export const PAYMENT_HOLDS = 'This person has a Trail payment that is still open: it is waiting to be taken, cancelled or refunded, or it is disputed. It has to be settled with the payment provider first.';
/** Taken, and on the operators' list of Trail payments, or owed back by a refund that
 * did not arrive (4411). A credit that the payer never asked for is owed back as well, and
 * is not on that list: the first one of a payment goes back by itself, also when nobody can sign in any more. */
export const OPERATOR_HOLDS = "This person has a Trail payment that was taken and is not settled yet. Usually an operator has to settle it: somebody else's share of the same fare cannot follow, somebody who shares the fare asked to withdraw and that is paused, a newer fare waits until this money went back, the money went back twice, or money that was granted back did not arrive. The operators' list of Trail payments shows which one it is. It ends once an operator closes the case, or nothing is left to settle. While a withdrawal is paused, an operator has to end that share before the case can be closed. For money that did not arrive, closing the case is not enough. That ends once the payment provider reports it as returned, or an operator records that they sent it back by hand. If the payment is not on that list, the carrier credited money that this person never asked for. Usually nobody has to do anything then: it goes back by itself about a day after it was first on record, also while this deletion waits and when the content is already gone. It ends once the payment provider reports that money as returned. Only one credit of a payment goes back like that. A later one, and one that could not go back for a week, comes onto the list by itself about a week after that day, unless a dispute is open. Until then a search for this person's id finds it on that screen. If it has to be settled by hand before that, an operator takes it over there first, then sends the money, then records it. Do not refund it at the payment provider: that does not end this, and somebody then has to say first what that money was.";
/** Holds that somebody can end today, with the words for it. Nothing about them waits for
 * the owner, and none of them keeps the database from removing the identity. */
export const ENDING_HOLDS: Readonly<Partial<Record<ErasureHold, string>>> = { buddy_booking: BOOKING_HOLDS, buddy_payment: BUDDY_PAYMENT_HOLDS, trail_payment: PAYMENT_HOLDS, trail_payment_operator: OPERATOR_HOLDS };
const holdsIn = (error: string) => error.slice(ERASURE_HELD.length + 1).split(',') as ErasureHold[];
const toDecide = (error: string) => holdsIn(error).filter(hold => !(hold in ENDING_HOLDS)).join(', ').replaceAll('_', ' ');
const heldBy = (error: string) => (error.startsWith(`${ERASURE_HELD}:`)
  ? `${holdsIn(error).map(hold => ENDING_HOLDS[hold]).filter(Boolean).join(' ')}${toDecide(error) && ` These records cannot be deleted until the owner decides what happens to them: ${toDecide(error)}.`}${error.includes('open_dispute') ? ' A dispute stops holding the account once it is resolved. A reported no-show counts as one until it is settled. The admin tools can only resolve one on a booking marked disputed with exactly one open dispute; any other record has to be corrected first.' : ''}${MEDIA_REFUSALS.map(([hold, text]) => (error.includes(hold) ? ` ${text}` : '')).join('')}`.trim() : REFUSALS[error] ?? null);
const vendorHolds = (error: string) => (!error.startsWith(`${IDENTITY_COPY_UNSETTLED}:`) ? 'Whether the identity provider accepted the request to erase its copy could not be read. Try again later.' : [
  error.includes('not_kept') && 'The identity provider never confirmed that its copy is gone, and its reference could not be kept for a later check. Start another reviewed attempt, which keeps it and goes on without asking again.',
  error.includes('not_erased') && 'The identity provider was not asked to erase its copy, or refused. Check that it is available and configured with the right key, then start another reviewed attempt, which asks again. After three refusals it is not asked again, and the attempt finishes without it. If the reason is one that can be put right here, the three have to be spread over three days.',
].filter(Boolean).join(' '));

const lastingRecords = (error: string) => (!error.startsWith(`${LASTING_RECORDS}:`) ? null
  : `These records could not be removed, and would outlast the account: ${error.slice(LASTING_RECORDS.length + 1).split(',').map(name => LASTING_REMOVALS[name] ?? name).join(', ')}. Start another reviewed attempt, which tries again.`);

const unnamedFiles = (error: string) => (error.startsWith(`${FILE_NAMES_UNREAD}:`)
  ? `Not every list of their stored files could be read: ${error.slice(FILE_NAMES_UNREAD.length + 1).split(',').join(', ')}. A file that nobody can name could not be cleaned up later, so the rows that name their files were kept. Start another reviewed attempt, which reads them again. If it stops here again, somebody with database access has to find out why.` : null);
const NAMES_NOT_KEPT = 'Some stored files were not confirmed removed, and that could not be recorded for a later check. The rows that name those files were kept. Start another reviewed attempt, which tries again.';

interface Stopped { ok: boolean; steps: ReadonlyArray<{ step?: string; error?: string }> }
/** The words for an operator when an attempt stopped for a reason it can name:
 * before its first removal, with media records or AI drafts left for the next attempt
 * (generatedMedia.ts has the words for those), or just before the sign-in identity. */
export function erasureHoldRefusal(outcome: Stopped): string | null {
  if (outcome.ok) return null;
  const steps = outcome.steps.filter(({ step }) => step !== 'finalize_execution_claim'), first = steps[0], last = steps.at(-1);
  const early = heldBy(first?.error ?? '') ?? (last?.step === 'close_account' ? heldBy(last.error ?? '') : null); // the account is closed before the first removal
  const claimed = ['check_erasure_holds', 'read_earlier_attempt'].includes(first?.step ?? '') || first?.error === UNSTARTED_CLAIM_RELEASED;
  const late = last?.step === 'erase_generated_media' ? last.error ?? null : last?.step === 'prepare_auth_deletion' || last?.step === 'confirm_account_media_before_auth' ? heldBy(last.error ?? '') ?? lastingRecords(last.error ?? '') : last?.step === 'confirm_identity_provider_erasure' ? vendorHolds(last.error ?? '')
    : last?.step === 'confirm_lasting_removals' || last?.step === 'erase_late_records' ? lastingRecords(last.error ?? '') : last?.step === 'confirm_file_names' ? unnamedFiles(last.error ?? '') : last?.step === 'record_storage_outcome' && last.error ? NAMES_NOT_KEPT : last?.step === 'erase_unnamed_files' && last.error ? ownFoldersRefusal(last.error) : last?.error === MORE_MEDIA_RECORDS ? `${MORE_MEDIA_RECORDS}.` : null;
  const refusal = early ? `${early} ${NOTHING_NOW}${claimed ? ` ${RECOVERY_CLOSED}` : ''}` : late && `${late} ${CONTENT_GONE}`;
  return refusal && steps.length < outcome.steps.length ? `${refusal} ${MAY_BE_CLAIMED}` : refusal;
}
