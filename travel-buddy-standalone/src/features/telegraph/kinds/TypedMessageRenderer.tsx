import { useDeadlineClock } from '../../../hooks/useDeadlineClock.ts';
import { ProviderGifMedia } from '../gifs/ProviderGifMedia.tsx';
import { refPlaysAsVideo } from '../../../lib/media/videoPosterRef.ts';
import { ContentMedia } from '../../../components/ui/ContentMedia.tsx';
import { GifMessageMedia } from './GifMessageMedia.tsx';
/**
 * Telegraph §6.2 — renderers for the typed kinds this tree can carry.
 *
 * LOCATION · ACTION · ANNOUNCEMENT · SAFETY · GIF · MEDIA_ALBUM · MEMORY_NOTE · VOICE
 * (VOICE renders here although it is sent through its own route: rendering follows the STORED ENVELOPE, not the send path.)
 *
 * §11.3 is enforced here rather than assumed:
 *   - "Do not encode delivery/availability solely by color": every kind
 *     renders its own WORD (a label), so the colour is reinforcement.
 *   - "Provide reduced-motion behavior for media, GIFs and animations": a GIF
 *     shows its still frame under reduced motion or data saver. `isGifAnimated`
 *     is the one predicate that decides it, and it is pure.
 *   - "Captions/transcripts must be optional derivatives; original media
 *     remains accessible": a GIF's `altText` is an accessibility label, never a
 *     replacement for the asset.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { messageTreeMediaOrNull } from '../media/messageTreeMedia.ts';
import { CalendarCheck, Check, Image as ImageIcon, Images, MapPin, Megaphone, Navigation, NotebookPen, ShieldAlert } from 'lucide-react-native';
import { corner } from '../../../theme/brand.ts'; import { say } from '../ui/look.ts'; import { MessageTicket, TicketNote, useTicketInk, type TicketInk } from '../ui/MessageTicket.tsx'; import { useSharedCardWidth } from '../sharing/useSharedCardWidth.ts';
import { useReducedMotionSetting } from '../../wall/hooks/useReducedMotionSetting.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { parseKindEnvelope, type EnvelopeKind } from './kindsApi.ts'; import { TYPED_RENDERED_MSG_TYPES } from './renderedKinds.ts'; // census-telegraph T431: one list for this dispatch and the capability header
import { VoiceMessagePlayer } from '../voice/VoiceMessagePlayer.tsx'; import { openMapsNavigation, type MapsPlace } from '../../../lib/maps.ts'; // §8.1 navigate — shares a line so nothing below moves

/**
 * §6.3 / §11.3 — whether a GIF may animate.
 *
 * Pure, and deliberately so: "reduced motion OR data saver" is a rule, and a
 * rule that lives inside a component cannot be asserted without rendering one.
 */
export { isGifAnimated } from './GifMessageMedia.tsx';

export interface TypedMessageRendererProps {
  msgType: string | null;
  body: string | null;
  mine: boolean;
  /** §11.3 / §6.3 — a viewer-level preference; the thread passes it down. */
  dataSaver?: boolean;
  onPressAction?: (action: string, payload: any) => void;
  /**
   * §19 — pressed when the viewer acknowledges an ANNOUNCEMENT that asked for
   * one. UNDEFINED MEANS THE SURFACE CANNOT ACKNOWLEDGE, and the button is not
   * drawn at all: until this prop existed the only mount passed nothing, so
   * the "Got it" button was rendered and inert on every announcement in the
   * app. A button that does nothing is worse than an absent one — so an
   * acknowledgement affordance now requires a handler to appear.
   */
  onAcknowledge?: (payload: any) => void;
  /** True once this viewer has acknowledged; the button becomes a statement. */
  acknowledged?: boolean;
}

/** True when this renderer knows the kind — the dispatcher asks first. */
export function rendersTypedKind(msgType: string | null | undefined): boolean {
  if (typeof msgType !== 'string') return false;
  return [
    ...TYPED_RENDERED_MSG_TYPES, // renderedKinds.ts — the §30A.16 header declares from the same list
  ].includes(msgType.toLowerCase() as (typeof TYPED_RENDERED_MSG_TYPES)[number]);
}

