/**
 * §6.3 on the client — who can see a plan (census-trips TR116).
 *
 * WHAT WAS TRUE BEFORE THIS FILE
 * ==============================
 * `trip_plan_items.privacy_scope` has §6.3's six values (2770), the plan
 * routes take an optional `privacyScope` on create and on patch
 * (routes/trips.ts), every plan reader enforces it through one rule
 * (privateAnchorAccess.ts), and GET /trips/:tripId/plan serves it on every
 * item. The app never wrote or read it: a traveller could not see who a plan
 * was visible to, nor change it. This file is the client half — the
 * vocabulary, the reader, the writer — and TripPlanPrivacyCard is its surface.
 *
 * THE READ HAS THREE ANSWERS, NOT TWO
 * ===================================
 * The server sends `privacyScope: null` when the column was NOT READ (a
 * database without 2770). That is not `crew`: `readPrivacyScope` returns null
 * for it and for any value outside the six, and the card says "not known"
 * rather than guessing an audience nobody looked up.
 *
 * WHAT IS OFFERED, AND WHY NOT ALL SIX
 * ====================================
 * Every one of the six is READ and named. Three are offered to SET:
 *   private  the author alone — enforced by every reader.
 *   crew     the trip's accepted crew.
 *   public   anyone who can see the trip's public plan.
 * Not offered:
 *   selected_participants  needs the author's own selection of people, which
 *                          this surface does not collect, and the server
 *                          refuses it (422) until 3727's selection store exists.
 *   friends_nearby         unmodelled beyond the crew (§90.5): offering it would
 *                          promise an audience no reader enforces.
 *   trip                   admits exactly the crew on every reader today, so
 *                          offering it beside `crew` would show a difference
 *                          that does not exist.
 *
 * THE ONLY WRITE IS THE PLAN ROUTE
 * ================================
 * PATCH /trips/:tripId/plan/items/:itemId with `{ privacyScope }`. The server
 * derives `visibility` from the scope and applies the owner's narrow-only rule
 * (OD-1012-PRIV-5) for anyone who is not the author; a refusal comes back by
 * name and is shown, never swallowed. A 5xx, or no reply within the time limit,
 * is `unavailable`: the scope may have been stored, and only a later read tells.
 *
 * TWO CHOICES CAN ARRIVE IN THE WRONG ORDER
 * =========================================
 * A choice names the `updatedAt` its plan had when it was made. The server
 * refuses it when the plan was changed since then (isOvertaken), so an older
 * choice that is still on its way cannot replace a later one. A server that
 * looked at this says so (`ordered`); an older one ignores the field.
 */
import { readTripJson, sendTripWrite, TripPlanReadError, type ApiRead } from '../shared/tripApi.ts'; import type { TripPlanResult } from './tripPlan.ts'; import { answerWithin } from '../../../lib/answerWithin.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts'; import { failedRequestText } from '../../../lib/failedRequestText.ts';

/** §6.3's six, in 2770's order — the server's TRIP_PLAN_PRIVACY_SCOPES, character for character. */
export const TRIP_PLAN_PRIVACY_SCOPES = ['private', 'selected_participants', 'crew', 'friends_nearby', 'trip', 'public'] as const;
export type TripPlanPrivacyScope = (typeof TRIP_PLAN_PRIVACY_SCOPES)[number];

/** The scopes this app lets a traveller choose. See the header for the three it does not. */
export const OFFERED_PRIVACY_SCOPES = ['private', 'crew', 'public'] as const satisfies readonly TripPlanPrivacyScope[];

export const PRIVACY_SCOPE_LABEL: Record<TripPlanPrivacyScope, string> = {
  private: tr('tripPayments.onlyMe'),
  selected_participants: tr('tripPayments.peopleIChose'),
  crew: tr('tripPayments.tripCrew'),
  friends_nearby: tr('tripPayments.friendsNearby'),
  trip: tr('tripPayments.everyoneOnTheTrip'),
  public: tr('common.public'),
};

export function isTripPlanPrivacyScope(value: unknown): value is TripPlanPrivacyScope {
  return typeof value === 'string' && (TRIP_PLAN_PRIVACY_SCOPES as readonly string[]).includes(value);
}

/** An item's §6.3 scope as the server served it, or null: NOT READ, never a default. */
export function readPrivacyScope(item: unknown): TripPlanPrivacyScope | null {
  if (!item || typeof item !== 'object' || !('privacyScope' in item)) return null;
  const v = (item as { privacyScope?: unknown }).privacyScope;
  return isTripPlanPrivacyScope(v) ? v : null;
}

export interface OwnPlanItem {
  id: string;
  title: string;
  scope: TripPlanPrivacyScope | null;
  /** When the plan was last changed, as the server wrote it; it goes back unread with a new choice. */
  updatedAt?: string;
}

function readUpdatedAt(item: unknown): { updatedAt?: string } {
  const at = field(item, 'updatedAt');
  return typeof at === 'string' && at ? { updatedAt: at } : {};
}

