/**
 * DiscoveryEventPostCard — compact card for a "Live from events" post in Discovery.
 *
 * Receives a DiscoveryEventPost and renders:
 *   - Post content excerpt (up to 120 chars)
 *   - Optional media thumbnail
 *   - Venue/event label badge
 *   - Location city + recency label
 *   - Like count
 *
 * Navigates to /post/[id] on tap.
 * Visual reference: PostcardTile — same spacing/typography tokens but a different
 * data shape, so PostcardTile is NOT imported or wrapped here.
 */
import React from 'react';
import { ImagePressable } from '../ui/ImagePressable.tsx';
import { View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { MapPin, Music2 } from 'lucide-react-native';
import { StampIcon } from '../stamps/StampIcon.tsx';
import { LinearGradient } from 'expo-linear-gradient';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import type { DiscoveryEventPost } from '../../types/discovery.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';

// ── Helpers ───────────────────────────────────────────────────────────────────

function recencyLabel(createdAt: string): string {
  const diffMs = Date.now() - new Date(createdAt).getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d ago`;
}

function truncate(text: string, max = 120): string {
  if (text.length <= max) return text;
  return text.slice(0, max).trimEnd() + '…';
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  post: DiscoveryEventPost;
  /**
   * Called just before navigation when the card is tapped. The Discovery feed
   * rail uses it to report a 'discovery' rank outcome for this post; other
   * callers may omit it. Navigation happens regardless.
   */
  onOpen?: () => void;
}

export function DiscoveryEventPostCard({ post, onOpen }: Props) {
  'use no memo'; const thumbnail = post.mediaUrls[0] ?? null;
  const label = post.linkedEventTitle ?? post.venueLabel ?? post.venueName ?? null;

  return (
    <ImagePressable
      style={s.card}
      onPress={() => { onOpen?.(); router.push(`/post/${post.id}` as any); }}
      accessibilityRole="button"
      accessibilityLabel={`Post from ${label ?? 'event'}: ${truncate(post.content)}`} accessibilityValue={{ text: [post.locationCity, recencyLabel(post.createdAt), post.likeCount > 0 && `${post.likeCount} ${post.likeCount === 1 ? 'stamp' : 'stamps'}`].filter(Boolean).join(', ') }}
    >
      {/* The picture is the card, and the words lie on its foot. Without one the card is ink. The ticket says that it is from an event. */}
      <DisplayMediaImage
        uri={thumbnail}
        width={CARD_WIDTH}
        height={CARD_HEIGHT}
        style={s.picture}
        fallback={<View style={s.bare} />}
        alt={post.linkedEventTitle ?? post.venueLabel ?? 'Post media'}
      />
      {thumbnail && <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.74)', 'rgba(20,20,22,0.95)']} locations={[0.18, 0.52, 1]} style={StyleSheet.absoluteFill} pointerEvents="none" />}

      {(label || !thumbnail) && (
        <View style={s.ticket} pointerEvents="none"><TicketShape width={62} height={42} tilted /><View style={s.ticketIcon}><Music2 size={21} strokeWidth={2.2} color={brand.ink} /></View></View>
      )}

      <View style={s.body}>
        {label ? <Text style={s.label} numberOfLines={2}>{label}</Text> : null}

        {/* Content excerpt */}
        {post.content ? (
          <Text style={s.content} numberOfLines={3}>
            {truncate(post.content)}
          </Text>
        ) : null}

        {/* Footer row: city + recency + likes */}
        <View style={s.footer}>
          {post.locationCity ? (
            <View style={s.fact}>
              <MapPin size={14} strokeWidth={2.2} color={brand.accent} />
              <Text style={s.factText} numberOfLines={1}>{post.locationCity}</Text>
            </View>
          ) : null}
          <Text style={s.factText}>{recencyLabel(post.createdAt)}</Text>
          {post.likeCount > 0 ? (
            <View style={s.fact}>
              <StampIcon size={15} color={brand.paper} />
              <Text style={s.factText}>{post.likeCount}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </ImagePressable>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const CARD_WIDTH = 252, CARD_HEIGHT = 324;

const s = StyleSheet.create({
  card: { width: CARD_WIDTH, minHeight: CARD_HEIGHT, justifyContent: 'flex-end', borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.ink },
  picture: { ...StyleSheet.absoluteFillObject, width: CARD_WIDTH, height: '100%', backgroundColor: brand.ink },
  bare: { ...StyleSheet.absoluteFillObject, backgroundColor: brand.ink },
  ticket: { position: 'absolute', top: 20, left: 18, width: 62, height: 42 },
  ticketIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 18, paddingTop: 96, gap: 7 },
  label: { ...voice.card, color: brand.paper },
  content: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: '#E4E4E8' },
  footer: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 3, marginTop: 3 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
  factText: { flexShrink: 1, fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
});
