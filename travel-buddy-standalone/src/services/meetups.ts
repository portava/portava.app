/**
 * Meetups service — typed wrappers over /api/meetups/*.
 *
 * PRIVACY: No lat/lng on meetups. Location is text-only (location_name).
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { newClientEventId } from './clientEventId.ts';
import { mayHaveRun } from './mayHaveRun.ts'; import { tr } from '../i18n/index.ts'; import { failedRequestText } from '../lib/failedRequestText.ts';

export type MeetupStatus    = 'draft' | 'active' | 'confirmed' | 'cancelled';
export type MeetupVisibility = 'invitees' | 'trip' | 'circle' | 'friends';
export type TimeBlock        = 'morning' | 'afternoon' | 'evening' | 'late';
export type RsvpStatus       = 'pending' | 'going' | 'maybe' | 'declined' | 'cancelled';
export type VoteValue        = 'yes' | 'maybe' | 'no';
export type QuickStatus      = 'free_now' | 'free_tonight' | 'busy' | 'open_to_plans';

export interface MeetupSummary {
  id: string;
  creatorId: string;
  title: string;
  description: string | null;
  /** Positioned @mention spans for the description field (type: 'user' only). */
  descriptionTags?: Array<{ type: 'user'; id: string; matchToken: string; startChar: number; endChar: number; isBlocked?: boolean; isDeleted?: boolean }>;
  /** Positioned #hashtag spans for the description field. */
  descriptionHashtags?: Array<{ slug: string; hashtagId: string; startChar: number; endChar: number }>;
  locationName: string | null;
  approximateDate: string | null;
  timeBlock: TimeBlock | null;
  startsAt: string | null;
  endsAt: string | null;
  status: MeetupStatus;
  tripId: string | null;
  circleOwnerId: string | null;
  visibility: MeetupVisibility;
  chatThreadId: string | null;
  chatMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimeOptionVotes { yes: number; maybe: number; no: number; myVote: VoteValue | null; }

export interface MeetupTimeOption {
  id: string;
  proposedDate: string;
  proposedTime: string | null;
  timeBlock: TimeBlock | null;
  label: string | null;
  confirmed: boolean;
  votes: TimeOptionVotes;
}

export interface MeetupCounts { going: number; maybe: number; declined: number; pending: number; }

export interface MeetupCreator {
  id: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface AttendeePreview {
  id: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface MeetupAgeLimit {
  ageLimitEnabled: boolean;
  minAge: number | null;
  maxAge: number | null;
  /** Formatted label e.g. "Ages 21+", "Ages 18–30", "Under 35" */
  ageLimitLabel: string | null;
}

export interface MeetupDetail extends MeetupSummary, MeetupAgeLimit {
  counts: MeetupCounts;
  myRsvp: RsvpStatus | null;
  isCreator: boolean; /** The creator, or the trip's organizer once the creator has left the trip. Absent from an older server. */ canManage?: boolean; /** Also a creator who may only cancel their own meetup. */ canCancel?: boolean;
  timeOptions: MeetupTimeOption[];
  creator: MeetupCreator | null;
  goingAttendees: AttendeePreview[];
  totalGoing: number;
}

export interface MeetupInvite {
  inviteId: string;
  meetupId: string;
  status: RsvpStatus;
  invitedAt: string;
  /** 'invite' = pending invite; 'confirmation' = accepted invite whose meetup is now confirmed */
  kind: 'invite' | 'confirmation';
  meetup: {
    id: string;
    title: string;
    locationName: string | null;
    approximateDate: string | null;
    timeBlock: TimeBlock | null;
    startsAt: string | null;
    status: MeetupStatus;
  } | null;
  creator: { id: string; handle: string | null; name: string | null; avatarUrl: string | null; } | null;
}

export interface MeetupListItem extends MeetupSummary {
  isCreator: boolean; /** The creator, or the trip's organizer once the creator has left the trip. Absent from an older server. */ canManage?: boolean;
  myRsvp: RsvpStatus | null;
  counts: MeetupCounts;
}

export interface MeetupResult<T = null> {
  ok: boolean;
  data: T | null;
  message?: string; // absent when the server gave no words: the screen has its own for what failed
  /** The server's own word for a refusal; NO_ANSWER when nothing says what became of the request, so it may have been carried out. */
  reason?: string; /** The server says that there is no such meetup for this person. */ missing?: true;
}

export const NO_ANSWER = 'no_answer';

function apiBase(): string { return process.env.EXPO_PUBLIC_API_BASE_URL ?? ''; }

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

async function apiCall<T>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  body?: Record<string, unknown>,
): Promise<MeetupResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: true, data: null };
  const token = await freshToken();
  if (!token) return { ok: false, data: null, message: tr('meetups.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      return { ok: false, data: null, message: b?.message, reason: mayHaveRun(res.status, b?.error) ? NO_ANSWER : b?.reason, ...(b?.error === 'not_found' ? { missing: true } : {}) };
    }
    if (res.status === 204) return { ok: true, data: null };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, data: null, message: failedRequestText(e), reason: NO_ANSWER };
  }
}

// ── CRUD ──────────────────────────────────────────────────────────────────────

interface NewMeetup {
  title: string;
  description?: string;
  locationName?: string;
  approximateDate?: string;
  timeBlock?: TimeBlock;
  startsAt?: string;
  tripId?: string;
  circleOwnerId?: string;
  visibility?: MeetupVisibility;
  inviteeIds?: string[];
  ageLimitEnabled?: boolean;
  minAge?: number;
  maxAge?: number;
}

