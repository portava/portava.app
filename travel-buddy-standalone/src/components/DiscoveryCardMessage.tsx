import { PlaceLiveInformation } from '../features/telegraph/sharing/PlaceLiveInformation.tsx';
/**
 * DiscoveryCardMessage — renders a discovery_card system message as a rich inline card.
 *
 * Parses the JSON body (set by DiscoveryShareSheet when sending) and shows:
 * - Category badge + city
 * - Title
 * - Blurb snippet
 * - Action row: View / Add to Plan / Save
 *
 * TELEGRAPH §5.3 — REVOCATION. This card used to be a frozen snapshot: parse
 * the sender's JSON, render it, no refetch, no authorization call — so a place
 * made private or a gem withdrawn after sharing still rendered in full inside
 * the thread forever. When a `threadId` is supplied and the payload's
 * `sourceType` maps to a §5 object family, the card re-resolves FOR THIS
 * VIEWER on mount (`features/telegraph/sharing/useShareRevocation.ts`) and
 * renders a revoked notice instead of the snapshot when the source is gone.
 * A card with no threadId, or an unmappable sourceType, behaves exactly as it
 * did before — `unknown` is its own state and is never read as "revoked".
 *
 * TELEGRAPH §30A.10 / §30A.20 — LIVE, NOT A SNAPSHOT (census T413 / T448 /
 * T411). When the resolve answers, the card draws the SERVER's projection —
 * title, location, image, deep link — and nothing the sender serialised except
 * their own caption; its actions are the server's current `actions` for this
 * viewer (Add to Plan ⇐ ADD_TO_TRIP, Meet here ⇐ MEET_HERE). While the answer
 * is loading it draws nothing from the source, and when a resolve was possible
 * but failed it draws the reference only. The modes are decided in
 * `features/telegraph/sharing/legacyCardView.ts`.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { showAlert } from '../lib/showAlert.ts';
import { router } from 'expo-router';
import { ArrowUpRight, Bookmark, CalendarPlus, Compass, MapPin } from 'lucide-react-native';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx'; import { messageTreeMediaOrNull } from '../features/telegraph/media/messageTreeMedia.ts';
import { MessageTicket, TicketChip, TicketNote, ticketChips, useTicketInk } from '../features/telegraph/ui/MessageTicket.tsx'; import { useSharedCardWidth } from '../features/telegraph/sharing/useSharedCardWidth.ts';
import { say } from '../features/telegraph/ui/look.ts';
import { TripWishlistPicker, type AddToTripPayload } from './discovery/TripWishlistPicker.tsx';
import { toggleSave } from '../services/discoveryBookmarks.ts'; import { saveDiscoveryCardViaTelegraph } from '../services/discoveryCardSave.ts';
import { useOpenSharedObject } from '../features/telegraph/sharedContext/ConversationContext.tsx';
import { useShareRevocation, revokedLabel } from '../features/telegraph/sharing/useShareRevocation.ts';
import { legacySourceTypeToObjectType, normalizeLegacySourceId, SHARED_CARD_UNVERIFIABLE_COPY, type SharedCardTruth } from '../features/telegraph/sharing/shareApi.ts';
import { legacyCardMode, offeredCardActions, objectKindLabel, REFERENCE_COPY } from '../features/telegraph/sharing/legacyCardView.ts';
import { postCoordinationKind } from '../features/telegraph/coordination/coordinationApi.ts'; import { errorCopy } from '../lib/errorCopy.ts';

type Href = Parameters<typeof router.push>[0];

function ReferenceOpen({ threadId, target, children, style }: {
  threadId: string;
  target: import('../features/telegraph/sharing/shareApi.ts').ShareRef;
  children: React.ReactNode;
  style: React.ComponentProps<typeof Pressable>['style'];
}) {
  const open = useOpenSharedObject(threadId);
  return <Pressable style={style} testID="discovery-card-view" accessibilityRole="button"
    onPress={() => void open(target)}>{children}</Pressable>;
}

export interface DiscoveryCardPayload {
  sourceId: string;
  sourceType: string;
  title: string;
  category: string;
  city: string;
  blurb?: string;
  imageUrl?: string;
  priceLevel?: string;
  caption?: string; /** the server kept only the reference and the caption */ withheld?: boolean;
}

