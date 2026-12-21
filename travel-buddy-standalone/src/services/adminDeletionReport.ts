import { fetchOwnedApi } from './ownedApiRequest.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';

const phases = {
  pending: 'Pending', cancelled: 'Cancelled', failed: 'Failed',
  claimed_nothing_erased: 'Worker claimed the request. Nothing erased yet.',
  claimed_partly_erased: 'Worker claimed the request. Erasure began.',
  claimed_unknown: 'Worker claimed the request. Progress unknown.',
  dispatched_identity_absent: 'Deletion dispatched. Sign-in identity absent.',
  dispatched_identity_present: 'Deletion dispatched. Sign-in identity still present.',
  dispatched_identity_unknown: 'Deletion dispatched. Sign-in status unknown.',
  completed_confirmed: 'Completion confirmed', completed_unverified: 'Completion unverified',
  subject_missing: 'Account reference missing', unrecognised: 'Unrecognised request state',
};
const guidance = {
  none: 'No further action indicated.',
  review_and_execute: 'Review the evidence before deciding whether to proceed.',
  resolve_hold_then_review: 'Resolve the hold before reviewing again.',
  confirm_result: 'Check the deletion result separately.',
  wait_then_refresh: 'Wait and refresh the queue.',
  hold_for_decision: 'Pause for an owner decision.',
  check_and_close: 'Check what was left open, then close the receipt.',
};
type Count = { meaning: string; value: number | null };
type Report = {
  requestId: string; generation: string; phase: keyof typeof phases; nextAction: keyof typeof guidance;
  attempts: { failed: number | null };
  receipt: { deleted: Record<string, Count>; tombstoned: Record<string, Count> };
  evidence: { identity: string; erasureBegan: boolean | null; mediaObjectsUnknown: number | null;
    identityVendor: { accepted: number; unknown: number; notPerformed: number } | null };
  reasons: string[]; notChecked: string[]; decisionNeeded: string | null;
};

function number(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error();
  return String(value);
}
const optional = (n: number | null) => n === null ? 'unknown' : number(n);
function count({ meaning, value }: Count) {
  if (meaning === 'unknown' && value === null) return 'unknown';
  if (value === null || (meaning !== 'total' && meaning !== 'at_least')) throw new Error();
  return (meaning === 'at_least' ? 'at least ' : '') + number(value);
}
function labels(values: string[]) {
  if (!Array.isArray(values) || !values.every(v => typeof v === 'string' && /^[a-z][a-z_-]{0,79}$/.test(v))) throw new Error();
  return values.map(v => v.replace(/[_-]/g, ' ')).join(', ');
}

// Keep only display text. Never copy through arbitrary response fields or error bodies.
function lines(r: Report) {
  const e = r.evidence, vendor = e.identityVendor, removed = r.receipt.deleted;
  if (typeof r.phase !== 'string' || !Object.prototype.hasOwnProperty.call(phases, r.phase)
    || typeof r.nextAction !== 'string' || !Object.prototype.hasOwnProperty.call(guidance, r.nextAction)
    || !['present', 'absent', 'unknown'].includes(e.identity) || ![null, true, false].includes(e.erasureBegan)
    || (r.decisionNeeded !== null && typeof r.decisionNeeded !== 'string')) throw new Error();
  const reasons = labels(r.reasons), unchecked = labels(r.notChecked);
  return [
    phases[r.phase], guidance[r.nextAction], r.decisionNeeded,
    reasons && 'Review flags · ' + reasons, unchecked && 'Records not checked · ' + unchecked,
    'Failed attempts · ' + optional(r.attempts.failed),
    'Erasure began · ' + (e.erasureBegan === null ? 'unknown' : e.erasureBegan ? 'yes' : 'no'),
    'Sign-in identity · ' + e.identity,
    'Posts deleted · ' + count(removed.posts),
    'Posts tombstoned · ' + count(r.receipt.tombstoned.posts),
    'Media assets deleted · ' + count(removed.media_assets),
    'Media events deleted · ' + count(removed.media_events),
    'Media objects with unknown outcome · ' + optional(e.mediaObjectsUnknown),
    vendor === null ? 'Identity provider outcomes · unknown' :
      'Identity provider requests · ' + number(vendor.accepted) + ' accepted, ' + number(vendor.unknown)
        + ' unknown, ' + number(vendor.notPerformed) + ' not performed',
  ].filter((line): line is string => !!line);
}

export type ReportResult = { state: 'ready'; lines: string[] } | { state: 'denied' | 'stale' | 'unavailable' };
export async function readDeletionReport(id: string, generation: string,
  session: { owner: MessagingOwnerRequest; isCurrent: () => boolean }): Promise<ReportResult> {
  try {
    const response = await fetchOwnedApi('/api/admin/deletion-requests/' + encodeURIComponent(id)
      + '/reconciliation?generation=' + encodeURIComponent(generation), session);
    if ([401, 403].includes(response.status)) return { state: 'denied' };
    if ([404, 409].includes(response.status)) return { state: 'stale' };
    if (!response.ok) return { state: 'unavailable' };
    const report: Report = await response.json();
    if (report.requestId !== id || report.generation !== generation) return { state: 'stale' };
    return { state: 'ready', lines: lines(report) };
  } catch {
    return { state: 'unavailable' };
  }
}