type CreatedMeetup = MeetupSummary & {
  inviteErrors?: string[];
  /** Chosen people who got no invitation. Absent from an older server. */
  ineligible?: string[];
  ageIneligible?: string[];
  /** This request had made the meetup before. Absent from an older server, which makes a second one. */
  replayed?: true;
};

/**
 * The id under which a meetup was asked for, until the server says that it exists.
 * The same meetup asked for again within this time goes under the same id, and the
 * server answers the one it has made already.
 */
const asked = new Map<string, { clientId: string; at: number; /** A request under this id got no answer, so the meetup may exist. */ unknown?: true }>();
const SAME_ATTEMPT_MS = 10 * 60_000;

/** `spot` tells two meetups apart whose words are the same, such as two dropped pins. It is not sent. */
export async function createMeetup(params: NewMeetup, spot?: string): Promise<MeetupResult<CreatedMeetup>> {
  const key = JSON.stringify([params, spot]);
  const before = asked.get(key);
  const attempt = before && Date.now() - before.at < SAME_ATTEMPT_MS ? before : { clientId: newClientEventId(), at: 0 };
  const { clientId } = attempt;
  attempt.at = Date.now();
  asked.set(key, attempt);
  const res = await apiCall<CreatedMeetup>('/api/meetups', 'POST', { ...params, clientId });
  if (!res.ok) {
    if (res.reason === NO_ANSWER) attempt.unknown = true;
    return attempt.unknown ? { ...res, reason: NO_ANSWER } : res; // a refusal now says nothing about the request before it
  }
  if (asked.get(key) === attempt) asked.delete(key);
  // Made by the first request, seen and cancelled since: who asks again wants a new one.
  return res.data?.replayed && res.data.status === 'cancelled' ? createMeetup(params, spot) : res;
}

export async function getMyMeetups(
  filter?: 'upcoming' | 'past' | 'all',
): Promise<MeetupResult<{ meetups: MeetupListItem[] }>> {
  const qs = filter ? `?filter=${filter}` : '';
  return apiCall(`/api/me/meetups${qs}`, 'GET');
}

export async function getMeetup(meetupId: string): Promise<MeetupResult<MeetupDetail>> {
  return apiCall(`/api/meetups/${meetupId}`, 'GET');
}

export async function updateMeetup(
  meetupId: string,
  patch: Partial<{
    title: string;
    description: string | null;
    locationName: string | null;
    approximateDate: string | null;
    timeBlock: TimeBlock | null;
    startsAt: string | null;
    status: MeetupStatus;
    ageLimitEnabled: boolean;
    minAge: number;
    maxAge: number;
  }>,
): Promise<MeetupResult<MeetupSummary>> {
  return apiCall(`/api/meetups/${meetupId}`, 'PATCH', patch as Record<string, unknown>);
}

export async function cancelMeetup(meetupId: string): Promise<MeetupResult<{ status: string; meetupId: string }>> {
  return apiCall(`/api/meetups/${meetupId}`, 'DELETE');
}

// ── Invites ───────────────────────────────────────────────────────────────────

export async function inviteToMeetup(
  meetupId: string,
  userIds: string[],
): Promise<MeetupResult<{ invited: string[]; skipped: string[] }>> {
  return apiCall(`/api/meetups/${meetupId}/invites`, 'POST', { userIds });
}

export async function getMyMeetupInvites(): Promise<MeetupResult<{ invites: MeetupInvite[] }>> {
  return apiCall('/api/me/meetup-invites', 'GET');
}

// ── RSVP ─────────────────────────────────────────────────────────────────────

export async function rsvpMeetup(
  meetupId: string,
  status: 'going' | 'maybe' | 'declined',
): Promise<MeetupResult<{ status: RsvpStatus; meetupId: string; counts: MeetupCounts }>> {
  return apiCall(`/api/meetups/${meetupId}/rsvp`, 'POST', { status });
}

// ── Time poll ─────────────────────────────────────────────────────────────────

export async function addTimeOption(
  meetupId: string,
  params: { proposedDate: string; proposedTime?: string; timeBlock?: TimeBlock; label?: string },
): Promise<MeetupResult<MeetupTimeOption>> {
  return apiCall(`/api/meetups/${meetupId}/time-options`, 'POST', params as Record<string, unknown>);
}

export async function voteTimeOption(
  meetupId: string,
  optionId: string,
  vote: VoteValue,
): Promise<MeetupResult<{ optionId: string; votes: TimeOptionVotes }>> {
  return apiCall(`/api/meetups/${meetupId}/time-options/${optionId}/vote`, 'POST', { vote });
}

export async function confirmTime(
  meetupId: string,
  optionId: string,
): Promise<MeetupResult<{ startsAt: string; status: string; meetupId: string }>> {
  return apiCall(`/api/meetups/${meetupId}/confirm-time`, 'POST', { optionId });
}

// ── Frequent invitees ─────────────────────────────────────────────────────────

export interface FrequentInvitee {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  count: number;
}

export async function getFrequentInvitees(): Promise<MeetupResult<{ invitees: FrequentInvitee[] }>> {
  return apiCall('/api/me/frequent-invitees', 'GET');
}

// ── Trip plan ─────────────────────────────────────────────────────────────────

export async function addMeetupToTripPlan(
  meetupId: string,
  tripId: string,
  opts: { lockType?: 'fixed' | 'flexible' | 'optional' } = {},
): Promise<MeetupResult<{ planItemId?: string; tripId: string; meetupId: string; idempotent?: boolean }>> {
  return apiCall(`/api/meetups/${meetupId}/add-to-trip-plan`, 'POST', { tripId, ...opts });
}
