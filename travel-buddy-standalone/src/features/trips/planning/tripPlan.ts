import { supabase, isSupabaseConfigured } from '../../../lib/supabase.ts';
import type { TripPlanItem, TripPlanCategory, TripPlanItemStatus, TripPlanSourceType, TripPlanLockType } from '../../../types/models.ts'; import type { TripPlanPrivacyScope } from './tripPlanPrivacy.ts'; import { inPlanOrder } from '../../../lib/planTime.ts'; import type { TripZones } from '../../../lib/bookingTime.ts';
import { freshToken as freshApiToken } from '../../../services/apiToken.ts';
import { fetchOwnedApi, type OwnedApiContext } from '../../../services/ownedApiRequest.ts'; import { TripPlanReadError } from '../shared/tripApi.ts'; import { PlanChangeError } from './planChangeError.ts'; import { tr } from '../../../i18n/index.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

async function authedFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  const token = await freshToken();
  return fetch(url, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
}

function planUrl(tripId: string, ...parts: string[]) {
  return `${apiBase()}/api/trips/${tripId}/plan${parts.length ? '/' + parts.join('/') : ''}`;
}

export interface CreatePlanItemPayload {
  title: string;
  category?: TripPlanCategory;
  status?: TripPlanItemStatus;
  sourceType?: TripPlanSourceType;
  sourceId?: string;
  dayDate?: string;
  startsAt?: string;
  endsAt?: string;
  locationName?: string;
  lat?: number | null;
  lng?: number | null;
  locationIsPrivate?: boolean;
  notes?: string;
  sortOrder?: number;
  lockType?: TripPlanLockType; /** §6.3 (census-trips TR116): omit to write none — the server then writes the create it always made. */ privacyScope?: TripPlanPrivacyScope; selectedMemberIds?: string[];
}

export interface UpdatePlanItemPayload {
  title?: string;
  category?: TripPlanCategory;
  status?: TripPlanItemStatus;
  dayDate?: string | null;
  startsAt?: string | null;
  endsAt?: string | null; /** The zone the form named for startsAt (PlanWhenPatch). */ readIn?: string | null;
  locationName?: string | null;
  lat?: number | null;
  lng?: number | null;
  locationIsPrivate?: boolean;
  notes?: string | null;
  sortOrder?: number;
  lockType?: TripPlanLockType; /** §6.3: the author sets any of the offered scopes; anyone else may only narrow (server, OD-1012-PRIV-5). */ privacyScope?: TripPlanPrivacyScope; selectedMemberIds?: string[];
}

export type PlanEditPermission = 'owner_only' | 'all_members' | 'specific_members';

export interface TripPlanResult {
  items: TripPlanItem[];
  canEdit: boolean; /** The server could not check everything that was shared with this person: something may be missing, or be shown only as "Private plan". */ incomplete?: boolean; /** By which the edit form says in which zone an hour is read; null when the server could not read them, absent from an older one. */ tripZones?: TripZones | null;
}

export async function fetchTripPlan(tripId: string): Promise<TripPlanResult> {
  if (!isSupabaseConfigured) return { items: [], canEdit: false };
  const res = await authedFetch(planUrl(tripId));
  if (!res.ok) throw new TripPlanReadError(res.status, await res.json().catch(() => null));
  const json = await res.json();
  return { items: inPlanOrder(json.items as TripPlanItem[]), canEdit: json.canEdit === true, tripZones: json.tripZones, ...(json.incomplete === true ? { incomplete: true } : {}) };
}

export interface TripPlanPermissionResult {
  planEditPermission: PlanEditPermission;
  planEditors: string[];
  canEdit: boolean;
  isOwner: boolean;
}

export async function fetchTripPlanPermission(tripId: string): Promise<TripPlanPermissionResult> {
  const res = await authedFetch(`${apiBase()}/api/trips/${tripId}/plan-permission`);
  if (!res.ok) throw new Error(`fetchTripPlanPermission ${res.status}`);
  return res.json();
}

export async function updateTripPlanPermission(
  tripId: string,
  planEditPermission: PlanEditPermission,
  planEditors?: string[],
): Promise<void> {
  const res = await authedFetch(`${apiBase()}/api/trips/${tripId}`, {
    method: 'PATCH',
    body: JSON.stringify({ planEditPermission, planEditors }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message ?? `updateTripPlanPermission ${res.status}`);
  }
}

export async function fetchTripPlanMap(tripId: string): Promise<TripPlanItem[]> {
  if (!isSupabaseConfigured) return [];
  const res = await authedFetch(planUrl(tripId, 'map'));
  if (!res.ok) throw new Error(`fetchTripPlanMap ${res.status}`);
  const json = await res.json();
  return json.items as TripPlanItem[];
}

export async function createPlanItem(
  tripId: string,
  payload: CreatePlanItemPayload,
  context?: OwnedApiContext,
): Promise<TripPlanItem> {
  const res = await fetchOwnedApi(`/api/trips/${encodeURIComponent(tripId)}/plan/items`, { ...context, method: 'POST', body: payload });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw planRefusal(res.status, err, 'createPlanItem');
  }
  const item = await res.json();
  if (!item || typeof item.id !== 'string' || !item.id) throw new Error(tr('tripPayments.couldntConfirmAddedStop'));
  return item;
}