const ALBUM_GAP = 3;

function MessageAlbum({ assets, caption, mine }: { assets: Array<{ url?: string; thumbnailUrl?: string; mediaType?: string }>; caption?: string; mine: boolean }) {
  const [expanded, setExpanded] = React.useState(false);
  const cell = Math.floor((useSharedCardWidth() - ALBUM_GAP) / 2);
  const ink = useTicketInk(mine);
  const safeAssets = assets.filter(asset => asset && typeof asset === 'object').map(asset => ({
    uri: messageTreeMediaOrNull(asset.url), thumbnail: messageTreeMediaOrNull(asset.thumbnailUrl), mediaType: asset.mediaType,
  }));
  const photos = safeAssets.filter(asset => asset.uri && !refPlaysAsVideo(asset.uri, { mediaType: asset.mediaType })).map(asset => asset.uri!);
  return <MessageTicket mine={mine} testID="telegraph-kind-album" bare>
    <View style={s.albumGrid}>
      {(expanded ? safeAssets : safeAssets.slice(0, 4)).map((asset, index) => (
        <ContentMedia key={`${asset.uri}-${index}`} uri={messageTreeMediaOrNull(asset.uri)} thumbnailUri={asset.thumbnail} mediaType={asset.mediaType} photos={photos}
          style={{ width: cell, height: cell }} alt={`Album item ${index + 1} of ${assets.length}`} />
      ))}
    </View>
    <View style={s.albumFoot}>
      <Images size={16} strokeWidth={2.2} color={ink.quiet} />
      <Text style={[s.small, s.grow, { color: ink.quiet }]}>Album · {assets.length}</Text>
      {!expanded && assets.length > 4 ? <Pressable accessibilityRole="button" accessibilityLabel={`Show all ${assets.length} album items`} onPress={() => setExpanded(true)} hitSlop={6}
        style={[s.albumMore, { backgroundColor: ink.fill }]}>
        <Text style={[s.button, { color: ink.words }]}>+{assets.length - 4} more</Text>
      </Pressable> : null}
    </View>
    {caption ? <Text style={[s.albumCaption, { color: ink.words }]}>{caption}</Text> : null}
  </MessageTicket>;
}