function field(item: unknown, key: string): unknown {
  return item && typeof item === 'object' && key in item ? (item as Record<string, unknown>)[key] : undefined;
}

/**
 * The plans on this trip the VIEWER added, with their scope. Only the author's
 * own: anyone else may only narrow a plan's audience, and this surface does not
 * offer that.
 */
export async function readOwnPlanScopes(tripId: string, viewerId: string, loadPlans?: SharedPlanRead): Promise<ApiRead<OwnPlanItem[]>> {
  const r = loadPlans ? await readSharedPlan(loadPlans, tripId) : await readTripJson<{ items: unknown[] }>(
    `/api/trips/${tripId}/plan`,
    (b) => Boolean(b) && typeof b === 'object' && Array.isArray((b as { items?: unknown }).items),
  );
  if (r.state !== 'ok') return r;
  const out: OwnPlanItem[] = [];
  for (const item of r.data.items) {
    const id = field(item, 'id');
    if (typeof id !== 'string' || field(item, 'creatorId') !== viewerId) continue;
    const title = field(item, 'title');
    out.push({ id, title: typeof title === 'string' ? title : '', scope: readPrivacyScope(item), ...readUpdatedAt(item) });
  }
  return { state: 'ok', data: out };
}

export type ScopeWrite =
  | { state: 'saved'; scope: TripPlanPrivacyScope | null; updatedAt?: string; /** The server refuses any earlier choice that comes after this one. */ ordered?: true }
  | { state: 'refused'; status: number; reason: string; detail: string }
  | { state: 'unavailable'; detail: string; /** We stopped waiting: the server may still be working on it. */ timedOut?: true };

/** The server did not save this choice, because the plan was changed after the person last saw it. */
export function isOvertaken(w: ScopeWrite): boolean {
  return w.state === 'refused' && w.reason === 'TRIP_PLAN_VERSION_CONFLICT';
}

/** Set one plan's scope. `saved.scope` is what the SERVER answered, read the same way as the list. `seenAt`: the plan's `updatedAt` that the choice was made on. */
export async function setPlanItemPrivacyScope(tripId: string, itemId: string, scope: string, seenAt?: string): Promise<ScopeWrite> {
  if (!isTripPlanPrivacyScope(scope)) {
    return { state: 'refused', status: 0, reason: 'LOCAL_INVALID', detail: tr('tripPayments.pickOneOfferedOptions') };
  }
  const w = await answerWithin(
    SCOPE_WRITE_LIMIT_MS,
    (signal) => sendTripWrite<unknown>('PATCH', `/api/trips/${tripId}/plan/items/${itemId}`, { privacyScope: scope, ...(seenAt ? { expectedUpdatedAt: seenAt } : {}) }, { signal }),
    { state: 'unavailable' as const, detail: tr('tripPayments.noReplyReceived'), timedOut: true as const },
  );
  if (w.state === 'done') {
    return { state: 'saved', scope: readPrivacyScope(w.data), ...readUpdatedAt(w.data), ...(field(w.data, 'expectedUpdatedAtChecked') === true ? { ordered: true as const } : {}) };
  }
  // Without a request nothing can have changed, so there is nothing to look for either.
  if (w.state === 'unavailable' && 'sent' in w) return { state: 'refused', status: 0, reason: 'NOT_SENT', detail: w.detail === tr('itinerary.notSignedIn') ? tr('tripPayments.nothingWasSentNotSignedIn') : tr('tripPayments.nothingWasSent') }; // the words sendTripWrite gives
  return { ...w, detail: errorCopy(w.detail, w.state === 'refused' ? tr('tripLive.tripDidNotAcceptIt') : tr('tripPayments.theServerGaveNoUsableAnswer'), tr('tripPayments.noReplyReceived')) };
}

/** How long the scope write may take. A request can stay open without an answer, and nothing else ends it. */
export const SCOPE_WRITE_LIMIT_MS = 15_000;

/** The plan read a screen's cards share, so `/plan` is asked for once. */
export type SharedPlanRead = (tripId: string) => Promise<TripPlanResult>;

async function readSharedPlan(loadPlans: SharedPlanRead, tripId: string): Promise<ApiRead<{ items: unknown[] }>> {
  try {
    const { items } = await loadPlans(tripId);
    // A body without the list is a failed read, not a trip with no plans.
    if (!Array.isArray(items)) return { state: 'unavailable', detail: tr('tripPayments.unreadableResponse') };
    return { state: 'ok', data: { items } };
  } catch (e: unknown) {
    if (e instanceof TripPlanReadError) return { state: 'unavailable', detail: e.detail, status: e.status };
    return { state: 'unavailable', detail: failedRequestText(e) };
  }
}

/** Does search give this trip, and the names of its plans, to strangers? The server's rule: public, shown in Discover, and not a draft, over or called off. */
export function foundInSearch(trip: { visibility?: string | null; showInDiscovery?: boolean | null } | null | undefined, status: string | null | undefined): boolean {
  return trip?.visibility === 'public' && trip.showInDiscovery === true && ['planning', 'upcoming', 'active'].includes(status ?? '');
}
