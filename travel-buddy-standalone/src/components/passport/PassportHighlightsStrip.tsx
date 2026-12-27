import { POST_REFERENCE_MEDIA_TYPE } from '../../services/postDestinations.ts';
import { ImagePressable } from '../ui/ImagePressable.tsx';
import { PostReferenceCover } from '../PostReferenceCard.tsx';
/**
 * PassportHighlightsStrip — Travel highlights in passport document style.
 * Shows highlight circles as travel-memory bubbles. Wraps existing highlight
 * viewer/composer behaviour — no backend logic changes.
 */
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
} from 'react-native';
import { Plus } from 'lucide-react-native';
import { PP, PP_LABEL } from '../../theme/passportTokens.ts';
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

const BUBBLE_SIZE = 62;
const RING_WIDTH = 2;
const RING_GAP = 2;
const OUTER = BUBBLE_SIZE + (RING_WIDTH + RING_GAP) * 2;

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
  return (
    <ImagePressable accessibilityRole="button"
      style={({ pressed }) => [b.outer, pressed && { opacity: 0.8 }]}
      onPress={onPress}
      accessibilityLabel="View highlight"
    >
      {/* Ring */}
      <View style={[b.ring, isUnviewed ? b.ringActive : b.ringViewed]} />
      {/* Bubble — src is post-media, a private bucket, so it must go through
          the signed-URL hydration layer (DisplayMediaImage/useHydratedMedia)
          rather than binding straight to <Image>. */}
      <View style={b.bubble}>
        {highlight.mediaType === POST_REFERENCE_MEDIA_TYPE ? <PostReferenceCover uri={highlight.mediaUrl} /> : <MemoryCover uri={highlight.mediaUrl} mediaType={highlight.mediaType} posterUri={highlight.thumbnailUrl} style={StyleSheet.absoluteFill} small><DisplayMediaImage
          uri={src}
          width={BUBBLE_SIZE}
          height={BUBBLE_SIZE}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          fallback={<View style={[StyleSheet.absoluteFill, b.placeholderBg]} />}
          testID="highlight-bubble-image"
        /></MemoryCover>}
      </View>
    </ImagePressable>
  );
}

function AddBubble({ onPress }: { onPress?: () => void }) {
  return (
    <Pressable accessibilityRole="button" style={b.addOuter} onPress={onPress} accessibilityLabel="Add highlight">
      <View style={b.addBubble}>
        <Plus size={22} color={PP.inkMuted} strokeWidth={1.8} />
      </View>
    </Pressable>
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
        <Text style={s.sectionTitle}>TRAVEL HIGHLIGHTS</Text>
        {hasAny ? (
          <Text style={s.count}>{highlights.length}</Text>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.rail}
      >
        {/* Existing highlights */}
        {highlights.map((h, i) => (
          <HighlightBubble
            key={h.id}
            highlight={h}
            isUnviewed={hasActive && !allViewed}
            onPress={() => onHighlightPress?.(i)}
          />
        ))}

        {/* Add new (owner only) */}
        {isOwner ? (
          <AddBubble onPress={onAddHighlight} />
        ) : null}

        {/* The read failed: say so, and offer it again. Never the invitation. */}
        {isOwner && !hasAny && unreadable ? (
          <View style={s.emptyHint} testID="passport-highlights-unreadable">
            <Text style={s.emptyText}>Couldn{'\u2019'}t load your highlights.</Text>
            {onRetry ? (
              <Pressable onPress={onRetry} testID="passport-highlights-retry" accessibilityRole="button" hitSlop={8}>
                <Text style={s.retryText}>Try again</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Empty state for owner with no highlights */}
        {isOwner && !hasAny && !unreadable ? (
          <View style={s.emptyHint}>
            <Text style={s.emptyText}>
              Share travel moments as highlights — they expire in 3–48 hours
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const b = StyleSheet.create({
  outer: {
    width: OUTER, height: OUTER,
    alignItems: 'center', justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    width: OUTER, height: OUTER,
    borderRadius: OUTER / 2,
    borderWidth: RING_WIDTH,
  },
  ringActive: { borderColor: PP.gold },
  ringViewed: { borderColor: PP.borderLight },
  bubble: {
    width: BUBBLE_SIZE, height: BUBBLE_SIZE,
    borderRadius: BUBBLE_SIZE / 2,
    overflow: 'hidden',
    borderWidth: 2, borderColor: PP.paper,
    backgroundColor: PP.paperDeep,
  },
  placeholderBg: { backgroundColor: PP.paperDeep },

  addOuter: {
    width: OUTER, height: OUTER,
    alignItems: 'center', justifyContent: 'center',
  },
  addBubble: {
    width: BUBBLE_SIZE, height: BUBBLE_SIZE,
    borderRadius: BUBBLE_SIZE / 2,
    borderWidth: 1.5, borderColor: PP.borderLight, borderStyle: 'dashed',
    backgroundColor: PP.paperDeep,
    alignItems: 'center', justifyContent: 'center',
  },
});

const s = StyleSheet.create({
  section: { paddingBottom: 4 },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, marginBottom: 10,
  },
  sectionTitle: { ...PP_LABEL, fontSize: 10, letterSpacing: 2, color: PP.ink },
  count: {
    backgroundColor: PP.paperDeep,
    borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2,
    fontFamily: 'Courier', fontSize: 9, color: PP.inkMuted,
    overflow: 'hidden',
  },
  rail: {
    paddingLeft: 16, paddingRight: 16,
    gap: 10, alignItems: 'center',
  },
  emptyHint: {
    width: 200,
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 8,
  },
  emptyText: {
    fontSize: 12, color: PP.inkMuted,
    textAlign: 'center', lineHeight: 16,
  },
  retryText: {
    fontSize: 12, color: PP.ink, fontWeight: '700',
    textAlign: 'center', marginTop: 4,
  },
});
