/** What the stored evidence says about one account deletion. It reads only.
 *
 * It calls no provider and no function that writes, and nothing it returns is
 * authority to do anything. The receipt is read again at the end, so an answer
 * never mixes two states. What cannot be read is `unknown`, never zero. Tokens,
 * the person's id, storage paths and vendor references stay out of the answer. */
import { bookingsUnderway, ENDING_HOLDS, ERASURE_HOLD_FORBIDDEN, MEDIA_REFUSALS, openReportsAgainst, ownedIds, readErasureHolds, uncheckedRecords, type ERASURE_HOLD_UNREADABLE, type ErasureHold, type UncheckedRecord } from './erasureHolds.js';
import { canBeCorrected, DAYS_TO_CORRECT, readRedactionRows, redactionStates, REFUSALS_TO_END, refusalsEnded, type RedactionState } from './identityRedactionJournal.js';
import { earlierCounts, outcomesNotRecorded, readReceiptStamp, type ReceiptCaveat, type ReceiptStamp } from './receiptEvidence.js'; import { accountDeletionEnabled } from './deletionSwitch.js'; import { RELEASE_AFTER_MINUTES, releaseReady } from './interruptedRelease.js';

export type DeletionPhase =
  | 'pending' | 'cancelled' | 'failed'
  | 'claimed_nothing_erased' | 'claimed_partly_erased' | 'claimed_unknown'
  | 'dispatched_identity_absent' | 'dispatched_identity_present' | 'dispatched_identity_unknown'
  | 'completed_confirmed' | 'completed_unverified' | 'subject_missing' | 'unrecognised';
type Count = { value: number | null; meaning: 'total' | 'at_least' | 'unknown' };
export type DeletionReason = ReceiptCaveat | 'counts_not_recorded_yet' | 'attempt_start_unknown' | 'media_outcome_unknown'
  | 'identity_vendor_outcome_unknown' | 'identity_vendor_not_erased' | 'evidence_unreadable' | 'default_saved_collection' | `held_${ErasureHold}`
  | 'outcomes_not_recorded' | 'records_not_checked' | 'open_reports' | typeof ERASURE_HOLD_UNREADABLE | typeof ERASURE_HOLD_FORBIDDEN;

export interface DeletionReconciliation {
  requestId: string; generation: string; phase: DeletionPhase; requestedAt: string | null; completedAt: string | null;
  attempts: { failed: number | null; currentStartedAt: string | null };
  /** Whether the account can still be recovered. The first claim closes that for
   * good (4040), even where nothing was erased. Null when the identity could not be read. */
  recoveryOpen: boolean | null;
  receipt: { workerVersion: string | null; policyVersion: string | null; deleted: Record<string, Count>; tombstoned: Record<string, Count> };
  evidence: { identity: 'present' | 'absent' | 'unknown'; erasureBegan: boolean | null; mediaObjectsUnknown: number | null;
    identityVendor: { accepted: number; unknown: number; notPerformed: number } | null;
    /** Buddy bookings under way, as the traveller or the Buddy. Each one holds the account. */
    bookingsUnderway: number | null; openReports: number | null;
    /** Whether somebody looked at a finished receipt with a mark and closed it. Null if there is no mark. */
    closed: boolean | null };
  /** Record types that may hold open commitments and that this service cannot read. */
  notChecked: UncheckedRecord[];
  reasons: DeletionReason[];
  nextAction: 'none' | 'review_and_execute' | 'resolve_hold_then_review' | 'confirm_result' | 'wait_then_refresh' | 'hold_for_decision' | 'check_and_close';
  decisionNeeded: string | null;
}
export type DeletionReconciliationResult =
  | { kind: 'ok'; report: DeletionReconciliation } | { kind: 'not_found' } | { kind: 'moved_on' } | { kind: 'changing' } | { kind: 'unavailable' };

const RECEIPT = 'deletion_request_id, user_id, status, requested_at, completed_at, failure_code, retry_count, execution_token, execution_started_at, '
  + 'execution_subject_id, recovery_generation, recovery_verified, deleted_counts, tombstoned_counts, policy_version, worker_version';
const COUNTED = { deleted: ['posts', 'media_assets', 'media_events'], tombstoned: ['posts'] } as const;