export function TypedMessageRenderer({
  msgType,
  body,
  mine,
  dataSaver = false,
  onPressAction,
  onAcknowledge,
  acknowledged = false,
}: TypedMessageRendererProps) {
  'use no memo'; const palette = useTelegraphPalette();
  const reduceMotion = useReducedMotionSetting();
  const ink = useTicketInk(mine); const mediaWidth = useSharedCardWidth();
  const envelope = parseKindEnvelope(msgType, body);

  if (!envelope) return <TicketNote mine={mine} text="Message" testID="telegraph-typed-unreadable" />;

  const p = envelope.payload ?? {};

  switch (envelope.kind as EnvelopeKind) {
    case 'LOCATION':
      return <LocationMessage payload={p} mine={mine} />;

    case 'ACTION':
      return (
        // §8.2: a proposal, never a done deed, until someone confirms, and
        // the confirm control appears only where a confirm can actually
        // happen. It used to be drawn unconditionally over an optional
        // `onPressAction` that the conversation screen never passed, so
        // "Confirm" was inert on every ACTION message in the app. The
        // handler is still not wired on that screen (an ACTION typed message
        // carries no command id for /telegraph/commands/:id/confirm-action
        // to execute), and this is what saying so looks like.
        <MessageTicket mine={mine} testID="telegraph-kind-action" kind="Action" KindIcon={CalendarCheck} title={p.title} facts={[prettyAction(p.action)]}
          action={onPressAction ? { label: 'Confirm', Icon: Check, accessibilityLabel: `Confirm ${prettyAction(p.action)}`, onPress: () => onPressAction(p.action, p), testID: 'telegraph-kind-action-confirm' } : null}
        >
          {onPressAction ? null : (
            <Text style={[s.small, { color: ink.quiet }]} testID="telegraph-kind-action-unconfirmable">
              Confirmation is not available on this screen
            </Text>
          )}
        </MessageTicket>
      );

    case 'ANNOUNCEMENT':
      return (
        // §19 — the button appears only when the surface can actually write
        // the acknowledgement. `onAcknowledge` undefined used to still draw
        // it, and every mount in the app left it undefined.
        <MessageTicket mine={mine} testID="telegraph-kind-announcement" kind="Announcement" KindIcon={Megaphone} title={p.title} caption={p.body}
          action={p.requiresAcknowledgement && !acknowledged && onAcknowledge
            ? { label: 'Got it', Icon: Check, accessibilityLabel: 'Acknowledge announcement', onPress: () => onAcknowledge(p), testID: 'telegraph-kind-announcement-ack' } : null}
        >
          {p.requiresAcknowledgement && acknowledged ? (
            <Text style={[s.small, { color: ink.quiet }]} testID="telegraph-kind-announcement-acked">
              Acknowledged
            </Text>
          ) : null}
          {p.requiresAcknowledgement && !acknowledged && !onAcknowledge ? (
            <Text style={[s.small, { color: ink.quiet }]} testID="telegraph-kind-announcement-ack-unavailable">
              Acknowledgement is not available on this screen
            </Text>
          ) : null}
        </MessageTicket>
      );

    case 'SAFETY':
      return (
        <View style={[s.safety, { width: mediaWidth, backgroundColor: palette.attentionSoft }]} testID="telegraph-kind-safety">
          {/* §11.1: the attention colour is reserved for safety. This is it. */}
          <View style={s.safetyHead}>
            <ShieldAlert size={18} strokeWidth={2.4} color={palette.attention} />
            <Text style={[s.button, { color: palette.attentionText }]}>{safetyWord(p.kind)}</Text>
          </View>
          <Text style={[s.title, { color: palette.recvText }]}>{p.label}</Text>
          {p.approximateLabel ? <Text style={[s.body, { color: palette.recvText }]}>{p.approximateLabel}</Text> : null}
          {p.note ? <Text style={[s.body, { color: palette.recvText }]}>{p.note}</Text> : null}
        </View>
      );

    case 'GIF': {
      return (
        <MessageTicket mine={mine} testID="telegraph-kind-gif" bare>
          {p.provider==='giphy'&&p.providerId?<ProviderGifMedia providerId={p.providerId} reduceMotion={reduceMotion} dataSaver={dataSaver} style={{width:mediaWidth,height:180}} textStyle={gifText(ink)}/>:<GifMessageMedia url={p.url} stillUrl={p.stillUrl} altText={p.altText} reduceMotion={reduceMotion}
            dataSaver={dataSaver} style={{ width: mediaWidth, height: 180 }} textStyle={gifText(ink)} />}
          <View style={s.albumFoot}>
            <ImageIcon size={16} strokeWidth={2.2} color={ink.quiet} />
            <Text style={[s.small, { color: ink.quiet }]}>GIF</Text>
            {p.provider ? <Text style={[s.small, { color: ink.quiet }]}>via {p.provider}</Text> : null}
          </View>
        </MessageTicket>
      );
    }

    // §6.3 — waveform, seek, playback speed. The player owns its own state and
    // its own signed-URL hydration; this switch only hands it the payload.
    case 'VOICE':
      return (
        <VoiceMessagePlayer
          url={messageTreeMediaOrNull(p.url) ?? ''}
          durationSeconds={p.durationSeconds}
          waveform={p.waveform}
          mine={mine}
        />
      );

    case 'MEDIA_ALBUM':
      return <MessageAlbum key={body} assets={Array.isArray(p.assets) ? p.assets : []} caption={p.caption} mine={mine} />;

    case 'MEMORY_NOTE':
      return (
        <MessageTicket mine={mine} testID="telegraph-kind-memory-note" kind="Memory note" KindIcon={NotebookPen} title={p.text} titleLines={6}
          facts={[p.occurredAt ? String(p.occurredAt).slice(0, 10) : null,
            Array.isArray(p.mediaAssetIds) && p.mediaAssetIds.length > 0 ? `${p.mediaAssetIds.length} item(s)` : null]} />
      );

    default:
      return <TicketNote mine={mine} text="Message" testID="telegraph-typed-unknown" />;
  }
}

