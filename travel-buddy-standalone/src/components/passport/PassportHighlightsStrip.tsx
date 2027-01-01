import { POST_REFERENCE_MEDIA_TYPE } from '../../services/postDestinations.ts';
import { ImagePressable } from '../ui/ImagePressable.tsx';
import { PostReferenceCover } from '../PostReferenceCard.tsx';
/**
 * PassportHighlightsStrip — Travel highlights on the owner's or a visitor's Passport.
 * Each highlight is a standing photo card; one that was not seen yet has the orange
 * frame. Wraps existing highlight viewer/composer behaviour — no backend logic changes.
 */
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
} from 'react-native';
import { ImageOff, Plus } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { spokenValue } from '../../lib/spokenValue.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { CityPhoto, SHADES } from '../ui/CityPhoto.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx'; import { MemoryCover } from '../ui/MemoryCover.tsx';

interface Highlight {
  id: string;
  thumbnailUrl?: string | null;
  mediaType?: string | null;
  mediaUrl?: string | null;
  caption?: string | null;
}

interface Props {
  highlights: Highlight[];
  hasActive: boolean;
  allViewed: boolean;
  isOwner?: boolean;
  onHighlightPress?: (index: number) => void;
  onAddHighlight?: () => void;
  /**
   * §28.11. True when the owner's own Highlights could not be READ. An empty
   * `highlights` is then "we could not find out", and the empty-state
   * invitation below would tell the owner they have none.
   */
  unreadable?: boolean;
  onRetry?: () => void;
}

const CARD_W = 138;
const CARD_H = 190;
const FRAME = 3;

function HighlightBubble({
  highlight,
  isUnviewed,
  onPress,
}: {
  highlight: Highlight;
  isUnviewed: boolean;
  onPress?: () => void;
}) {
  const src = highlight.thumbnailUrl ?? highlight.mediaUrl ?? null;
  const caption = highlight.caption?.trim();
  return (
    <ImagePressable accessibilityRole="button"
      style={({ pressed }) => [b.outer, isUnviewed && b.unviewed, pressed && s.pressed]}
      onPress={onPress}
      accessibilityLabel="View highlight" accessibilityValue={spokenValue(caption)}
    >
      {/* src is post-media, a private bucket, so it must go through
          the signed-URL hydration layer (DisplayMediaImage/useHydratedMedia)
          rather than binding straight to <Image>. */}
      <View style={b.photo}>
        {highlight.mediaType === POST_REFERENCE_MEDIA_TYPE ? <PostReferenceCover uri={highlight.mediaUrl} /> : <MemoryCover uri={highlight.mediaUrl} mediaType={highlight.mediaType} posterUri={highlight.thumbnailUrl} style={StyleSheet.absoluteFill}><DisplayMediaImage
          uri={src}
          width={CARD_W}
          height={CARD_H}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          fallback={<View style={[StyleSheet.absoluteFill, b.placeholder]}><ImageOff size={26} color={brand.onInk} strokeWidth={2} /></View>}
          testID="highlight-bubble-image"
        /></MemoryCover>}
        {caption ? (
          <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={[StyleSheet.absoluteFill, b.captionBox]} pointerEvents="none">
            <Text style={b.caption} numberOfLines={3}>{caption}</Text>
          </LinearGradient>
        ) : null}
      </View>
    </ImagePressable>
  );
}

export function PassportHighlightsStrip({
  highlights, hasActive, allViewed, isOwner, onHighlightPress, onAddHighlight, unreadable = false, onRetry,
}: Props) {
  const hasAny = highlights.length > 0;

  if (!hasAny && !isOwner) return null;

  return (
    <View style={s.section}>
      <View style={s.header}>
        {/* The one headline that hangs on this page is the story's. */}
        <Text style={s.title} accessibilityRole="header">Travel highlights</Text>
        {hasAny ? <Text style={s.count}>{highlights.length}</Text> : null}
        {/* Without a highlight the card below is the button, so that there is one way to add and it is large. */}
        {isOwner && (hasAny || unreadable) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add highlight"
            onPress={onAddHighlight}
            style={({ pressed }) => [s.add, pressed && s.pressed]}
          >
            <Plus size={24} color={brand.ink} strokeWidth={2.4} />
          </Pressable>
        ) : null}
      </View>
      {hasAny ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
          {highlights.map((h, i) => (
            <HighlightBubble
              key={h.id}
              highlight={h}
              isUnviewed={hasActive && !allViewed}
              onPress={() => onHighlightPress?.(i)}
            />
          ))}
        </ScrollView>
      ) : unreadable ? (
        <View style={s.unreadable} testID="passport-highlights-unreadable">
          <Text style={s.unreadableText}>Couldn{'\u2019'}t load your highlights.</Text>
          {onRetry ? (
            <Pressable onPress={onRetry} testID="passport-highlights-retry" accessibilityRole="button" hitSlop={8}
              style={({ pressed }) => [s.retry, pressed && s.pressed]}>
              <Text style={s.retryText}>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Add highlight" accessibilityHint="Share travel moments as highlights for 3 to 48 hours."
          onPress={onAddHighlight} style={({ pressed }) => [s.emptyPress, pressed && s.pressed]}>
          <CityPhoto scene="boat" width={900} height={640} style={s.empty}>
            <Text style={s.emptyText}>Share travel moments as highlights for 3 to 48 hours.</Text>
            <View style={s.emptyAdd}>
              <Plus size={18} color={brand.ink} strokeWidth={2.5} />
              <Text style={s.emptyAddText}>Add a highlight</Text>
            </View>
          </CityPhoto>
        </Pressable>
      )}
    </View>
  );
}

const b = StyleSheet.create({
  outer: { padding: FRAME, borderRadius: corner.tile + FRAME * 2, borderWidth: FRAME, borderColor: 'transparent' },
  unviewed: { borderColor: brand.orange },
  photo: { width: CARD_W, height: CARD_H, borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.ink },
  placeholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  captionBox: { justifyContent: 'flex-end', padding: 14 },
  caption: { ...voice.button, fontSize: 15, lineHeight: 19, color: brand.paper },
});

const s = StyleSheet.create({
  section: { marginTop: 36, gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20, minHeight: 48 },
  title: { ...voice.section, color: brand.ink, flexShrink: 1 },
  count: { ...voice.card, color: brand.secondary, fontVariant: ['tabular-nums'], flexGrow: 1 },
  add: {
    width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.orange,
    alignItems: 'center', justifyContent: 'center', marginLeft: 'auto',
  },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  // The room for the frame is there on every card, so a card keeps its place when its frame goes.
  rail: { paddingHorizontal: 16 - FRAME * 2, gap: 4 },
  unreadable: { marginHorizontal: 16, padding: 22, gap: 16, borderRadius: corner.tile, backgroundColor: brand.soft, alignItems: 'flex-start' },
  unreadableText: { ...voice.card, color: brand.ink },
  retry: { minHeight: 50, paddingHorizontal: 22, borderRadius: 25, justifyContent: 'center', backgroundColor: brand.ink },
  retryText: { ...voice.button, color: brand.paper },
  emptyPress: { marginHorizontal: 16 },
  empty: { minHeight: 250, borderRadius: corner.card, justifyContent: 'flex-end', alignItems: 'flex-start', padding: 20, gap: 16 },
  emptyText: { ...voice.card, color: brand.paper, maxWidth: 300 },
  emptyAdd: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 50, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 25, backgroundColor: brand.paper },
  emptyAddText: { ...voice.button, color: brand.ink, flexShrink: 1 },
});
