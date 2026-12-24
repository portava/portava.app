/**
 * Pure helpers for meetup invite-more and the meetup invites inbox (PLAT-F31).
 *
 * POST /api/meetups/:id/invites (artifacts/api-server/src/routes/meetups.ts)
 * accepts only in-scope invitees — trip members for a trip meetup, circle
 * members for a circle meetup, mutual friends otherwise — and answers with
 * { invited, skipped, ineligible, ageIneligible }. The organiser is told each
 * outcome, so nobody who was not invited is counted as invited.
 */

export interface InviteResultLike {
  invited?: string[] | null;
  skipped?: string[] | null;
  ineligible?: string[] | null;
  ageIneligible?: string[] | null;
}

export function summarizeInviteResult(r: InviteResultLike): string {
  const n = (a?: string[] | null) => (Array.isArray(a) ? a.length : 0);
  const parts: string[] = [];
  parts.push(n(r.invited) > 0 ? tr('meetups.invited', { count: n(r.invited) }) : tr('meetups.nobodyNewWasInvited'));
  if (n(r.skipped) > 0) parts.push(tr('meetups.alreadyInvited', { count: n(r.skipped) }));
  if (n(r.ineligible) > 0) parts.push(tr('meetups.cantInvitedMeetup', { count: n(r.ineligible) }));
  if (n(r.ageIneligible) > 0) parts.push(tr('meetups.outsideTheAgeLimit', { count: n(r.ageIneligible) }));
  return dotted(...parts);
}

export type InviteCandidateSource = 'trip' | 'circle' | 'friends';

export function inviteCandidateSource(m: { tripId: string | null; circleOwnerId: string | null }): InviteCandidateSource {
  if (m.tripId) return 'trip';
  if (m.circleOwnerId) return 'circle';
  return 'friends';
}

/** The server lets only the person who manages the meetup invite, and never to a cancelled meetup. */
export function canInviteMore(m: { isCreator: boolean; canManage?: boolean; status: string }): boolean {
  return canManageMeetup(m) && m.status !== 'cancelled';
}

/**
 * GET /api/me/meetup-invites returns pending invites (kind 'invite') and, for
 * invites already answered going/maybe, a notice once the time is confirmed
 * (kind 'confirmation'). The inbox shows them as two lists.
 */
export function splitMeetupInbox<T extends { kind: 'invite' | 'confirmation' }>(
  invites: T[],
): { pending: T[]; confirmations: T[] } {
  return {
    pending: invites.filter((i) => i.kind === 'invite'),
    confirmations: invites.filter((i) => i.kind === 'confirmation'),
  };
}

/** Who sees the controls that change a meetup. The server decides; one that does not say yet means the creator. */
export function canManageMeetup(m: { isCreator: boolean; canManage?: boolean }): boolean {
  return m.canManage ?? m.isCreator;
}

/** Who may call it off: whoever manages it, and a creator who may no longer change it but may still cancel their own. */
export function canCancelMeetup(m: { isCreator: boolean; canManage?: boolean; canCancel?: boolean }): boolean {
  return m.canCancel ?? canManageMeetup(m);
}

/**
 * What to tell somebody whose new meetup did not reach everyone they chose; null when it did. The person is named, never
 * why: the server's lists tell being off the trip, no longer a friend (perhaps a block) and an age limit apart, and none
 * of that is the creator's to learn. `inviteErrors` means a check or the save failed, and then nobody was invited.
 */
export function notInvitedNotice(
  r: { inviteErrors?: string[] | null; ineligible?: string[] | null; ageIneligible?: string[] | null },
  nameOf: (id: string) => string | null | undefined,
): string | null {
  if (r.inviteErrors?.length) return tr('meetups.yourMeetupCreatedButNoInvitationSent');
  const ids = [...new Set([...(r.ineligible ?? []), ...(r.ageIneligible ?? [])])];
  if (ids.length === 0) return null;
  const names = ids.map(nameOf).filter((n): n is string => Boolean(n));
  const unnamed = ids.length - names.length;
  if (unnamed > 0) names.push(names.length === 0 ? tr('meetups.ofPeopleChose', { count: unnamed }) : tr('meetups.otherPeople', { count: unnamed }));
  const listed = formatList(names.map(isolate));
  return tr('meetups.yourMeetupCreatedButCouldNotInvited', { listed });
}

import { formatList, isolate, tr } from '../i18n/index.ts'; import { dotted } from './inLine.ts';
