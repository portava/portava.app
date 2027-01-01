/**
 * useRankOutcome — fire-and-forget outcome reporting for the Portava learning loop.
 *
 * Sends tap/save/join/rsvp/trip_add outcomes to POST /api/rank-events/outcome so
 * that the rank_events table accumulates the full impression → outcome funnel
 * needed to fit v2 weights (spec §7).
 *
 * Design constraints:
 * - All calls are fire-and-forget: errors are swallowed, UI is never blocked.
 * - Duplicate outcomes for the same item in the same session are deduplicated
 *   client-side so a double-tap doesn't create two rows.
 * - Can be called from outside a React component via `fireRankOutcome`.
 */

import { useCallback, useMemo } from 'react';
import { discoveryViewKey, livePulseViewKey, isLivePulseSession, pendingFor } from '../services/pendingVisibleEvidence.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken } from '../services/messagingOwnerRequest.ts';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts';
import { currentDiscoveryScope, invalidateDiscoveryCaches } from '../services/discoveryViewerScope.ts'; import { forgetStoredMap } from '../services/forgetStoredMap.ts';
import { newClientEventId } from '../services/discoveryDwell.ts';  // census-discovery §63 (DV-37): the outcome's idempotency key
/**
 * Feed surfaces that write rank_events rows we can report outcomes against.
 *
 * Must stay a subset of SURFACE_VALUES in the API's src/routes/rankEvents.ts —
 * that zod enum 400s anything it does not recognise, so a value added here
 * before the server accepts it silently loses every outcome.
 *
 * 'live_pulse' is the Live Pulse rail (GET /api/pulse/live). It is deliberately
 * NOT 'pulse': Live Pulse items are assembled by urgency rather than ranked, but
 * are keyed by the same canonical entity ids as the ranked /pulse feed. Sharing
 * a surface put both in one key space, and the outcome lookup — most recent
 * (user_id, item_id, surface, outcome='impression') wins — let a Live Pulse
 * serve row steal outcomes belonging to genuine ranked impressions. A separate
 * surface is a separate key space, so the collision cannot happen at all.
 */
type Surface = 'pulse' | 'discovery' | 'events' | 'live_pulse';
/**
 * Must stay a subset of OUTCOME_VALUES in the API's src/routes/rankEvents.ts,
 * for the same reason `Surface` must: that zod enum 400s anything it does not
 * recognise, so a value added here first loses every outcome silently.
 *
 * 'trip_add' is the itinerary-commitment rung (migration 2894). It sits ABOVE
 * save and BELOW attended on the server's ladder, and its upgradable set is
 * (impression, tap, save) only — a trip add does not subsume a join or an rsvp,
 * which are commitments made to somebody else. It is reported by
 * PlanPickerController when an add to a trip SUCCEEDS, never when the picker is
 * merely opened: an open is an intention, and the funnel records the act.
 */
type Outcome = 'tap' | 'save' | 'join' | 'rsvp' | 'attended' | 'trip_add';

/**
 * The NEGATIVE outcome, admitted to `rank_events.outcome` by migration 2297 and
 * accepted by `POST /api/rank-events/outcome` against `surface: 'discovery'`.
 *
 * Kept OUT of `Outcome` deliberately, because it is not a funnel rung and must
 * not be reportable through the fire-and-forget `report` path above. The server
 * models the same distinction: `upgradableOutcomesFor('dismiss')` returns
 * `['impression']` alone, so a dismiss may only be recorded against a row still
 * at impression, it is terminal, and no later tap or save can overwrite it.
 *
 * It also cannot be fire-and-forget, and that is the real reason for a separate
 * type rather than a tidier union. A dismiss is the one outcome whose SUCCESS
 * the interface promises something about: the card goes away and stays away. If
 * the POST failed and the card vanished anyway, the person was told something
 * untrue and will meet the place again on the next refresh with no explanation
 * — the control would be decorative, and worse than absent, because it also
 * teaches them their input is ignored. So `reportDismiss` is awaited and
 * answers.
 */
type NegativeOutcome = 'dismiss';

/**
 * The surface an impression was WRITTEN under — the value a component must be
 * handed by whoever served the item, never the screen the user is looking at.
 * Exported so shared components (PlaceCard, PlaceDetailSheet) can take it as a
 * prop and stay silent when they are rendered somewhere that served nothing.
 */
export type RankSurface = Surface;

const API_BASE = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

/**
 * `rank_events.recommendation_id`'s shape (migration 2891's CHECK, mirrored by the
 * API's `RECOMMENDATION_ID_SHAPE`): 22 base64url characters.
 */
const RECOMMENDATION_ID_SHAPE = /^[A-Za-z0-9_-]{22}$/;

