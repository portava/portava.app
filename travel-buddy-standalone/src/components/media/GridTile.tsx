/**
 * GridTile — grid cell for the two-column masonry Grid feed.
 *
 * Shows:
 *   - Static poster image (always present as fallback / for images)
 *   - Muted looping video autoplay when isVisible=true and item is a video
 *   - One line on the picture: the place, with the qualified view count at its end when present
 *   - Duration (top-left) of a video
 *   - The small verified stamp above the line, and the stamp button in the top-right corner
 *   - Processing overlay (spinner + status text) for in-progress uploads
 *
 * No play-button badge is rendered — video items autoplay while in view.
 *
 * Tapping calls onPress(item, index) — the parent decides how to navigate.
 * Memoized so scroll recycling does not re-render unchanged cells.
 */

import React, { memo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  PixelRatio,
  useWindowDimensions,
} from 'react-native';
import { Video } from 'expo-av';
import { LinearGradient } from 'expo-linear-gradient';
import { Eye, Play } from 'lucide-react-native';
import { ImagePressable } from '../ui/ImagePressable.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import type { MediaGridItem } from '../../types/media.ts';
import { brand, corner } from '../../theme/brand.ts';
import { avatar, color } from '../../theme/tokens.ts';
import { useSmartVideoFit } from '../../hooks/useSmartVideoFit.ts';
import { VerifiedLocationStamp } from './VerifiedLocationStamp.tsx';
import { StampButton } from '../stamps/StampButton.tsx';
import { useInViewAutoplay } from '../../hooks/useInViewAutoplay.ts';
import { useHydratedMedia } from '../../services/mediaUrl.ts';
import { hydratedMediaSource } from '../../services/mediaRequestSource.ts';
import { playbackUriState } from '../../services/playbackUri.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatViewCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/**
 * Pixel width to ask the private-media signer for, so a tile gets a rendition
 * of its own size instead of the uploaded original (an image post's poster is
 * the original, up to 4096 px on its long edge). The poster is drawn with
 * `cover`, so the width must also fill the tile's height at the image's
 * aspect ratio. Undefined keeps the original: when the item's dimensions are
 * unknown (cover could otherwise upscale) or when the original is no wider
 * than the rendition would be. Public URLs ignore it (DisplayMediaImage).
 */
