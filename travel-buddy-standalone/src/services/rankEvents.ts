/**
 * rankEvents — client-side helper for recording user outcomes against
 * impression rows in rank_events (tap, save, join, rsvp, trip_add, attended).
 *
 * Pass the sessionId returned by /api/pulse or /api/events so the server can
 * narrow the impression lookup to the correct feed load.
 */
import { captureMessagingOwnerRequest, messagingOwnerToken } from './messagingOwnerRequest.ts';
import { newClientEventId } from './discoveryDwell.ts';  // census-discovery §63 (DV-37)
const apiBase = () => (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').replace(/\/$/, '');

/**
 * Kept in lockstep with the `Outcome` union in ../hooks/useRankOutcome.ts and
 * with OUTCOME_VALUES in the API's src/routes/rankEvents.ts (that zod enum 400s
 * anything else). 'trip_add' is the itinerary-commitment rung admitted by
 * migration 2894 — a traveller put a served item into a trip. It is NOT 'join':
 * join means "joined somebody else's plan", and a place on your own itinerary
 * has joined nothing.
 */
type OutcomeValue = 'tap' | 'save' | 'join' | 'rsvp' | 'attended' | 'trip_add';
/**
 * Kept in lockstep with the `Surface` union in ../hooks/useRankOutcome.ts and
 * with SURFACE_VALUES in the API's src/routes/rankEvents.ts (that zod enum 400s
 * anything else). 'live_pulse' is the Live Pulse rail; it is a separate key
 * space from the ranked 'pulse' feed on purpose — see the note on `Surface` in
 * useRankOutcome.ts.
 */
type SurfaceValue = 'pulse' | 'discovery' | 'events' | 'live_pulse';

/**
 * Fire-and-forget: post an outcome row to /api/rank-events/outcome.
 *
 * Errors are swallowed — a logging failure must never interrupt the user.
 *
 * @param itemId    ID of the item the user interacted with.
 * @param surface   Feed surface that served the item — must be the surface the
 *                  impression row was WRITTEN with, not the screen the user is
 *                  looking at now. The Live Pulse rail serves under
 *                  "live_pulse"; the ranked Pulse feed serves under "pulse".
 * @param outcome   Interaction type.
 * @param sessionId Session UUID returned by the originating feed response.
 */
export async function recordOutcome(
  itemId: string,
  surface: SurfaceValue,
  outcome: OutcomeValue,
  sessionId?: string,
): Promise<void> {
  try {
    const base = apiBase();
    if (!base) return;

    const owner = captureMessagingOwnerRequest();
    if (!owner) return;
    const token = await messagingOwnerToken(owner);
    if (!token || !owner.isCurrent()) return;

    const body: Record<string, string> = { item_id: itemId, surface, outcome };
    if (sessionId) body.session_id = sessionId;
    // §63 (DV-37): one call is one action, so it is named once. This sender does
    // not retry, so the key is never re-sent from here; it lets the server answer
    // any transport-level replay of the same request as `duplicate`.
    body.client_event_id = newClientEventId();

    await fetch(`${base}/api/rank-events/outcome`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    // Silent — outcome logging is non-fatal
  }
}