const DECISIONS = { off: 'Permanent deletion is switched off on this server, so no attempt can start here. Whoever runs the server decides that, not the app.',
  claimed: 'An erasure attempt holds this request and never reported back. Nothing stored proves its worker has stopped. An administrator could release it, but migration 4455 is not installed on this database, so it stays held.', running: `An erasure attempt holds this request. It began less than ${RELEASE_AFTER_MINUTES} minutes ago and may still be at work. If it never reports back, an administrator can release it after that.`, release: `An erasure attempt holds this request and never reported back. One administrator may release it, with a reason, ${RELEASE_AFTER_MINUTES} minutes after it began. The release erases nothing, and what was already erased stays erased. Going on then needs a new reviewed attempt.`,
  dispatched: 'The one identity deletion was recorded as dispatched. Whether it was sent is unknown, and the sign-in identity is still there. It is never sent again automatically. The owner has to decide whether an administrator may send it again, and on what proof that the first request is finished.',
  refused: 'The one identity deletion was recorded as dispatched. Whether it was sent is unknown, and the database refuses to remove the identity while the listed records exist. The owner has to decide what happens to those records, and then whether the identity deletion may be sent again.',
  disputeGoes: 'An unresolved dispute on one of their bookings disappears if that deletion goes through.',
  held: 'The listed records cannot be deleted under the current schema, or are an unresolved dispute that would disappear with the account. The owner has to decide whether they are erased, kept without the name, or keep the account open. Nothing has to be erased until then.',
  unread: 'Evidence this rests on could not be read, so nothing is known either way. Refresh the report before anyone decides.',
  forbidden: 'This service is not allowed to read one of the record types that can block a deletion, and asking again will not help. It needs a read grant, or the owner has to decide without it.',
  unchecked: 'The record types under notChecked may hold trip funding, outings or reservation links. They would disappear with the account, or stay behind without it, and this service cannot read them. Somebody with database access has to look first. The owner has to decide what happens to them.',
  reports: 'Reports about this person are still open. They would stay, and lead to nobody once the account is gone. Review them first. The owner has to decide whether an open report should stop a deletion.',
  unanswered: 'The removal of a stored object was recorded as started, and its absence was never confirmed. Whether it was sent, refused or lost is unknown. Another attempt finishes only if that object is gone, and never asks again. If it is still stored, the owner has to decide whether an operator may ask again.',
  vendorUnrecorded: 'An earlier attempt may have asked the identity provider to erase its copy, and kept no record of it. Another attempt does not ask again. The owner has to decide who checks with the provider before the deletion finishes.',
  vendorRefused: 'The identity provider was not asked to erase its copy, or refused. Another attempt asks again, so check first that the provider is available and configured with the right key. The sign-in identity stays until the provider accepts, or until it has refused often enough. Then the deletion finishes without it, keeps the reference and marks the receipt.',
  leftover: 'An earlier attempt could not confirm that every stored object was removed. Another attempt tries the names it kept again. A worker from before 2026-12-22.1 went on without a name it could not read, and looking for such a file is easier while the account exists.',
  finishedFiles: 'This deletion finished, and some stored files were not confirmed removed. The list of finished deletions gives the names that are known. Look for each of them in Storage, and remove what is left of theirs. Somebody else may use a file by the same name, so find that out first.',
  finishedCopy: 'The identity provider never confirmed that it erased its copy. Its reference is kept without the person, for whoever asks the provider.',
  finishedCopyLost: 'The identity provider never confirmed that it erased its copy, and the version that ran did not keep the reference.',
  finishedUnrecorded: 'An earlier attempt may have asked the identity provider to erase its copy and kept no record of it. Only the provider can tell.',
  finishedCounts: 'An earlier attempt removed things without counting them, so the totals are too low. There is nothing to look for.', finishedDraftCopy: 'The AI provider never confirmed that it deleted its copy of a draft of theirs, a picture or a video. It was told with the request to delete by itself three hours after the draft was finished. Nothing here leads to that copy any more, so only the provider can tell.',
  close: 'Close the receipt with a reason once somebody has looked. The mark stays on it.',
  unrecorded: 'This deletion finished on a worker that kept no record of refused object removals or unanswered identity provider requests. Nobody can tell from here whether a copy remains. The owner has to decide whether such receipts are checked or accepted as they are.',
  legacy: 'This receipt predates the confirmed result, and nothing stored proves the identity deletion finished. The owner has to decide whether such receipts are closed by hand after checking the identity provider.',
  unexplained: 'The stored request does not match any state this service writes. Nobody should act on it until someone has read the row.',
} as const;