/**
 * DV-46, hop 3 of the served-recommendation contract
 * (`artifacts/api-server/src/lib/discoveryRecommendationRecord.ts`,
 * RECOMMENDATION_PROPAGATION_RULES): "the client echoes the item's
 * `recommendationId` as `recommendation_id` in POST /rank-events/outcome".
 *
 * The id is the one the SERVED ITEM carried, handed in by whoever rendered it —
 * never minted, guessed or looked up here. The server binds it by (signed-in
 * caller, id) only: another viewer's id credits nothing, and an id naming a
 * different item or surface is refused, so the client's whole job is to send
 * the id it was given for the item it is reporting on.
 *
 * OMITTED — the key absent, not null or empty — when the item carried none
 * (an anonymous serve, a surface that stamps none, a pre-rollout server) or
 * carried one that is not the column's shape: a malformed id would be refused,
 * and an outcome the server refuses is an outcome lost.
 */
export function servedRecommendationId(v: unknown): string | null {
  return typeof v === 'string' && RECOMMENDATION_ID_SHAPE.test(v) ? v : null;
}

/** The POST /rank-events/outcome body: `recommendation_id` only when the served item carried one; `client_event_id` (§63, DV-37) when the caller named the action. */
function outcomeBody(
  itemId: string,
  surface: Surface,
  outcome: Outcome | NegativeOutcome,
  sessionId?: string | null,
  recommendationId?: string | null, clientEventId?: string | null,
): Record<string, string> {
  const body: Record<string, string> = { item_id: itemId, surface, outcome };
  if (sessionId) body.session_id = sessionId;
  const rid = servedRecommendationId(recommendationId);
  if (rid) body.recommendation_id = rid;
  if (clientEventId) body.client_event_id = clientEventId;
  return body;
}
/**
 * Module-level fire-and-forget helper; each call is ONE action and names it with ONE fresh `client_event_id` (§63).  Can be called without a React context.
 * Does nothing (silently) when the API base URL is unset or the user is signed out.
 */
export function fireRankOutcome(
  itemId: string,
  surface: Surface,
  outcome: Outcome,
  sessionId?: string | null,
  recommendationId?: string | null,
): void {
  const base = API_BASE();
  if (!base) return;
  (async () => {
    try {
      const owner = captureMessagingOwnerRequest();
      if (!owner) return;
      if (surface === 'live_pulse') {
        const issued = servedRecommendationId(recommendationId);
        if (!issued || !isLivePulseSession(sessionId)) return;
        const pending = pendingFor(livePulseViewKey(itemId, issued, sessionId), owner, 'confirmed-action');
        if (pending && (!await pending || !owner.isCurrent())) return;
      } else if (surface === 'discovery' && recommendationId && (outcome === 'save' || outcome === 'trip_add')) {
        const pending = pendingFor(discoveryViewKey(itemId, recommendationId), owner);
        if (pending && (!await pending || !owner.isCurrent())) return;
      }
      const token = await messagingOwnerToken(owner);
      if (!token || !owner.isCurrent()) return;
      const body = outcomeBody(itemId, surface, outcome, sessionId, recommendationId, newClientEventId());
      fetch(`${base}/api/rank-events/outcome`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      }).catch(() => {});
    } catch {
      // silent — outcome logging must never surface errors to the user
    }
  })();
}

/**
 * React hook version.  Provides stable `reportTap`, `reportSave`, `reportJoin`,
 * `reportRsvp` and `reportTripAdd` callbacks that deduplicate within the
 * component lifetime.
 *
 * @param surface  Which feed surface these outcomes belong to.  `null` /
 *   `undefined` means "this instance was not reached from a served impression"
 *   (e.g. PlaceDetailSheet on the Layover card) — every report is then a no-op,
 *   so a shared component can call the hook unconditionally and let its owner
 *   decide whether there is anything to attribute.
 * @param sessionId  Optional session UUID returned by the feed endpoint (from
 *   the `session_id` field added in spec §7).  Narrows outcome matching when the
 *   same item appeared in multiple feed loads.
 */