export async function updatePlanItem(
  tripId: string,
  itemId: string,
  patch: UpdatePlanItemPayload,
): Promise<TripPlanItem> {
  const res = await authedFetch(planUrl(tripId, 'items', itemId), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new PlanChangeError('updatePlanItem', res.status, body);
  }
  return res.json();
}

export async function removePlanItem(tripId: string, itemId: string): Promise<void> {
  const res = await authedFetch(planUrl(tripId, 'items', itemId, 'remove'), {
    method: 'PATCH',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new PlanChangeError('removePlanItem', res.status, body);
  }
}

export async function deletePlanItem(tripId: string, itemId: string): Promise<void> {
  const res = await authedFetch(planUrl(tripId, 'items', itemId), {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 204) {
    const body = await res.json().catch(() => null);
    throw new PlanChangeError('deletePlanItem', res.status, body);
  }
}

export async function reorderPlanItem(
  tripId: string,
  itemId: string,
  sortOrder: number,
): Promise<void> {
  const res = await authedFetch(planUrl(tripId, 'items', itemId, 'reorder'), {
    method: 'POST',
    body: JSON.stringify({ sortOrder }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message ?? `reorderPlanItem ${res.status}`);
  }
}

/**
 * Persist a whole-day re-ordering in one owner-only write — the Trips path
 * Optimize Today (§11) acceptance goes through. `orderedItemIds` are existing
 * plan-item ids in the accepted order; the server reassigns their sort_order
 * slots (see POST /trips/:tripId/plan/reorder). Throws on any non-2xx so the
 * caller never treats an accepted proposal as saved unless it truly was.
 */
export async function reorderPlanItems(
  tripId: string,
  orderedItemIds: string[],
): Promise<void> {
  const res = await authedFetch(planUrl(tripId, 'reorder'), {
    method: 'POST',
    body: JSON.stringify({ orderedItemIds }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message ?? `reorderPlanItems ${res.status}`);
  }
}

// ── Editable trips ─────────────────────────────────────────────────────────────

export interface EditableTripRow {
  id: string;
  title: string;
  destinationCity: string;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  coverUrl: string | null;
}

export async function fetchPlanEditableTrips(context?: OwnedApiContext): Promise<EditableTripRow[]> {
  if (!isSupabaseConfigured) throw new Error(tr('tripPayments.tripsAreUnavailable'));
  const res = await fetchOwnedApi('/api/me/plan-editable-trips', context);
  // "You have no trips you can add this to" is a permission claim. A request
  // that failed has not established it.
  if (!res.ok) throw new Error(tr('tripPayments.couldNotReadEditableTripsHttp', { status: res.status }));
  const json = await res.json().catch(() => null);
  if (!json || !Array.isArray(json.trips)) throw new Error(tr('tripPayments.couldNotReadEditableTrips'));
  return json.trips as EditableTripRow[];
}

export async function addMeetupToPlan(
  meetupId: string,
  tripId: string,
  opts: { lockType?: TripPlanLockType } = {},
): Promise<TripPlanItem> {
  const res = await authedFetch(`${apiBase()}/api/meetups/${meetupId}/add-to-trip-plan`, {
    method: 'POST',
    body: JSON.stringify({ tripId, ...opts }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw planRefusal(res.status, err, 'addMeetupToPlan');
  }
  return res.json();
}

export async function addPlaceToPlan(
  placeId: string,
  tripId: string,
  opts: { dayDate?: string; startsAt?: string; lockType?: TripPlanLockType } = {},
): Promise<TripPlanItem> {
  const res = await authedFetch(`${apiBase()}/api/places/${placeId}/add-to-trip-plan`, {
    method: 'POST',
    body: JSON.stringify({ tripId, ...opts }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw planRefusal(res.status, err, 'addPlaceToPlan');
  }
  return res.json();
}

/** A timeline move needs confirmed positions, including for stops with equal initial slots. */
export async function reorderTimelineStops(tripId: string, orderedItemIds: string[]): Promise<number[]> {
  const res = await authedFetch(planUrl(tripId, 'reorder'), {
    method: 'POST',
    body: JSON.stringify({ orderedItemIds, timeline: true }),
  });
  if (!res.ok) throw new Error('Timeline order was not confirmed'); // i18n-ignore: TimelineView says it in its own words
  const { status, order, slots } = await res.json();
  if (status !== 'reordered' || !Array.isArray(order) || !Array.isArray(slots) ||
      order.length !== orderedItemIds.length || slots.length !== order.length ||
      orderedItemIds.some((id, i) => order[i] !== id || !Number.isSafeInteger(slots[i]) ||
        (i > 0 && slots[i] <= slots[i - 1]))) throw new Error('Unexpected timeline order'); // i18n-ignore: the same
  return slots;
}

/** A write the server refused. Decide by `status` and `code`: the message is for the reader, in the reader's language. */
function planRefusal(status: number, body: { error?: unknown; message?: string }, call: string): Error & { status: number; code?: string } {
  return Object.assign(new Error(body.message ?? `${call} ${status}`), { status, ...(typeof body.error === 'string' ? { code: body.error } : {}) });
}
