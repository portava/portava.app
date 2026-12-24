import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { messagingOwnerToken, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { sendSharedReference, type SharedCardSend } from '../sharing/sendSharedCard.ts'; import type { ShareAttempts } from '../sharing/shareAttempts.ts'; import { tr } from '../../../i18n/index.ts';

export interface PortavaTripIntent {
  readonly generation: number;
  readonly threadId: string;
  readonly owner: MessagingOwnerRequest;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export interface OwnedTripChoice { id: string; title: string }
type Failure = { ok: false; reason: 'stale' | 'unavailable'; message: string };
export type TripChoicesResult = { ok: true; trips: OwnedTripChoice[] } | Failure;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE: Failure = { ok: false, reason: 'stale', message: tr('telegraph.thisSharingSessionChangedClosePicker') };
const UNAVAILABLE: Failure = { ok: false, reason: 'unavailable', message: tr('telegraph.yourTripsCouldNotLoadedPleaseTry') };

function current(intent: PortavaTripIntent): boolean {
  return !intent.signal.aborted && intent.owner.isCurrent() && intent.isCurrent();
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function request(intent: PortavaTripIntent, path: string): Promise<{ response: Response; data: unknown } | Failure> {
  if (!current(intent)) return STALE;
  const base = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/$/, '');
  if (!isSupabaseConfigured || !base) return UNAVAILABLE;
  try {
    const token = await messagingOwnerToken(intent.owner);
    if (!token || !current(intent)) return STALE;
    const response = await fetch(`${base}${path}`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
      signal: intent.signal,
    });
    if (!current(intent)) return STALE;
    const data: unknown = await response.json();
    if (!current(intent)) return STALE;
    return { response, data };
  } catch {
    return !current(intent) ? STALE : UNAVAILABLE;
  }
}

export async function loadOwnedTripChoices(intent: PortavaTripIntent): Promise<TripChoicesResult> {
  const result = await request(intent, '/api/trips/me');
  if ('ok' in result) return result;
  if (!result.response.ok || !record(result.data) || !Array.isArray(result.data.trips)) return UNAVAILABLE;
  const trips = new Map<string, OwnedTripChoice>();
  for (const row of result.data.trips) {
    if (!record(row) || typeof row.ownerId !== 'string') return UNAVAILABLE;
    if (row.ownerId !== intent.owner.ownerId) continue;
    if (typeof row.id !== 'string' || !UUID.test(row.id) || typeof row.title !== 'string') return UNAVAILABLE;
    trips.set(row.id, { id: row.id, title: row.title.trim() || tr('telegraph.untitledTrip') });
  }
  return { ok: true, trips: [...trips.values()] };
}

/**
 * The trip as a typed reference, through the same client as every other share:
 * a repetition carries the id of the first try. Closing the picker does not stop
 * a confirmed share; only the end of the login does. `attempts` belongs to the open chat.
 */
export async function shareOwnedTripReference(intent: PortavaTripIntent, tripId: string, attempts: ShareAttempts): Promise<SharedCardSend> {
  if (!current(intent)) return { state: 'ended' };
  if (!UUID.test(intent.threadId) || !UUID.test(tripId)) return { state: 'refused', title: tr('telegraph.couldNotSend'), message: tr('telegraph.thisTripCouldNotShared') };
  const attempt = attempts.of(intent.threadId, 'TRIP', tripId, null);
  // The picker was closed and opened again while the first request was on its way.
  if (attempt.sending) return { state: 'refused', title: tr('telegraph.stillSending'), message: tr('telegraph.thisTripAlreadyWayLookChatMoment') };
  attempt.sending = true;
  try {
    return await sendSharedReference(intent.threadId, { objectType: 'TRIP', objectId: tripId }, null, attempts);
  } finally {
    attempt.sending = false;
  }
}