export function posterRequestWidth(
  item: Pick<MediaGridItem, 'width' | 'height'>,
  cellWidth: number,
  cellHeight: number,
): number | undefined {
  if (!item.width || !item.height || item.width <= 0 || item.height <= 0 || cellWidth <= 0 || cellHeight <= 0) return undefined;
  const coverWidth = Math.max(cellWidth, (cellHeight * item.width) / item.height);
  const px = PixelRatio.getPixelSizeForLayoutSize(Math.ceil(coverWidth));
  return px < item.width ? px : undefined;
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface GridTileProps {
  item: MediaGridItem;
  index: number;
  cellWidth: number;
  cellHeight: number;
  onPress: (item: MediaGridItem, index: number) => void;
  /** True when the active grid shows at least half this tile. */
  isVisible?: boolean;
  /** Defer media work while preserving the tile size and accessible actions. */
  loadMedia?: boolean;
}

// ── Component ─────────────────────────────────────────────────────────────────

function GridTileInner({ item, index, cellWidth, cellHeight, onPress, isVisible = false, loadMedia = true }: GridTileProps) {
  const isVideo = item.mediaType === 'video';
  const isProcessing = item.processingStatus != null;
  const { resolved, sources } = useHydratedMedia(loadMedia && isVideo && !isProcessing ? [item.videoUrl] : []);
  const playback = playbackUriState(item.videoUrl, resolved);
  const videoUri = isVideo && !isProcessing && playback.state === 'ready' ? playback.uri : null;
  const showVideo = useInViewAutoplay(loadMedia && isVisible && isVideo && !isProcessing) && videoUri !== null;

  const posterUri = item.posterUrl ?? item.thumbnailUrl;
  const posterWidth = posterRequestWidth(item, cellWidth, cellHeight);
  const qualifiedViews = item.qualifiedViewCount > 0 ? item.qualifiedViewCount : item.viewCount; const [discWidth, setDiscWidth] = useState(DISC_IDLE_WIDTH); // census-media §40.14: the stamp disc's measured width

  const { fontScale } = useWindowDimensions();
  const { resizeMode, needsLetterbox, onReadyForDisplay } = useSmartVideoFit(cellWidth, cellHeight);

  return (
    <View style={[styles.cell, { width: cellWidth, height: cellHeight }]}>
      <ImagePressable style={StyleSheet.absoluteFill}
        onPress={() => onPress(item, index)}
        accessibilityRole="button" accessibilityState={{ busy: isProcessing }}
        accessibilityLabel={
          isVideo
            ? `Video${item.locationLabel ? ` from ${item.locationLabel}` : ''}`
            : `Photo${item.locationLabel ? ` from ${item.locationLabel}` : ''}`
        } accessibilityValue={spokenValue([isProcessing && (item.processingStatus === 'processing' ? 'Processing…' : 'Uploading…'), item.contentType, item.locationVerified && !!item.locationLabel && 'Verified location', isVideo && item.durationMs != null && formatDuration(item.durationMs), qualifiedViews > 0 && `${formatViewCount(qualifiedViews)} ${qualifiedViews === 1 ? 'view' : 'views'}`].filter(Boolean).join(', '))}
      >
        {loadMedia && (
          <DisplayMediaImage
            uri={posterUri}
            width={cellWidth}
            height={cellHeight}
            thumbnailWidth={posterWidth}
            videoBackdrop={showVideo && needsLetterbox}
            resizeMode="cover" fallbackBg={color.mute}
            style={StyleSheet.absoluteFill}
          />
        )}

        {/* Expo applies shouldPlay on load and unloads on unmount. The poster stays
            in place during a slow load, a failed load or a quick scroll past. */}
        {showVideo ? (
          <Video
            source={hydratedMediaSource(videoUri, sources) ?? undefined}
            style={StyleSheet.absoluteFill}
            resizeMode={resizeMode}
            shouldPlay
            isLooping
            isMuted
            useNativeControls={false}
            onError={() => {}}
            onReadyForDisplay={onReadyForDisplay}
          />
        ) : null}

        {/* ── Processing overlay (owner's uploading items) ─────────── */}
        {isProcessing && (
          <View style={styles.processingOverlay}>
            <ActivityIndicator size="small" color={color.onInk} />
            <Text style={styles.processingText} numberOfLines={1}>
              {item.processingStatus === 'processing' ? 'Processing…' : 'Uploading…'}
            </Text>
          </View>
        )}

        {/* The shade is as tall as the line below it, plus its fade: one line of words, so its height is known. */}
        {item.locationLabel || qualifiedViews > 0 ? (
          <LinearGradient
            pointerEvents="none" colors={LINE_SHADE}
            locations={[0, LINE_FADE / (LINE_FADE + LINE_TALL * fontScale + LINE_PAD), 1]}
            style={[styles.shade, { height: LINE_FADE + LINE_TALL * fontScale + LINE_PAD }]}
          />
        ) : null}

        {/* ── Duration of a video (top-left) ───────────────────────── */}
        {isVideo && item.durationMs != null ? (
          <View style={styles.duration} pointerEvents="none">
            <Play size={11} color={brand.paper} fill={brand.paper} strokeWidth={2.2} />
            <Text style={styles.metaText}>{formatDuration(item.durationMs)}</Text>
          </View>
        ) : null}

        {/* ── Verified location stamp, above the line ───────────────── */}
        {item.locationVerified && item.locationLabel ? (
          <VerifiedLocationStamp
            small wordless={verifiedStampMaxWidth(cellWidth, cellHeight, fontScale, discWidth) < STAMP_FRAME + STAMP_WORDS * fontScale} locationName={item.locationLabel}
            style={[styles.verifiedStamp, { bottom: LINE_TALL * fontScale + LINE_PAD + 4, maxWidth: verifiedStampMaxWidth(cellWidth, cellHeight, fontScale, discWidth) }]}
          />
        ) : null}

        {/* ── The one line: the place, and the view count at its end ── */}
        <View style={styles.bottomRow} pointerEvents="none" testID="grid-tile-meta-row">
          {item.locationLabel ? <Text style={styles.place} numberOfLines={1}>{item.locationLabel}</Text> : null}
          {qualifiedViews > 0 ? (
            <View style={styles.viewCount}>
              <Eye size={12} color={brand.paper} strokeWidth={2.4} />
              <Text style={styles.metaText}>{formatViewCount(qualifiedViews)}</Text>
            </View>
          ) : null}
        </View>
      </ImagePressable>
      {/* ── Stamp-it collect button — top-right corner ────────────── */}
      <View style={[styles.stampBtnWrapper, { bottom: cellHeight - DISC_TALL - DISC_INSET }]} pointerEvents="box-none" testID="grid-tile-stamp-disc" onLayout={(e) => { const w = Math.ceil(e.nativeEvent.layout.width); setDiscWidth((prev) => (prev === w ? prev : w)); }}>
        <View style={[styles.stampGlass, discWidth > DISC_TALL && styles.stampGlassWide]} testID="grid-tile-stamp-glass" pointerEvents="none" />
        <StampButton
          entityType="media"
          entityId={item.id}
          initialCount={item.stampCount === undefined ? 0 : item.stampCount}
          initialIsStamped={item.isStampedByViewer ?? false}
          iconSize={20} tone="onDark"
        />
      </View>
    </View>
  );
}

export const GridTile = memo(GridTileInner);

// ── Styles ────────────────────────────────────────────────────────────────────

/** The line of words at the foot of a tile: its line box, the padding around it, and the fade above it. */
const LINE_TALL = 19, LINE_PAD = 6 + 12, LINE_FADE = 44;
const LINE_SHADE = ['rgba(20,20,22,0)', 'rgba(20,20,22,0.64)', 'rgba(20,20,22,0.80)'] as const; // census-media §31.12: from the top of the line on, enough for its words to clear 4.5:1 over a white poster (0.58 is the least)
/** The stamp button is 44 tall and stands this far from the corner. */
const DISC_TALL = 44, DISC_INSET = 6;

const styles = StyleSheet.create({
  cell: {
    overflow: 'hidden',
    borderRadius: corner.tile,
    backgroundColor: color.haze,
  },

  // ── Processing overlay ──────────────────────────────────────────────
  processingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(17,17,15,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    zIndex: 5,
  },
  processingText: {
    fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2,
    color: brand.paper,
  },

  // ── The line at the foot, and its shade ─────────────────────────────
  shade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bottomRow: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 12,
    zIndex: 3,
  },
  place: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  viewCount: { flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 'auto' },
  metaText: { fontSize: 12, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2, fontVariant: ['tabular-nums'], color: brand.paper },
  duration: {
    position: 'absolute', top: 12, left: 12, zIndex: 3,
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 9, paddingVertical: 4, borderRadius: 13,
    backgroundColor: 'rgba(20,20,22,0.62)', // census-media §31.12: its own ground, there is no shade up here
  },
  verifiedStamp: { position: 'absolute', left: 12, zIndex: 4 },

  // ── Stamp-it collect button ─────────────────────────────────────────
  stampBtnWrapper: {
    position: 'absolute',
    right: DISC_INSET, // census-media §40: its `bottom` (from the height of the tile) puts it in the top corner, clear of the line at the foot; at bottom: 4 the 0.80 disc was over the view count
    minWidth: avatar.s44, alignItems: 'center', paddingHorizontal: 4,
    zIndex: 6,
  },
  // Smaller than what a finger may hit, so that the photo keeps its corner. With a count beside the icon it is as wide as both.
  stampGlass: {
    position: 'absolute', top: 4, bottom: 4, left: 4, right: 4,
    borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.80)', // census-media §31.13: under the StampButton's onDark tone 0.80 is set by the stamped icon in `signal` (§31.12 had 0.95, for its idle `mute` icon)
  },
  stampGlassWide: { left: 0, right: 0 },
});

// census-media §40.14 — the verified stamp stands above the line at the foot
// and the stamp button in the top corner, so on most tiles the stamp may be as
// wide as the tile. On a low one they can still meet: the stamp from the left
// (left 12), the button from the right (right 6). There the stamp's maxWidth is
// what the button leaves: the tile, less those two, the button's MEASURED width
// (44 idle; wider once it shows a count), and an 8 px gap.
const DISC_IDLE_WIDTH = 44;
/** The stamp's box at the usual text size, with the corners its 7° turn lifts above and below it. */
const STAMP_TALL = 36;
/** How wide its words are at the usual text size, and what stands around them. With less room it shows its pin alone. */
const STAMP_WORDS = 70, STAMP_FRAME = 30;
function verifiedStampMaxWidth(cellWidth: number, cellHeight: number, fontScale: number, discWidth: number): number {
  const between = cellHeight - DISC_INSET - DISC_TALL - (LINE_TALL + STAMP_TALL) * fontScale - LINE_PAD - 4;
  return between >= 8 ? cellWidth - 24 : cellWidth - 12 - DISC_INSET - discWidth - 8;
}