export function useRankOutcome({
  surface,
  sessionId,
}: {
  surface: Surface | null | undefined;
  sessionId?: string | null;
}) {
  // The plan picker may outlive the login and several pages of recommendations.
  // Retained callbacks must still belong to the login that rendered them.
  const login = loginKey();
  const actions = useMemo(() => ({
    sent: new Set<string>(), dismissKeys: new Map<string, string>(),
  }), [login]);
  // `recommendationId` is the served item's own exposure id (DV-46) — pass
  // `place.recommendationId` straight through; absent is fine and is omitted.
  const report = useCallback(
    (itemId: string, outcome: Outcome, recommendationId?: string | null) => {
      if (!surface || !login || login !== loginKey()) return;
      const key = JSON.stringify([surface, sessionId || null, itemId, servedRecommendationId(recommendationId), outcome]);
      if (actions.sent.has(key)) return;
      actions.sent.add(key);
      fireRankOutcome(itemId, surface, outcome, sessionId, recommendationId);
    },
    [surface, sessionId, login, actions],
  );

  const reportTap  = useCallback((itemId: string, recommendationId?: string | null) => report(itemId, 'tap', recommendationId),  [report]);
  const reportSave = useCallback((itemId: string, recommendationId?: string | null) => report(itemId, 'save', recommendationId), [report]);
  const reportJoin = useCallback((itemId: string, recommendationId?: string | null) => report(itemId, 'join', recommendationId), [report]);
  const reportRsvp = useCallback((itemId: string, recommendationId?: string | null) => report(itemId, 'rsvp', recommendationId), [report]);
  // Two adds from the same impression still count once.
  const reportTripAdd = useCallback((itemId: string, recommendationId?: string | null) => report(itemId, 'trip_add', recommendationId), [report]);

  /**
   * "Not interested" — AWAITED, and it answers.
   *
   * Resolves TRUE only when the server accepted the dismissal, which is the only
   * condition under which the caller may remove the card. Every other path —
   * no surface, no API base, signed out, a non-2xx, a network failure — resolves
   * FALSE, so the caller keeps the card and can say so.
   *
   * NOT DEDUPED through `sent`. The dedup set exists to stop a double-tap
   * writing two funnel rows, and it is right for those because a repeat carries
   * no new information. Here a repeat means the person is trying again after a
   * failure, and swallowing the retry would make the control permanently dead
   * for that item until the screen remounted.
   *
   * A 404 is reported as failure, deliberately, even though it is the server
   * working correctly: it means no impression row was found to dismiss — the
   * item was never served to this person under this surface, or it has already
   * moved past `impression`. The suppression list is built from dismiss rows, so
   * a dismissal with no row will not suppress anything, and hiding the card on a
   * 404 would be exactly the lie this function exists to avoid.
   */
  const reportDismiss = useCallback(
    async (itemId: string, recommendationId?: string | null): Promise<boolean> => {
      if (!surface || !login || login !== loginKey()) return false;
      const base = API_BASE();
      if (!base) return false;
      try {
        const owner = captureMessagingOwnerRequest();
        if (!owner) return false;
        const token = await messagingOwnerToken(owner);
        if (!token || !owner.isCurrent()) return false;
        const slot = JSON.stringify([surface, sessionId || null, itemId, servedRecommendationId(recommendationId)]);
        const action = pendingDismissKey(actions.dismissKeys, slot);
        const body = outcomeBody(itemId, surface, 'dismiss' satisfies NegativeOutcome, sessionId, recommendationId, action);
        const res = await fetch(`${base}/api/rank-events/outcome`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        });
        // The server stops serving a dismissed place on the very next request,
        // so no device-cached Discovery page that still holds it may be painted
        // again (services/discoveryViewerScope.ts).
        if (!res.ok || !owner.isCurrent() || actions.dismissKeys.get(slot) !== action) return false;
        actions.dismissKeys.delete(slot);
        forgetStoredMap(currentDiscoveryScope().viewer); invalidateDiscoveryCaches();
        return true;
      } catch {
        return false;
      }
    },
    [surface, sessionId, login, actions],
  );

  return { reportTap, reportSave, reportJoin, reportRsvp, reportTripAdd, reportDismiss };
}

/**
 * census-discovery §63 (DV-37) — the idempotency key of ONE "Not interested".
 *
 * `POST /rank-events/outcome` answers a key it has already recorded with
 * `200 { duplicate: true }` and moves nothing (the receipt, migration 3420). So
 * the key must name the ACTION, not the request: the person's retry after a
 * failed attempt re-sends the key the first attempt carried, and a first attempt
 * that landed without its answer reaching the phone is answered `duplicate` —
 * which is `res.ok`, so the card goes, once, and the dismissal counts once.
 *
 * Minted on the first attempt, kept until an attempt is ACCEPTED, then cleared,
 * so the next "Not interested" on the same item is a new action with a new key.
 * Retry only for the same login, surface, feed, item and served recommendation.
 */
function pendingDismissKey(keys: Map<string, string>, slot: string): string {
  const held = keys.get(slot);
  if (held) return held;
  const minted = newClientEventId();
  keys.set(slot, minted);
  return minted;
}

function loginKey(): string | null {
  const owner = captureObservedOwnerSnapshot();
  return owner ? JSON.stringify([owner.ownerId, owner.sessionId]) : null;
}