interface Receipt {
  deletion_request_id: string; user_id: string | null; status: string; requested_at: string | null; completed_at: string | null;
  failure_code: string | null; retry_count: number | null; execution_token: string | null; execution_started_at: string | null; execution_subject_id: string | null;
  recovery_generation: string; recovery_verified: boolean; deleted_counts: unknown; tombstoned_counts: unknown;
  policy_version: string | null; worker_version: string | null;
}
const unreadable = () => new Error('Deletion evidence could not be read');

async function readReceipt(sc: any, requestId: string): Promise<Receipt | null> {
  const { data, error } = await sc.from('user_deletion_requests').select(RECEIPT).eq('deletion_request_id', requestId).maybeSingle();
  if (error) throw unreadable();
  return data ?? null;
}
/** Unknown stays unknown: a read that fails answers null, and says so once. */
async function known<T>(read: () => Promise<T>, reasons: Set<DeletionReason>): Promise<T | null> {
  try { return await read(); } catch { reasons.add('evidence_unreadable'); return null; }
}
async function exists(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<boolean> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw unreadable();
  return data.length > 0;
}

/** A profile cannot outlive its identity, so a profile proves the identity
 * without touching its row. Only a missing profile needs the locking check,
 * which then has no in-flight deletion to wait for. */
async function identityPresent(sc: any, subject: string): Promise<boolean> {
  if (await exists(sc.from('profiles').select('id').eq('id', subject).limit(1))) return true;
  const { data, error } = await sc.rpc('lock_recoverable_account_identity', { p_user: subject });
  if (error || typeof data !== 'boolean') throw unreadable();
  return data;
}

/** Objects whose removal was started and never confirmed absent. The worker looks
 * the assets up both ways too, and their events go when they do. */
async function unconfirmedObjects(sc: any, subject: string): Promise<number> {
  const started = new Set<string>(), absent = new Set<string>();
  for (const by of ['owner_user_id', 'uploader_user_id']) for await (const ids of ownedIds(sc, 'media_assets', by, subject)) {
    for (let after: string | undefined; ;) {
      let query = sc.from('media_asset_lifecycle_events').select('id, media_asset_id, event_type, details').in('media_asset_id', ids)
        .in('event_type', ['purge_object_started', 'purge_object_absent']).order('id', { ascending: true }).limit(500);
      if (after) query = query.gt('id', after);
      const { data, error } = await query;
      if (error || !Array.isArray(data)) throw unreadable();
      for (const event of data) (event.event_type === 'purge_object_started' ? started : absent).add(JSON.stringify([event.media_asset_id, event.details?.path]));
      if (data.length < 500) break;
      after = data.at(-1).id;
    }
  }
  return [...started].filter(key => !absent.has(key)).length;
}

async function attemptStart(sc: any, row: Receipt): Promise<string | null> {
  if (!row.execution_token || !row.user_id) return null;
  const { data, error } = await sc.from('moderation_actions').select('created_at, metadata').eq('target_user_id', row.user_id)
    .eq('action_type', 'account_permanent_deletion_authorized').order('created_at', { ascending: false }).limit(50);
  if (error || !Array.isArray(data)) throw unreadable();
  return data.find(({ metadata }) => metadata?.deletion_request_id === row.deletion_request_id && metadata?.execution_token === row.execution_token)?.created_at ?? null;
}

