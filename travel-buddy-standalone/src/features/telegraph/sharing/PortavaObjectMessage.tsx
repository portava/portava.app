/**
 * Telegraph §6.2 PORTAVA_OBJECT + §5.2/§5.3 — the card that is a REFERENCE.
 *
 * Every other shared card in this tree renders the JSON the sender serialised
 * at send time. This one renders nothing until the server has said what THIS
 * viewer may see right now, and renders a revoked notice when the answer is
 * "nothing". That is §5.2's third layer, and it is the whole difference
 * between a share and a copy.
 */
import React from 'react';
import { CalendarDays, Gem, Image as ImageIcon, Link2, Luggage, MapPin, Route, Stamp, TicketCheck, UserRound, UsersRound, type LucideIcon } from 'lucide-react-native';
import { useSharedCardWidth } from './useSharedCardWidth.ts';
import { StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { DisplayMediaImage } from '../../../components/ui/DisplayMediaImage.tsx'; import { messageTreeMediaOrNull } from '../media/messageTreeMedia.ts';
import { say } from '../ui/look.ts'; import { MessageTicket, TicketNote, useTicketInk } from '../ui/MessageTicket.tsx';
import { parsePortavaObjectBody } from './shareApi.ts';
import { useShareRevocation, revokedLabel } from './useShareRevocation.ts';
import { hasSharedMessageMedia, SharedMessageMedia, SharedPostMediaMessage } from './SharedMessageMedia.tsx';
import { PlaceLiveInformation, useCurrentPlaceClaims } from './PlaceLiveInformation.tsx'; import { spokenValue } from '../../../lib/spokenValue.ts';

/** The mark of each kind of thing; the word beside it says it too. */
const KIND_ICON: Readonly<Record<string, LucideIcon>> = {
  PLACE: MapPin, MAP_PIN: MapPin, NEIGHBORHOOD: MapPin, MEETUP_POINT: MapPin, EVENT: CalendarDays, PLAN: CalendarDays, TRIP: Luggage, TRIP_STAGE: Luggage,
  BOOKING: TicketCheck, HIDDEN_GEM: Gem, POST: ImageIcon, MEDIA: ImageIcon, HIGHLIGHT: ImageIcon, MEMORY: ImageIcon, MEETUP: UsersRound, ROUTE: Route, STAMP: Stamp, PROFILE: UserRound,
};
const PHOTO_HEIGHT = 148;

export interface PortavaObjectMessageProps {
  body: string | null;
  mine: boolean;
  threadId: string | null;
  messageId?: string | null;
}

export function PortavaObjectMessage({ body, mine, threadId, messageId }: PortavaObjectMessageProps) {
  const width = useSharedCardWidth();
  const ink = useTicketInk(mine);
  const parsed = parsePortavaObjectBody(body);

  const revocation = useShareRevocation(
    threadId,
    parsed ? { objectType: parsed.objectType, objectId: parsed.objectId, messageId } : null,
  ); const placeClaims = useCurrentPlaceClaims(parsed?.objectType === 'PLACE' && revocation.resolved?.available ? revocation.resolved.projection?.liveIntelligence : undefined);

  if (!parsed) return <TicketNote mine={mine} text="Shared item" testID="telegraph-portava-object-unreadable" />;

  const kind = prettyType(parsed.objectType), KindIcon = KIND_ICON[parsed.objectType] ?? Link2;
  if (revocation.state === 'loading') return <TicketNote mine={mine} text="Loading…" testID="telegraph-portava-object-loading" />;

  if (revocation.state === 'unavailable') {
    return <TicketNote mine={mine} dashed text={revokedLabel(revocation.reason)} caption={parsed.caption ? `“${parsed.caption}”` : null} testID="telegraph-portava-object-revoked" />;
  }

  // `unknown` — the resolve could not run. Render the reference itself, which
  // carries nothing from the source: a type, an id and the sender's caption.
  const projection = revocation.resolved?.available ? revocation.resolved.projection : null;
  const title = projection?.title ?? prettyType(parsed.objectType);
  const subtitle = projection?.subtitle ?? null;
  const deepLink = projection?.deepLink && projection.deepLink !== '/' ? projection.deepLink : null; // "/": the server knows no screen for this family

  if (projection && parsed.objectType === 'POST' && hasSharedMessageMedia(projection)) {
    return <SharedPostMediaMessage projection={projection} messageId={messageId} caption={parsed.caption}
      width={width} testID="telegraph-portava-object-card" />;
  }
  const hasMediaCard = projection && (parsed.objectType === 'POST' || parsed.objectType === 'MEDIA');
  if (hasMediaCard) return <MessageTicket mine={mine} testID="telegraph-portava-object-card" kind={kind} KindIcon={KindIcon}
    photo={hasSharedMessageMedia(projection) ? <SharedMessageMedia key={projection.objectId} projection={projection} messageId={messageId} flush /> : null}
    title={title} titleOpens facts={[subtitle]} caption={parsed.caption}
    action={{ label: `View ${kind}`, accessibilityValue: { text: title }, accessibilityLabel: `View ${kind}`, onPress: () => router.push(projection.deepLink as never) }} />;
  const open = () => { if (deepLink) router.push(deepLink as any); };
  return (
    <MessageTicket mine={mine} testID="telegraph-portava-object-card" kind={kind} KindIcon={KindIcon}
      accessibilityLabel={`${revocation.resolved?.status === 'cancelled' ? 'Cancelled: ' : ''}${kind}: ${title}`} accessibilityValue={spokenValue([subtitle, parsed.caption, ...placeClaims].filter(Boolean).join(', '))}
      kindEnd={revocation.resolved?.status === 'cancelled' ? <Text style={[s.state, { color: ink.words }]}>Cancelled</Text> : null}
      disabled={!deepLink} onPress={open} foot={deepLink ? `Open ${kind.toLowerCase()}` : null}
      photo={messageTreeMediaOrNull(projection?.imageUrl) ? ( // census T446: storage or nothing
        <DisplayMediaImage uri={messageTreeMediaOrNull(projection?.imageUrl)} width={width} height={PHOTO_HEIGHT} style={s.image} />
      ) : null}
      title={title} facts={[subtitle]} caption={parsed.caption}
    >
      {parsed.objectType === 'PLACE' && <PlaceLiveInformation value={projection?.liveIntelligence} textColor={mine ? ink.words : undefined} />}
    </MessageTicket>
  );
}

function prettyType(objectType: string): string {
  return objectType
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

const s = StyleSheet.create({ state: { ...say.small, fontWeight: '800', marginLeft: 'auto' }, image: { width: '100%', height: PHOTO_HEIGHT } });

export default PortavaObjectMessage;
