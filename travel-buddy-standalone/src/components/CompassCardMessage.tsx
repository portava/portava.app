/**
 * CompassCardMessage — renders a compass_card system message as a rich inline card.
 *
 * Body is JSON set by CompassTelegraphTray when the user taps "Share to chat".
 *
 * TELEGRAPH §5.3 / §30A.20 — LIVE OR NOTHING (census-telegraph T448 / T359 /
 * T445, lane w-tg-cardtruth). This card used to draw the sender's snapshot —
 * title, city, description — forever, with no re-resolution at all: the one
 * legacy card §5.3 never reached. It now draws one of four things, decided by
 * `legacyCardMode` exactly as the Discovery and post cards are:
 *
 *   live       the server's projection of the source FOR THIS VIEWER, now —
 *              from the message's `card` (resolved in the page's one batch) or,
 *              on an older server, from its own resolve;
 *   revoked    the source is gone, private or no longer this viewer's to see;
 *   loading    nothing from the source;
 *   otherwise  the reference only: this was a Compass recommendation, and it
 *              cannot be checked now. A card whose source has no §5 family (a
 *              Compass `place:` pick from `discovery_places`) always lands here. View
 *              opens the page of the thing, which looks again for this viewer.
 * Nothing the sender serialised is drawn in any mode: a Compass card carries no
 * caption, so the snapshot is all it had.
 */
import React from 'react';
import { router } from 'expo-router'; import { compassDestinationId, compassMapRoute } from '../lib/compassDestination.ts';
import { Compass } from 'lucide-react-native';
import { MessageTicket, TicketNote, TicketStub, type TicketAction } from '../features/telegraph/ui/MessageTicket.tsx';
import { useShareRevocation, revokedLabel } from '../features/telegraph/sharing/useShareRevocation.ts';
import { compassCardRef, normalizeLegacySourceId, SHARED_CARD_UNVERIFIABLE_COPY, type SharedCardTruth } from '../features/telegraph/sharing/shareApi.ts';
import { legacyCardMode, objectKindLabel, REFERENCE_COPY } from '../features/telegraph/sharing/legacyCardView.ts';

export interface CompassCardPayload {
  id:          string;
  type:        string;
  cardType?:   string | null;
  title:       string | null;
  category:    string | null;
  city:        string | null;
  description: string | null;
  imageUrl:    string | null;
}

/** Any JSON object — the reference (`id`, `cardType`) survives every served form, the snapshot does not. */
function parseRaw(body: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface Props {
  body: string;
  mine: boolean;
  /** The thread the card is drawn in — what a card with no server truth resolves against. */
  threadId?: string | null;
  messageId?: string | null;
  /** census-telegraph T448: the server's truth for this card (the message's `card`). */
  serverCard?: SharedCardTruth | null;
}

export function CompassCardMessage({ body, mine, threadId = null, messageId = null, serverCard = null }: Props) {
  const raw = parseRaw(body);
  const named = compassCardRef(raw as { id?: unknown; cardType?: unknown } | null);
  const ref = named && normalizeLegacySourceId(named.objectId) ? { ...named, objectId: normalizeLegacySourceId(named.objectId)! } : null; // F1: only a uuid is resolved
  const revocation = useShareRevocation(threadId, ref ? { ...ref, messageId } : null, serverCard);
  const mode = legacyCardMode(revocation, Boolean(threadId && ref));

  if (mode === 'revoked') return <TicketNote mine={mine} dashed text={revokedLabel(revocation.reason)} testID="compass-card-revoked" />;

  if (mode === 'loading') return <TicketNote mine={mine} text="Loading…" testID="compass-card-loading" />;

  const live = mode === 'live' && revocation.resolved?.available ? revocation.resolved : null;
  const view = (kind: string, route: string | undefined): TicketAction | null => route && route !== '/'
    ? { label: `View ${objectKindLabel(kind)}`, onPress: () => router.push(route as Parameters<typeof router.push>[0]), testID: 'compass-card-view' } : null;
  if (!live) {
    const kind = typeof raw?.cardType === 'string' ? raw.cardType : '';
    const item = { id: typeof raw?.id === 'string' ? raw.id : '', type: kind };
    const route = normalizeLegacySourceId(compassDestinationId(item)) ? compassMapRoute(item) : undefined;
    const open = view(kind, route);
    // `reference` or `legacy`: nothing could vouch for the source, so nothing
    // from it is drawn — not the title, not the city, not the description.
    return (
      <TicketNote mine={mine} testID="compass-card-reference" kind="Compass" KindIcon={Compass}
        text={raw ? `Compass recommendation · ${route ? REFERENCE_COPY : SHARED_CARD_UNVERIFIABLE_COPY}` : 'Compass recommendation'}>
        {open ? <TicketStub mine={mine} action={open} /> : null}
      </TicketNote>
    );
  }

  const p = live.projection;
  return (
    // The title is the source's, for this viewer, now.
    <MessageTicket mine={mine} testID="compass-card-live" kind={`Compass · ${objectKindLabel(p.objectType)}`} KindIcon={Compass}
      title={p.title} facts={[p.subtitle]} action={view(p.objectType, p.deepLink)} />
  );
}