/** A finished receipt with a mark that somebody closed with a reason (4403). */
const receiptClosed = (sc: any, requestId: string) => exists(sc.from('account_deletion_receipt_checks').select('deletion_request_id').eq('deletion_request_id', requestId).limit(1));
const openQuestions = ({ caveats, keepsReferences }: ReceiptStamp): string[] => caveats.map(caveat => ({
  'storage-unconfirmed': DECISIONS.finishedFiles, 'identity-copy-unconfirmed': keepsReferences ? DECISIONS.finishedCopy : DECISIONS.finishedCopyLost,
  'identity-requests-unrecorded': DECISIONS.finishedUnrecorded, 'earlier-counts-unknown': DECISIONS.finishedCounts, 'generated-copy-unconfirmed': DECISIONS.finishedDraftCopy })[caveat]);

/** Where each copy stands that the provider refused, and when that ends. */
function refusedSoFar(states: readonly RedactionState[]): string {
  return states.filter(({ state }) => state === 'not_performed').map(({ provider, refusals }) => {
    const last = refusals.at(-1)!.reason, asked = `${provider} did not take the request ${refusals.length} of ${REFUSALS_TO_END} times, most recently ${last}`;
    if (refusalsEnded(refusals)) return `${asked}. It is not asked again.`;
    const earliest = new Date(Date.parse(refusals[0]!.at) + DAYS_TO_CORRECT * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return canBeCorrected(last) ? `${asked}. This can be put right here, so it does not end before ${earliest}.` : `${asked}.`;
  }).join(' ');
}

/** Only these are sure to carry the stamp of the last attempt that failed. */
const stampOfLastFailure = (row: Receipt) => row.status === 'failed' || row.status === 'pending';

/** `total` only when every attempt is known to have been counted. */
function counts(stored: unknown, keys: readonly string[], row: Receipt, running: boolean, untouched: boolean): Record<string, Count> {
  const complete = earlierCounts(row, stampOfLastFailure(row)) === 'recorded';
  return Object.fromEntries(keys.map(key => {
    const value = (stored as Record<string, unknown> | null)?.[key];
    // Nothing was attempted, so nothing was removed.
    if (((row.status === 'pending' && complete) || (untouched && !running)) && value === undefined) return [key, { value: 0, meaning: 'total' }];
    if (!Number.isInteger(value) || (value as number) < 0 || !row.worker_version) return [key, { value: null, meaning: 'unknown' }];
    return [key, { value: value as number, meaning: complete && !running ? 'total' : 'at_least' }];
  }));
}

function phaseOf(row: Receipt, identity: 'present' | 'absent' | 'unknown', erasureBegan: boolean | null): DeletionPhase {
  if (row.status === 'completed' || row.status === 'executed') {
    return row.status === 'completed' && row.failure_code === 'auth_delete_confirmed' && !row.user_id && !row.execution_subject_id ? 'completed_confirmed' : 'completed_unverified';
  }
  if (row.status === 'cancelled') return 'cancelled';
  if (row.status === 'executing' && row.execution_subject_id) {
    return identity === 'absent' ? 'dispatched_identity_absent' : identity === 'present' ? 'dispatched_identity_present' : 'dispatched_identity_unknown';
  }
  if (!row.user_id) return 'subject_missing';
  if (row.status === 'pending' || row.status === 'failed') return row.status;
  if (row.status !== 'executing') return 'unrecognised';
  // Every erasing step follows the fence, so its absence proves none has run.
  return erasureBegan === null ? 'claimed_unknown' : erasureBegan ? 'claimed_partly_erased' : 'claimed_nothing_erased';
}

export async function readDeletionReconciliation(sc: any, requestId: string, generation?: string): Promise<DeletionReconciliationResult> {
  try {
    const row = await readReceipt(sc, requestId);
    if (!row) return { kind: 'not_found' };
    if (generation && row.recovery_generation !== generation) return { kind: 'moved_on' };

    const reasons = new Set<DeletionReason>(), subject = row.execution_subject_id ?? row.user_id;
    const open = ['pending', 'failed', 'executing'].includes(row.status);
    const read = <T>(work: (id: string) => Promise<T>) => subject && open ? known(() => work(subject), reasons) : Promise.resolve(null);
    const present = await read(id => identityPresent(sc, id));
    const identity = present === null ? 'unknown' as const : present ? 'present' as const : 'absent' as const;
    // A dispatch proves it began. A missing fence proves it did not only where
    // every worker that could have claimed this request writes the fence first.
    const erasureBegan = row.execution_subject_id ? true : await read(async id => await exists(sc.from('media_event_erasure_fences').select('user_id').eq('user_id', id).limit(1)) || (row.recovery_verified ? false : null));
    const mediaObjectsUnknown = await read(id => unconfirmedObjects(sc, id));
    const stamp = readReceiptStamp(row.worker_version), running = row.status === 'executing';
    // No attempt reached an erasing step, so none left anything open. The next one
    // starts without the marks of those before it, and so does this report.
    const untouched = erasureBegan === false, caveats = untouched ? [] : stamp.caveats;
    const unrecorded = !untouched && outcomesNotRecorded(row, stampOfLastFailure(row)) && row.status !== 'cancelled';
    // The journal goes with the profile, so after that its silence means nothing.
    // So does the silence of one that an earlier worker never wrote to.
    const asked = identity !== 'present' ? null : await read(async id => redactionStates(await readRedactionRows(sc, id)));
    const vendorUnrecorded = unrecorded || caveats.includes('identity-requests-unrecorded'), redactions = vendorUnrecorded ? null : asked;
    const vendorUnknown = asked?.some(({ state }) => state === 'dispatched') ?? false, vendorRefused = asked?.some(({ state }) => state === 'not_performed') ?? false;
    const currentStartedAt = row.status === 'executing' ? await known(() => attemptStart(sc, row), reasons) : null, releasable = running && !row.execution_subject_id && await releaseReady(sc);

    for (const caveat of caveats) reasons.add(caveat);
    if (!untouched && row.status !== 'cancelled' && earlierCounts(row, stampOfLastFailure(row)) === 'unknown') reasons.add('earlier-counts-unknown');
    if (unrecorded) reasons.add('outcomes_not_recorded');
    if (running && !row.execution_subject_id) reasons.add('counts_not_recorded_yet');
    if (running && !currentStartedAt) reasons.add('attempt_start_unknown');
    if (mediaObjectsUnknown) reasons.add('media_outcome_unknown');
    const vendor = redactions && { accepted: 0, unknown: 0, notPerformed: 0 };
    for (const { state } of redactions ?? []) vendor![state === 'accepted' ? 'accepted' : state === 'dispatched' ? 'unknown' : 'notPerformed']++;
    if (vendorUnknown) reasons.add('identity_vendor_outcome_unknown');
    if (vendorRefused) reasons.add('identity_vendor_not_erased');

    let held = false, refuses = false, unread: typeof ERASURE_HOLD_UNREADABLE | typeof ERASURE_HOLD_FORBIDDEN | null = null;
    if (present && subject) {
      const found = await readErasureHolds(sc, subject);
      for (const hold of found.holds) { held = true; refuses ||= hold !== 'open_dispute' && !(hold in ENDING_HOLDS); reasons.add(`held_${hold}`); }
      if (found.unread) { unread = found.unread; reasons.add(found.unread); }
      // The executor releases this guard before it dispatches, so it only
      // explains a dispatch that an older worker already made.
      if (row.execution_subject_id && await known(async () => {
        const { data, error } = await sc.from('collections').select('id').eq('owner_id', subject).eq('is_default', true).limit(1);
        if (error || !Array.isArray(data)) throw unreadable();
        return data.length > 0;
      }, reasons)) { held = refuses = true; reasons.add('default_saved_collection'); }
    }
    const underway = present && subject ? await known(() => bookingsUnderway(sc, subject), reasons) : null;
    const reported = present && subject ? await known(() => openReportsAgainst(sc, subject), reasons) : null;
    if (reported) reasons.add('open_reports');
    const notChecked = present ? await uncheckedRecords(sc) : [];
    if (notChecked.length > 0) reasons.add('records_not_checked');

    const phase = phaseOf(row, identity, erasureBegan), closed = phase === 'completed_confirmed' && caveats.length > 0 ? await known(() => receiptClosed(sc, requestId), reasons) : null;
    const cannotRead = unread && (unread === ERASURE_HOLD_FORBIDDEN ? DECISIONS.forbidden : DECISIONS.unread);
    const all = (...texts: Array<string | null | undefined | false>) => texts.filter(Boolean).join(' ') || null;
    const [nextAction, decisionNeeded] = ((): [DeletionReconciliation['nextAction'], string | null] => {
      switch (phase) {
        case 'cancelled': return ['none', null];
        case 'completed_confirmed':
          if (caveats.length === 0) return unrecorded ? ['hold_for_decision', DECISIONS.unrecorded] : ['none', null];
          if (closed) return ['none', null];
          return ['check_and_close', all(...openQuestions(stamp), unrecorded && DECISIONS.unrecorded, DECISIONS.close)];
        case 'pending': case 'failed':
          if (identity === 'unknown') return ['wait_then_refresh', null];
          if (identity === 'absent') return ['hold_for_decision', DECISIONS.unexplained];
          if (held || unread) return [held || unread === ERASURE_HOLD_FORBIDDEN ? 'resolve_hold_then_review' : 'wait_then_refresh', all(...Object.entries(ENDING_HOLDS).map(([hold, text]) => reasons.has(`held_${hold as ErasureHold}`) && text), [...reasons].some(reason => reason.startsWith('held_') && !(reason.slice('held_'.length) in ENDING_HOLDS)) && DECISIONS.held, ...MEDIA_REFUSALS.map(([hold, text]) => reasons.has(`held_${hold}`) && text), cannotRead)];
          if (reasons.has('evidence_unreadable')) return ['wait_then_refresh', DECISIONS.unread];
          // Safe whatever is still open: it repeats nothing, and erases what an
          // earlier attempt left behind or what was added since.
          return ['review_and_execute', all(!accountDeletionEnabled() && DECISIONS.off, reported !== 0 && DECISIONS.reports, notChecked.length > 0 && DECISIONS.unchecked, mediaObjectsUnknown !== 0 && DECISIONS.unanswered,
            !vendorUnknown && vendorUnrecorded && DECISIONS.vendorUnrecorded, vendorRefused && DECISIONS.vendorRefused, vendorRefused && refusedSoFar(asked!), (unrecorded || caveats.includes('storage-unconfirmed')) && DECISIONS.leftover)];
        // Settlement confirms a result that has already happened; it erases nothing.
        case 'dispatched_identity_absent': return ['confirm_result', null];
        case 'dispatched_identity_present': return ['hold_for_decision', all(refuses ? DECISIONS.refused : DECISIONS.dispatched, reasons.has('held_open_dispute') && DECISIONS.disputeGoes, cannotRead)];
        case 'dispatched_identity_unknown': return ['wait_then_refresh', null];
        case 'completed_unverified': return ['hold_for_decision', DECISIONS.legacy];
        case 'subject_missing': case 'unrecognised': return ['hold_for_decision', DECISIONS.unexplained];
        default: return !releasable ? ['hold_for_decision', DECISIONS.claimed] : Date.parse(currentStartedAt ?? row.execution_started_at ?? '') > Date.now() - RELEASE_AFTER_MINUTES * 60_000 ? ['wait_then_refresh', DECISIONS.running] : ['resolve_hold_then_review', all(DECISIONS.release, !accountDeletionEnabled() && DECISIONS.off)];
      }
    })();

    const again = await readReceipt(sc, requestId);
    if (!again || JSON.stringify(again) !== JSON.stringify(row)) return { kind: 'changing' };
    return { kind: 'ok', report: {
      requestId, generation: row.recovery_generation, phase, requestedAt: row.requested_at, completedAt: row.completed_at,
      attempts: { failed: Number.isInteger(row.retry_count) ? row.retry_count : null, currentStartedAt },
      recoveryOpen: row.status === 'pending' && row.recovery_verified && !row.execution_started_at && present,
      receipt: { workerVersion: stamp.version, policyVersion: row.policy_version,
        deleted: counts(row.deleted_counts, COUNTED.deleted, row, running, untouched), tombstoned: counts(row.tombstoned_counts, COUNTED.tombstoned, row, running, untouched) },
      evidence: { identity, erasureBegan, mediaObjectsUnknown, identityVendor: vendor, bookingsUnderway: underway, openReports: reported, closed },
      notChecked, reasons: [...reasons].sort(), nextAction, decisionNeeded,
    } };
  } catch { return { kind: 'unavailable' }; }
}