function parsePayload(body: string): DiscoveryCardPayload | null {
  try {
    const parsed = JSON.parse(body) as Partial<DiscoveryCardPayload>;
    if (parsed.withheld === true) return { ...parsed, title: '', category: '' } as DiscoveryCardPayload; if (typeof parsed.title !== 'string' || typeof parsed.category !== 'string') return null;
    return parsed as DiscoveryCardPayload;
  } catch {
    return null;
  }
}

const PHOTO_HEIGHT = 148;

interface Props {
  body: string;
  mine: boolean;
  /** §5.3: supply this and the card becomes revocable. Omit it and nothing changes. */
  threadId?: string | null;
  messageId?: string | null; /** census-telegraph T448: the server's truth for this card (the message's `card`). Present ⇒ no request of the card's own. */ serverCard?: SharedCardTruth | null;
}

export function DiscoveryCardMessage({ body, mine, threadId = null, messageId = null, serverCard = null }: Props) {
  const payload = parsePayload(body);
  const [pickerVisible, setPickerVisible] = useState(false);
  const ink = useTicketInk(mine), width = useSharedCardWidth();
  const mappedType = legacySourceTypeToObjectType(payload?.sourceType);
  const rawId = mappedType ? normalizeLegacySourceId(payload?.sourceId) : null;
  const revocation = useShareRevocation(
    threadId,
    mappedType && rawId ? { objectType: mappedType, objectId: rawId, messageId } : null, // F1: the feed's `db/<uuid>` is the place it names
  serverCard);
  const mode = legacyCardMode(revocation, Boolean(threadId && mappedType && rawId));

  if (revocation.state === 'unavailable') {
    return <TicketNote mine={mine} dashed text={revokedLabel(revocation.reason)} testID="discovery-card-revoked" />;
  } if (serverCard?.state === 'withheld' || (payload?.withheld && mode === 'legacy')) return <TicketNote mine={mine} caption={payload?.caption ? `"${payload.caption}"` : null} text={SHARED_CARD_UNVERIFIABLE_COPY} testID="discovery-card-withheld" />;

  if (!payload) return <TicketNote mine={mine} text="Discovery card" />;

  if (mode === 'loading') return <TicketNote mine={mine} text="Loading…" testID="discovery-card-loading" />;

  if (mode === 'reference') {
    // A resolve was possible and could not answer. Draw the reference only —
    // the kind, the sender's own caption and a way to open it — never the
    // snapshot, which is exactly what a revoked place would still look like.
    return (
      <TicketNote mine={mine} testID="discovery-card-reference" kind={objectKindLabel(mappedType ?? 'PLACE')} KindIcon={Compass}
        caption={payload.caption ? `"${payload.caption}"` : null} text={REFERENCE_COPY}>
        {threadId && mappedType && rawId && (!serverCard || (serverCard.state === 'unavailable' &&
          serverCard.reason === 'unknown' && serverCard.objectType === mappedType && serverCard.objectId === rawId)) &&
          <ReferenceOpen key={JSON.stringify([threadId, mappedType, rawId, messageId])}
            threadId={threadId} target={{objectType:mappedType, objectId:rawId, messageId}}
            style={s.referenceOpen}>
            <Text style={[s.referenceText, { color: ink.words }]}>View</Text>
            <ArrowUpRight size={18} strokeWidth={2.4} color={ink.words} />
          </ReferenceOpen>}
      </TicketNote>
    );
  }

  // `live`: the server's projection for THIS viewer, now. `legacy`: no resolve
  // was possible (no thread, or a source type with no §5 family) — the pre-§5
  // card, offering View only because there is no capability to derive more from.
  const live = mode === 'live' && revocation.resolved?.available ? revocation.resolved : null;
  const projection = live ? live.projection : null;
  const offered = offeredCardActions(mode, live ? live.actions : []);
  const shownTitle = projection ? projection.title : payload.title;
  const shownPlace = projection ? projection.subtitle : payload.city;
  const shownImage = messageTreeMediaOrNull(projection ? projection.imageUrl : payload.imageUrl); // census T446: storage or nothing
  const shownBlurb = projection ? null : payload.blurb;
  const shownPrice = projection ? null : payload.priceLevel;
  const chipLabel = objectKindLabel(projection ? projection.objectType : payload.category); const category = payload.category || projection?.objectType.toLowerCase() || 'place';

  const addPayload: AddToTripPayload = {
    id:       payload.sourceId,
    name:     shownTitle,
    category,
    lat:      null,
    lng:      null,
  };

  const proposeMeetHere = async () => {
    if (!threadId || !projection) return;
    const r = await postCoordinationKind(threadId, 'ACTION_PROPOSAL', {
      action: 'MEET_HERE',
      title: `Meet at ${projection.title}`.slice(0, 200),
      objectType: projection.objectType,
      objectId: projection.objectId,
    });
    if (r.ok) showAlert('Proposed', `You suggested meeting at ${projection.title}.`);
    else showAlert('Could not propose', 'That suggestion did not reach the conversation. Please try again.');
  };

  // The three offered actions. Kept at the indentation they had inside the
  // action row: census-discovery cites lines inside the Add and Save buttons.
  const addToPlanButton = (
          <TicketChip mine={mine} label="Add to Plan" Icon={CalendarPlus} testID="discovery-card-add-to-plan" onPress={() => setPickerVisible(true)} />
  );
  const meetHereButton = (
          <TicketChip mine={mine} label="Meet here" Icon={MapPin} testID="discovery-card-meet-here"
            accessibilityLabel={`Suggest meeting at ${shownTitle}`} onPress={() => { void proposeMeetHere(); }} />
  );
  const saveButton = (
          <TicketChip mine={mine} label="Save" Icon={Bookmark}
            testID="discovery-card-save" onPress={async () => {
              const viaTelegraph = await saveDiscoveryCardViaTelegraph(payload.withheld ? { ...payload, title: shownTitle, category } : payload); if (viaTelegraph.kind === 'saved') { showAlert('Saved', viaTelegraph.message); return; } if (viaTelegraph.kind !== 'fallback') { showAlert('Could not save', errorCopy(viaTelegraph.message, 'Please try again.')); return; }  // census-discovery §95 (A21, §81.4 R1): a Telegraph command first; with the server's telegraph_discovery_actions_enabled off it answers feature_disabled and the real save via discovery bookmarks below runs, unchanged (no fake success alerts)
              try {
                const res = await toggleSave({
                  id: payload.sourceId,
                  name: shownTitle,
                  category,
                  type: payload.sourceType ?? null,
                  address: payload.city ?? null,
                  savedAt: Date.now(),
                });
                showAlert(
                  res.added ? 'Saved' : 'Removed',
                  res.added
                    ? `"${shownTitle}" was added to your saved places.`
                    : `"${shownTitle}" was removed from your saved places.`,
                );
              } catch {
                showAlert('Could not save', 'Please try again.');
              }
            }}
          />
  );

  return (
    <>
      <MessageTicket mine={mine} kind={chipLabel} KindIcon={Compass}
        // The photo may be a post-media reference for community photos, so it hydrates and shows a visible state when it cannot load.
        photo={shownImage ? (
          <DisplayMediaImage uri={shownImage} width={width} height={PHOTO_HEIGHT} resizeMode="cover" style={s.photo} alt={shownTitle} />
        ) : null}
        title={shownTitle}
        facts={[shownPlace, shownPrice, shownBlurb]}
        caption={payload.caption ? `"${payload.caption}"` : null}
        action={{ label: 'View', testID: 'discovery-card-view', onPress: () => {
              if (projection) router.push(projection.deepLink as Href);
              else if (!threadId && rawId && (mappedType === 'PLACE' || mappedType === 'HIDDEN_GEM')) {
                router.push((mappedType === 'PLACE' ? '/place/' + rawId : '/gems/' + rawId) as Href);
              } else {
                showAlert('Shared item unavailable', 'This card has no current destination.');
              }
            } }}
      >
        {projection?.objectType === 'PLACE' && <PlaceLiveInformation value={projection.liveIntelligence} textColor={mine ? ink.words : undefined} />}
        {/* What else can be done — derived from the server's CURRENT actions for this viewer
            (legacyCardView.offeredCardActions), never from the frozen payload. */}
        {offered.addToTrip || offered.meetHere || offered.save ? (
          <View style={ticketChips()}>
            {offered.addToTrip ? addToPlanButton : null}
            {offered.meetHere ? meetHereButton : null}
            {offered.save ? saveButton : null}
          </View>
        ) : null}
      </MessageTicket>

      <TripWishlistPicker
        place={addPayload}
        visible={pickerVisible}
        onClose={() => setPickerVisible(false)}
      />
    </>
  );
}

// census T123/T124: the scheme's colours, all of them from the ticket (features/telegraph/ui/MessageTicket.tsx).
const s = StyleSheet.create({
  photo: { width: '100%' },
  referenceOpen: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16, paddingBottom: 8 },
  referenceText: { ...say.button },
});