/** A share with an end that has passed, or that cannot be read, is over. One without an end is a place somebody sent, and stays. */
export function locationEnded(expiresAt: unknown, now: number): boolean {
  return expiresAt != null && !(typeof expiresAt === 'string' && Date.parse(expiresAt) > now);
}

/** What stands in place of a share that is over. The server's stand-in for one that it could not check has the start of
 * time as its end, and does not say that the share has ended. */
export function endedLocationText(p: { label?: unknown; expiresAt?: unknown } | null | undefined): string {
  return typeof p?.expiresAt === 'string' && Date.parse(p.expiresAt) === 0 && p.label === 'Location shared' ? 'Location shared' : 'Location shared, ended';
}

function LocationMessage({ payload: p, mine }: { payload: Record<string, any>; mine: boolean }) {
  'use no memo'; const now = useDeadlineClock([typeof p.expiresAt === 'string' ? p.expiresAt : null]);
  if (locationEnded(p.expiresAt, now)) return <TicketNote mine={mine} dashed text={endedLocationText(p)} testID="telegraph-kind-location" />;
  // Asked again when it is pressed: the press can arrive after the end.
  const directions = () => { const destination = locationDestination(p); if (destination) void openMapsNavigation(destination); };
  return (
    <MessageTicket mine={mine} testID="telegraph-kind-location" kind="Location" KindIcon={MapPin} title={p.label}
      // §4.3: the precision the SENDER chose is shown, not inferred.
      facts={[p.approximateLabel, precisionWord(p.precision)]} caption={p.caption}
      action={locationDestination(p, now) ? { label: 'Directions', Icon: Navigation, accessibilityLabel: `Directions to ${p.label}`, onPress: directions, testID: 'telegraph-kind-location-directions' } : null}
    />
  );
}

/**
 * §8.1 / §1.3 Act — a LOCATION message becomes navigation.
 *
 * What is handed to the maps app is exactly what the SENDER shared, at the
 * precision they chose: coordinates only when they shared an EXACT location
 * (an exact share is opt-in per message, §4.3), otherwise the label they wrote,
 * as a place-name search. Nothing finer is invented, and nothing is posted —
 * starting navigation declares no status (§9.1).
 */
export function locationDestination(p: unknown, nowMs: number = Date.now()): MapsPlace | null {
  const o = p !== null && typeof p === 'object' ? (p as Record<string, unknown>) : null;
  const label = typeof o?.label === 'string' ? o.label.trim() : '';
  if (!label || locationEnded(o?.expiresAt, nowMs)) return null;
  const exact = o?.precision === 'exact' && typeof o.lat === 'number' && typeof o.lng === 'number'
    && Number.isFinite(o.lat) && Number.isFinite(o.lng);
  const area = typeof o?.approximateLabel === 'string' && o.approximateLabel.trim() ? o.approximateLabel.trim() : null;
  return exact
    ? { name: label, lat: o!.lat as number, lng: o!.lng as number }
    : { name: label, city: area };
}

function precisionWord(p: unknown): string {
  switch (p) {
    case 'exact':
      return 'Exact location';
    case 'venue':
      return 'Venue';
    default:
      return 'Approximate area';
  }
}

function safetyWord(kind: unknown): string {
  switch (kind) {
    case 'need_help':
      return 'Needs help';
    case 'all_clear':
      return 'All clear';
    case 'heads_up':
      return 'Heads up';
    default:
      return 'Check-in';
  }
}

function prettyAction(a: unknown): string {
  if (typeof a !== 'string') return 'Action';
  return a
    .toLowerCase()
    .split('_')
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

const gifText = (ink: TicketInk) => ({ ...say.small, color: ink.quiet });

const s = StyleSheet.create({
  small: { ...say.small },
  button: { ...say.button },
  body: { ...say.body },
  title: { ...say.title },
  grow: { flex: 1 },
  albumGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: ALBUM_GAP },
  albumFoot: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, paddingVertical: 6 },
  albumMore: { minHeight: 34, borderRadius: 17, justifyContent: 'center', paddingHorizontal: 12 },
  albumCaption: { ...say.body, paddingHorizontal: 16, paddingBottom: 14 },
  safety: { maxWidth: '100%', borderRadius: corner.ticket, paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  safetyHead: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 2 },
});

export default TypedMessageRenderer;
