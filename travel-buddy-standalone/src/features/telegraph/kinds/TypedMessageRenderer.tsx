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
import { space, radius, type as t } from '../../../theme/tokens.ts';
import { useReducedMotionSetting } from '../../wall/hooks/useReducedMotionSetting.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { parseKindEnvelope, type EnvelopeKind } from './kindsApi.ts'; import { TYPED_RENDERED_MSG_TYPES } from './renderedKinds.ts'; // census-telegraph T431: one list for this dispatch and the capability header
import { VoiceMessagePlayer } from '../voice/VoiceMessagePlayer.tsx'; import { openMapsNavigation, type MapsPlace } from '../../../lib/maps.ts'; import { codeLabel, formatStoredDay, tr } from '../../../i18n/index.ts'; import { ownWords } from './ownWords.ts'; // §8.1 navigate — shares a line so nothing below moves
const CARD_MAX_WIDTH = 280; // census-telegraph cites :33/:65/:129/:164 — the blank line that was here paid for the import above, so nothing below shifts.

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

function MessageAlbum({ assets, caption, styles }: { assets: Array<{ url?: string; thumbnailUrl?: string; mediaType?: string }>; caption?: string; styles: ReturnType<typeof makeStyles> }) {
  const [expanded, setExpanded] = React.useState(false);
  const safeAssets = assets.filter(asset => asset && typeof asset === 'object').map(asset => ({
    uri: messageTreeMediaOrNull(asset.url), thumbnail: messageTreeMediaOrNull(asset.thumbnailUrl), mediaType: asset.mediaType,
  }));
  const photos = safeAssets.filter(asset => asset.uri && !refPlaysAsVideo(asset.uri, { mediaType: asset.mediaType })).map(asset => asset.uri!);
  return <View style={styles.wrap} testID="telegraph-kind-album">
    <Text style={styles.kindWord}>{tr('telegraph.album', { count: assets.length })}</Text>
    <View style={styles.albumGrid}>
      {(expanded ? safeAssets : safeAssets.slice(0, 4)).map((asset, index) => (
        <ContentMedia key={`${asset.uri}-${index}`} uri={messageTreeMediaOrNull(asset.uri)} thumbnailUri={asset.thumbnail} mediaType={asset.mediaType} photos={photos}
          style={[styles.albumCell, { width: 110, height: 110 }]} alt={tr('telegraph.albumItemOf', { index: index + 1, count: assets.length })} />
      ))}
    </View>
    {!expanded && assets.length > 4 ? <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.showAllAlbumItems', { count: assets.length })} onPress={() => setExpanded(true)}>
      <Text style={styles.meta}>{tr('telegraph.more', { count: assets.length - 4 })}</Text>
    </Pressable> : null}
    {caption ? <Text style={styles.caption}>{caption}</Text> : null}
  </View>;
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
  const styles = React.useMemo(() => makeStyles(palette), [palette]);
  const envelope = parseKindEnvelope(msgType, body);

  if (!envelope) {
    return (
      <View style={styles.wrap} testID="telegraph-typed-unreadable">
        <Text style={styles.meta}>{tr('telegraph.aMessage')}</Text>
      </View>
    );
  }

  const p = envelope.payload ?? {};

  switch (envelope.kind as EnvelopeKind) {
    case 'LOCATION':
      return (
        <View style={styles.wrap} testID="telegraph-kind-location">
          <Text style={styles.kindWord}>{tr('telegraph.location')}</Text>
          <Text style={styles.title}>{p.label}</Text>
          {p.approximateLabel ? <Text style={styles.subtitle}>{p.approximateLabel}</Text> : null}
          {/* §4.3: the precision the SENDER chose is shown, not inferred. */}
          <Text style={styles.meta}>{precisionWord(p.precision)}</Text>
          {p.caption ? <Text style={styles.caption}>{p.caption}</Text> : null}{locationDestination(p) ? (<Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.directionsTo', { label: p.label })} onPress={() => openMapsNavigation(locationDestination(p)!)} style={styles.actionButton} testID="telegraph-kind-location-directions"><Text style={styles.actionButtonText}>{tr('telegraph.directions')}</Text></Pressable>) : null}
        </View>
      );

    case 'ACTION':
      return (
        <View style={styles.wrap} testID="telegraph-kind-action">
          <Text style={styles.kindWord}>{tr('telegraph.action')}</Text>
          <Text style={styles.title}>{ownWords(p.title)}</Text>
          <Text style={styles.meta}>{prettyAction(p.action)}</Text>
          {/*
            §8.2: a proposal, never a done deed, until someone confirms — and
            the confirm control appears only where a confirm can actually
            happen. It used to be drawn unconditionally over an optional
            `onPressAction` that the conversation screen never passed, so
            "Confirm" was inert on every ACTION message in the app. The
            handler is still not wired on that screen (an ACTION typed message
            carries no command id for /telegraph/commands/:id/confirm-action
            to execute), and this is what saying so looks like.
          */}
          {onPressAction ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.confirm', { action: prettyAction(p.action) })}
              onPress={() => onPressAction(p.action, p)}
              style={styles.actionButton}
              testID="telegraph-kind-action-confirm"
            >
              <Text style={styles.actionButtonText}>{tr('common.confirm')}</Text>
            </Pressable>
          ) : (
            <Text style={styles.caption} testID="telegraph-kind-action-unconfirmable">
              {tr('telegraph.confirmationNotAvailableScreen')}
            </Text>
          )}
        </View>
      );

    case 'ANNOUNCEMENT':
      return (
        <View style={styles.announcement} testID="telegraph-kind-announcement">
          <Text style={styles.kindWord}>{tr('telegraph.announcement')}</Text>
          <Text style={styles.title}>{p.title}</Text>
          {p.body ? <Text style={styles.caption}>{p.body}</Text> : null}
          {p.requiresAcknowledgement && acknowledged ? (
            <Text style={styles.caption} testID="telegraph-kind-announcement-acked">
              {tr('telegraph.acknowledged')}
            </Text>
          ) : null}
          {/*
            §19 — the button appears only when the surface can actually write
            the acknowledgement. `onAcknowledge` undefined used to still draw
            it, and every mount in the app left it undefined.
          */}
          {p.requiresAcknowledgement && !acknowledged && onAcknowledge ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.acknowledgeAnnouncement')}
              onPress={() => onAcknowledge(p)}
              style={styles.actionButton}
              testID="telegraph-kind-announcement-ack"
            >
              <Text style={styles.actionButtonText}>{tr('common.gotIt')}</Text>
            </Pressable>
          ) : null}
          {p.requiresAcknowledgement && !acknowledged && !onAcknowledge ? (
            <Text style={styles.caption} testID="telegraph-kind-announcement-ack-unavailable">
              {tr('telegraph.acknowledgementNotAvailableScreen')}
            </Text>
          ) : null}
        </View>
      );

    case 'SAFETY':
      return (
        <View style={styles.safety} testID="telegraph-kind-safety">
          {/* §11.1: the attention colour is reserved for safety. This is it. */}
          <Text style={styles.safetyWord}>{safetyWord(p.kind)}</Text>
          <Text style={styles.title}>{ownWords(p.label)}</Text>
          {p.approximateLabel ? <Text style={styles.subtitle}>{p.approximateLabel}</Text> : null}
          {p.note ? <Text style={styles.caption}>{p.note}</Text> : null}
        </View>
      );

    case 'GIF': {
      return (
        <View style={styles.wrap} testID="telegraph-kind-gif">
          <Text style={styles.kindWord}>{tr('telegraph.gif')}</Text>
          {p.provider==='giphy'&&p.providerId?<ProviderGifMedia providerId={p.providerId} reduceMotion={reduceMotion} dataSaver={dataSaver} style={[styles.gif,{width:CARD_MAX_WIDTH-space.md*2,height:160}]} textStyle={styles.meta}/>:<GifMessageMedia url={p.url} stillUrl={p.stillUrl} altText={p.altText} reduceMotion={reduceMotion} dataSaver={dataSaver}
            style={[styles.gif, { width:CARD_MAX_WIDTH - space.md * 2, height:160 }]} textStyle={styles.meta} />}
          {p.provider ? <Text style={styles.meta}>{tr('telegraph.via', { provider: p.provider })}</Text> : null}
        </View>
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
      return <MessageAlbum key={body} assets={Array.isArray(p.assets) ? p.assets : []} caption={p.caption} styles={styles} />;

    case 'MEMORY_NOTE':
      return (
        <View style={styles.wrap} testID="telegraph-kind-memory-note">
          <Text style={styles.kindWord}>{tr('telegraph.memoryNote')}</Text>
          {p.text ? <Text style={styles.title}>{p.text}</Text> : null}
          {p.occurredAt ? <Text style={styles.meta}>{formatStoredDay(String(p.occurredAt).slice(0, 10))}</Text> : null}
          {Array.isArray(p.mediaAssetIds) && p.mediaAssetIds.length > 0 ? (
            <Text style={styles.meta}>{tr('telegraph.itemS', { count: p.mediaAssetIds.length })}</Text>
          ) : null}
        </View>
      );

    default:
      return (
        <View style={styles.wrap} testID="telegraph-typed-unknown">
          <Text style={styles.meta}>{tr('telegraph.aMessage')}</Text>
        </View>
      );
  }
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
  if (!label) return null;
  // A scoped share that has ENDED is not sharing its coordinates any more: only
  // the label is handed on (verifier, T6's gap).
  const endsMs = typeof o?.expiresAt === 'string' ? Date.parse(o.expiresAt) : NaN;
  const ended = Number.isFinite(endsMs) && endsMs <= nowMs;
  const exact = !ended && o?.precision === 'exact' && typeof o.lat === 'number' && typeof o.lng === 'number'
    && Number.isFinite(o.lat) && Number.isFinite(o.lng);
  const area = typeof o?.approximateLabel === 'string' && o.approximateLabel.trim() ? o.approximateLabel.trim() : null;
  return exact
    ? { name: label, lat: o!.lat as number, lng: o!.lng as number }
    : { name: label, city: area };
}

function precisionWord(p: unknown): string {
  switch (p) {
    case 'exact':
      return tr('telegraph.exactLocation');
    case 'venue':
      return tr('telegraph.venue');
    default:
      return tr('telegraph.approximateArea');
  }
}

function safetyWord(kind: unknown): string {
  switch (kind) {
    case 'need_help':
      return tr('telegraph.needsHelp');
    case 'all_clear':
      return tr('telegraph.allClear');
    case 'heads_up':
      return tr('telegraph.headsUp');
    default:
      return tr('telegraph.checkIn');
  }
}

function prettyAction(a: unknown): string {
  return typeof a === 'string' ? codeLabel(a.toLowerCase()) : tr('telegraph.anAction');
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    wrap: {
      maxWidth: CARD_MAX_WIDTH,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: p.recvBorder,
      backgroundColor: p.surfaceRaised,
      padding: space.md,
      gap: 4,
    },
    announcement: {
      maxWidth: CARD_MAX_WIDTH,
      borderRadius: radius.md,
      borderStartWidth: 3,
      borderStartColor: p.operational,
      borderWidth: 1,
      borderColor: p.recvBorder,
      backgroundColor: p.surfaceRaised,
      padding: space.md,
      gap: 4,
    },
    safety: {
      maxWidth: CARD_MAX_WIDTH,
      borderRadius: radius.md,
      borderWidth: 2,
      borderColor: p.attention,
      backgroundColor: p.surfaceRaised,
      padding: space.md,
      gap: 4,
    },
    kindWord: { ...t.small, color: p.mute, letterSpacing: 0.5 },
    safetyWord: { ...t.small, color: p.attention, fontWeight: '800', letterSpacing: 0.5 },
    title: { ...t.body, color: p.recvText, fontWeight: '700' },
    subtitle: { ...t.small, color: p.mute },
    caption: { ...t.small, color: p.recvText },
    meta: { ...t.small, color: p.mute },
    gif: { borderRadius: radius.sm, marginVertical: 4 },
    albumGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginVertical: 4 },
    albumCell: { borderRadius: radius.sm },
    actionButton: {
      alignSelf: 'flex-start',
      marginTop: 4,
      paddingHorizontal: space.md,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: p.operational,
    },
    actionButtonText: { ...t.small, color: p.operationalOn, fontWeight: '700' },
  });
}

export default TypedMessageRenderer;
