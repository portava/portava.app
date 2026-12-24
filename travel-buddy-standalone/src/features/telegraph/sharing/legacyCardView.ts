/**
 * Telegraph §30A.10 / §30A.20 for the two LEGACY shared cards
 * (`components/PostCardMessage.tsx`, `components/DiscoveryCardMessage.tsx`).
 *
 * census-telegraph T413 / T448: "PostCardMessage.tsx and DiscoveryCardMessage.tsx
 * branch on `revocation.state === 'unavailable'` and then render `payload.*`
 * throughout — the sender's snapshot." And T411: "the action row is static
 * markup over a frozen payload with no capability read."
 *
 * §30A.20: "A source object shared in Telegraph cannot grant broader access than
 * its authorized share projection." §30A.10: "Action buttons are derived from
 * current capabilities. An old rendered card must not authorize a stale action."
 *
 * So a legacy card is drawn in exactly one of five modes, decided here once for
 * both components:
 *
 *   live      — the server resolved the source FOR THIS VIEWER, now. The card
 *               draws the server's projection (title, subtitle, image, deep link)
 *               and nothing the sender serialised except the sender's own
 *               caption. Its actions are the server's current `actions`.
 *   revoked   — the source is gone or no longer this viewer's to see.
 *   loading   — the answer is not in yet. Nothing from the source is drawn.
 *   reference — a resolve was ATTEMPTED and could not answer (network, 5xx,
 *               unsupported). The card draws what PortavaObjectMessage draws in
 *               the same state: the kind of thing, the sender's caption and a
 *               way to open it — the destination authorizes for itself. Not the
 *               snapshot: a resolve that fails is exactly when a revoked post
 *               would otherwise still be shown in full.
 *   legacy    — no resolve is possible (no thread id, or a source type with no
 *               §5 family — `for_you`, `traveler_pick`). The pre-§5 card, with
 *               View and Save (server-authorized only with the discovery-actions
 *               flag ON; see offeredCardActions);
 *               there is no capability to derive any other action from.
 */
import type { TelegraphAction } from '../sharedContext/types.ts';
import type { ShareRevocation } from './useShareRevocation.ts'; import { tr } from '../../../i18n/index.ts';

export type LegacyCardMode = 'live' | 'revoked' | 'loading' | 'reference' | 'legacy';

/**
 * @param attempted true when the card handed the hook a thread id AND a source
 *   type that maps to a §5 family — i.e. a resolve was possible.
 */
export function legacyCardMode(revocation: ShareRevocation, attempted: boolean): LegacyCardMode {
  if (revocation.state === 'unavailable') return 'revoked';
  if (revocation.state === 'available' && revocation.resolved?.available) return 'live';
  if (revocation.state === 'loading') return 'loading';
  return attempted ? 'reference' : 'legacy';
}

export interface OfferedCardActions {
  view: boolean;
  addToTrip: boolean;
  meetHere: boolean;
  save: boolean;
}

const NONE: OfferedCardActions = { view: false, addToTrip: false, meetHere: false, save: false };

/**
 * What the card may OFFER. Only `live` derives anything beyond View, and it
 * derives it from the server's current `actions` for this viewer in this
 * conversation. Save is the viewer's own bookmark, authorized by Discovery's
 * save path itself; it is offered only while the source is live.
 */
export function offeredCardActions(mode: LegacyCardMode, actions: readonly TelegraphAction[] = []): OfferedCardActions {
  switch (mode) {
    case 'live':
      return {
        view: true,
        addToTrip: actions.includes('ADD_TO_TRIP'),
        meetHere: actions.includes('MEET_HERE'),
        save: true,
      };
    case 'reference':
      return { ...NONE, view: true };
    case 'legacy':
      // Save stays on the pre-§5 card. It is server-authorized ONLY while
      // telegraph_discovery_actions_enabled is ON: the press then goes through
      // the server's discovery-card command, which proposes the save only when
      // its own authorize says yes (census-discovery §95 / A21,
      // services/discoveryCardSave.ts). With that flag OFF — the seed — the
      // command answers feature_disabled and the card falls back to the
      // pre-existing `toggleSave`, the viewer's OWN bookmark, keyed on the
      // card's stored sourceId with the stored name, category and city: no
      // server check stands behind it. That fallback is lane C's (A21, C1) and
      // is kept; this comment used to claim more than it does (census-telegraph
      // §45c, verifier finding 11). Add to Plan has no server-side capability
      // step behind it here at all, so it is not offered on a card nothing
      // could resolve.
      return { ...NONE, view: true, save: true };
    default:
      return NONE;
  }
}

/** The kind of a shared object, for a card that may not draw its content. */
export function objectKindLabel(objectType: string): string {
  return KIND_WORDS[objectType.toUpperCase()] ?? objectType
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Copy for `reference` mode. Says what happened; claims nothing about the source. */
export const REFERENCE_COPY = tr('telegraph.couldntLoadLatestVersionOpenSeeWhats');

/** What people call each kind of object the server can name. One that a newer server adds is shown by its own name. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  TRIP: tr('telegraph.trip'), TRIP_STAGE: tr('telegraph.kindTripStage'), PLAN: tr('telegraph.plan'), EVENT: tr('telegraph.kindEvent'),
  MEETUP: tr('telegraph.meetup'), ROUTE: tr('telegraph.kindRoute'), BOOKING: tr('telegraph.kindBooking'),
  RESERVATION: tr('telegraph.kindReservation'), LAYOVER_PLAN: tr('telegraph.kindLayoverPlan'), PLACE: tr('telegraph.place'),
  HIDDEN_GEM: tr('telegraph.hiddenGem'), MAP_PIN: tr('telegraph.kindMapPin'), NEIGHBORHOOD: tr('telegraph.kindNeighborhood'),
  MEETUP_POINT: tr('telegraph.kindMeetupPoint'), PROFILE: tr('telegraph.kindProfile'), POST: tr('telegraph.kindPost'),
  HIGHLIGHT: tr('telegraph.kindHighlight'), MEMORY: tr('telegraph.kindMemory'), MEMORY_NOTE: tr('telegraph.memoryNote2'),
  STAMP: tr('telegraph.kindStamp'), BUDDY_SERVICE: tr('telegraph.kindBuddyService'), VISA_CARD: tr('telegraph.kindVisaCard'),
  MEDIA: tr('telegraph.kindMedia'), WANT_TO_DO: tr('telegraph.kindWantToDo'),
};
