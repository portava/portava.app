import React, { useState } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { fallbackUriFor } from '../../lib/visuals/fallbackAssets.ts';
import { CachedImage } from '../CachedImage.tsx';
import { CityPhoto, type SHADES } from '../ui/CityPhoto.tsx';
import { eventLook } from './eventPicture.ts';
import { PhotoShade } from './PhotoShade.tsx';

interface EventPhotoProps {
  /** The cover the host chose. */
  coverUrl?: string | null;
  category?: string | null;
  shade?: keyof typeof SHADES | 'none';
  /** The width of the box in points, for the size at which a cover is fetched. */
  width?: number;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

/**
 * The picture of an event: the host's cover, else the bundled picture of its kind, else a travel scene. The box under
 * them is a sunset in the colours of the brand, so an event is never an empty rectangle.
 */
export function EventPhoto({ coverUrl, category, shade = 'foot', width = 300, style, children }: EventPhotoProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const look = eventLook(category);
  const cover = coverUrl?.trim() && failed !== coverUrl ? coverUrl : null;
  const bundled = fallbackUriFor(look.slug);
  const [lost, setLost] = useState<string | null>(null);
  const uri = bundled !== lost ? bundled : null;
  return (
    <CityPhoto scene={cover || uri ? undefined : look.scene} shade={cover || uri ? 'none' : shade} width={width * 2} height={width * 1.6} style={style}>
      {cover ? (
        <CachedImage source={{ uri: cover }} thumbnailWidth={width * 2} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(cover)} />
      ) : uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory" accessible={false} alt="" pointerEvents="none"
          onError={() => setLost(uri)} />
      ) : null}
      {(cover || uri) && shade !== 'none' ? <PhotoShade shade={shade} /> : null}
      {children}
    </CityPhoto>
  );
}
