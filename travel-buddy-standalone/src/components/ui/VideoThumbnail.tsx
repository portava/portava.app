/**
 * VideoThumbnail — static poster image + centred play-triangle overlay + optional duration badge.
 *
 * Used in grids/feeds so the full video is never auto-loaded during scroll.
 * Fire onPress to open the actual player.
 *
 * The poster URL is resolved through useSizedMedia() so that when
 * `post-media` / `profile-media` buckets go private the thumbnail still loads.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Platform,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { Play } from 'lucide-react-native';
import { color, radius, avatar, icon } from '../../theme/tokens.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { useSizedMedia } from '../../hooks/useSizedMedia.ts';
import { isPrivateMediaRefOf } from '../../services/playbackUri.ts';
import { hydratedMediaSource } from '../../services/mediaRequestSource.ts';

export interface VideoThumbnailProps {
  /** The poster. A video file is not drawn; the poster stored beside a private one is. */
  posterUri?: string | null;
  /** Video duration in seconds — renders a badge in the bottom-right corner. */
  duration?: number | null;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  /** Spoken name. Default: 'Play video'; a card that opens something else says what it shows. */
  accessibilityLabel?: string;
  /** A smaller play mark, for a tile of about 64 points or less. */
  small?: boolean;
  /** Pixel width to request for a private poster. Absent: the original. A public poster is unchanged. */
  thumbnailWidth?: number;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function VideoThumbnail({ posterUri, duration, style, onPress, accessibilityLabel = 'Play video', small = false, thumbnailWidth }: VideoThumbnailProps) {
  // Hydrate the poster URL through the signed-URL layer.
  // undefined = still loading: a public poster shows its plain URI, a private
  // one the placeholder, because its reference is no address. null = refused.
  const { uri: poster, resolved: hydratedMap, sources, recover, keep } = useSizedMedia(posterUri, thumbnailWidth);
  const hydratedPoster = poster ? hydratedMap[poster] : null;
  const effectivePosterUri = hydratedPoster !== undefined ? hydratedPoster
    : poster && !isPrivateMediaRefOf(poster) ? poster : null;
  useEffect(() => { if (hydratedPoster === null) recover(); }, [hydratedPoster, recover]);

  // QA round 2, bug 11: a poster that fails to decode — most often because the
  // caller passed the .mp4 URL itself as the poster — left expo-image rendering
  // nothing over the dark container. That is the "silent black tile" QA saw.
  // Fall back to the visible placeholder (which still shows the play triangle).
  // The reset is load-bearing: these render inside recycled FlatList rows, so
  // without it one dead poster would poison every later item reusing the row.
  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => { setPosterFailed(false); }, [effectivePosterUri]);

  // When no onPress is supplied (e.g. embedded read-only inside a feed card
  // whose own Pressable handles tap/double-tap), render a plain View instead
  // of a Pressable. A nested Pressable — even with onPress=undefined — still
  // claims the touch responder and swallows taps before they reach the
  // parent card's gesture handler, breaking tap-to-open and double-tap-to-stamp.
  // The "Play video" accessibility label is kept in both cases — it's the
  // marker other components/tests use to identify a video thumbnail, whether
  // or not this particular usage is independently tappable.
  const Container = onPress ? Pressable : View;
  const accessibilityValue = spokenValue(duration != null && duration > 0 && formatDuration(duration)); // drawn inside one element, where nobody reads it
  const containerProps = onPress
    ? { onPress, accessibilityRole: 'button' as const, accessibilityLabel, accessibilityValue }
    : { accessible: Platform.OS === 'ios', accessibilityLabel, accessibilityValue }; // iOS passes over a view that is not; on Android it would be a second stop in a card

  return (
    <Container
      style={[s.container, style]}
      {...containerProps}
    >
      {effectivePosterUri && !posterFailed ? (
        // pointerEvents="none": on web, expo-image renders a real <img> DOM
        // node. A bare <img> can intercept the second click of a rapid
        // double-click as a native drag/selection gesture in some browsers,
        // swallowing it before it reaches the card's Pressable. Forcing
        // pointer-events: none guarantees every tap — single or double —
        // is handled solely by the Container/parent Pressable, matching
        // native mobile behavior where a nested Image never steals touches.
        <Image
          source={hydratedMediaSource(effectivePosterUri, sources) ?? undefined}
          cachePolicy={hydratedMediaSource(effectivePosterUri, sources)?.headers ? 'none' : 'disk'}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
          pointerEvents="none"
          onLoad={keep}
          onError={() => { if (!recover()) setPosterFailed(true); }}
        />
      ) : (
        <View style={[StyleSheet.absoluteFill, s.placeholder]} />
      )}

      {/* Play triangle overlay */}
      <View style={s.playOverlay} pointerEvents="none">
        <View style={[s.playBtn, small && s.playBtnSmall]}>
          <Play size={small ? icon.s14 : icon.s22} color="#fff" fill="#fff" />
        </View>
      </View>

      {/* Duration badge */}
      {duration != null && duration > 0 && (
        <View style={s.durationBadge} pointerEvents="none">
          <Text style={s.durationText}>{formatDuration(duration)}</Text>
        </View>
      )}
    </Container>
  );
}

const s = StyleSheet.create({
  container: {
    backgroundColor: color.haze,
    borderRadius: radius.md,
    overflow: 'hidden',
    position: 'relative',
  },
  placeholder: {
    backgroundColor: '#D1D5DB',
  },
  playOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: avatar.s44, height: avatar.s44,
    borderRadius: avatar.s44 / 2,
    backgroundColor: 'rgba(17,17,15,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtnSmall: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2 },
  durationBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    backgroundColor: 'rgba(17,17,15,0.65)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  durationText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
