/**
 * MemoryCover — the picture of a memory in a list, where the first item may be a video. Stories, highlights and posts
 * that are drawn from their own file use it too.
 *
 * A video shows its recorded poster, else the one stored beside it, with a play mark. Without a poster (an older video, or one the server
 * does not give) VideoThumbnail keeps the marked grey tile, so the card is never empty. Everything else is `children`:
 * the image and the empty state each list already had.
 */
import React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { tr } from '../../i18n/index.ts';
import { memoryCoverStill } from '../../lib/media/memoryCover.ts';
import { VideoThumbnail } from './VideoThumbnail.tsx';

interface MemoryCoverProps {
  uri: string | null | undefined;
  /** What the row says the file is; absent where the list is not told. */
  mediaType?: string | null;
  /** The poster (small picture) recorded with the file, where the row carries one. Only a video uses it. */
  posterUri?: string | null;
  /** The tile's own size and corners, the same as for its photo. */
  style: StyleProp<ViewStyle>;
  /** For a tile of about 64 points or less: a smaller play mark, so that the poster stays visible. */
  small?: boolean;
  children: React.ReactElement | null;
}

export function MemoryCover({ uri, mediaType, posterUri, style, small = false, children }: MemoryCoverProps) {
  const still = memoryCoverStill(uri, mediaType);
  if (!still.isVideo) return children;
  // Opening the card is what a tap does, so a screen reader hears what it is, not "Play".
  return <VideoThumbnail posterUri={posterUri ?? still.uri} accessibilityLabel={tr('memories.video')} small={small} style={[{ borderRadius: 0 }, style]} />;
}
