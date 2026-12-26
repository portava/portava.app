/**
 * The photos of a review, for everybody who may read it. Each address is the server's (lib/reviewPhotos.ts): it names
 * the review and never the author, also not of an anonymous review, and it opens only for the person it was given to.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { CachedImage } from './CachedImage.tsx';
import { FullscreenPhoto } from './ui/FullscreenPhoto.tsx';
import { color, radius, space } from '../theme/tokens.ts';
import { tr } from '../i18n/index.ts';

const TILE = 96;

export function ReviewPhotos({ photos }: { photos?: string[] }) {
  if (!photos?.length) return null;
  return (
    <View style={s.row}>
      {photos.map((photo, i) => (
        <FullscreenPhoto key={photo} uri={photo} photos={photos} style={s.tile} mark={false}
          openLabel={photos.length === 1 ? tr('posts.viewReviewPhoto') : tr('posts.viewReviewPhotoOf', { index: i + 1, total: photos.length })}>
          <CachedImage source={{ uri: `${photo}&width=${TILE * 3}` }} style={s.picture} testID={`review-photo-${i}`} fallbackBg={color.deep} />
        </FullscreenPhoto>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  tile: { width: TILE, height: TILE, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: color.haze },
  picture: { width: TILE, height: TILE },
});
