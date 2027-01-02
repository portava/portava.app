/**
 * SharedMomentWallItem — a Shared Moment (Wall spec §12).
 *
 * Real-world overlap surfaced as a DISCOVERED SOCIAL MEMORY, not a
 * location-tracking notification. Participants are shown only at the coarse
 * granularity the viewer is authorized for (never precise co-location), and the
 * framing is gentle and reminiscent rather than a "who's near you" alert.
 *
 * Its shape: the names of the people, as large as they fit, on the picture they
 * share. Without a picture they stand on ink.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { color, space, aspect } from '../../../../theme/tokens.ts';
import { SHADES } from '../../../../components/ui/CityPhoto.tsx';
import {
  ContextualActionChips,
  PlaceLine,
  SocialActionRow,
  WallImage,
  formatRelative,
} from './wallItemShared.tsx';
import { ContextThreadView } from '../ContextThreadView.tsx';
import type { SharedMomentProjection } from '../../types/wallProjection.ts';

export function SharedMomentWallItem({ projection }: { projection: SharedMomentProjection }) {
  'use no memo'; const media = projection.media?.[0];
  const people = projection.participants ?? [];
  const names = people.map((p) => p.displayName);
  const who =
    names.length === 0
      ? 'You and someone'
      : names.length <= 2
        ? names.join(' & ')
        : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  const when = projection.experienceAt ?? projection.publishedAt;

  const words = (
    <View style={[s.words, media ? s.wordsOnPicture : null]} pointerEvents="none">
      <Text style={s.tag}>Shared moment</Text>
      <Text style={s.headline} numberOfLines={3}>
        {who}
      </Text>
      <Text style={s.sub} numberOfLines={1}>
        {`Crossed paths ${formatRelative(when)}`}
      </Text>
    </View>
  );

  return (
    <View testID={`wall-item-${projection.objectType}`}>
      <View style={s.moment}>
        {media ? (
          <>
            <WallImage media={media} ratio={aspect.portrait} rounded={false} />
            <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={StyleSheet.absoluteFill} pointerEvents="none" />
          </>
        ) : null}
        {words}
      </View>
      <PlaceLine projection={projection} />
      <ContextualActionChips projection={projection} />
      <SocialActionRow projection={projection} />
      {projection.contextThread ? (
        <ContextThreadView thread={projection.contextThread} projection={projection} />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  moment: { backgroundColor: color.ink, borderRadius: space.xxl, overflow: 'hidden', marginBottom: space.sm },
  words: { padding: space.xl, paddingTop: 56, gap: space.xs },
  wordsOnPicture: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  tag: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: color.onInk },
  headline: { fontSize: 36, lineHeight: 39, fontWeight: '800', letterSpacing: -1.4, color: color.onInk },
  sub: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: color.onInk, marginTop: space.xs },
});
