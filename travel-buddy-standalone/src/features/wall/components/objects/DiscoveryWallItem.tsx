/**
 * DiscoveryWallItem — a discovery insertion reaching outside the follow graph
 * (Wall spec §13).
 *
 * MUST be visually identifiable and explainable: a labelled "Discovered for you"
 * ribbon plus the server-supplied `discoveryReason` ("Followed by 3 people you
 * know", "Near your Bangkok trip", …) so it never reads as a naked directory
 * listing. The underlying content is still social (a person / Postcard / video),
 * so it keeps the normal social affordances.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Compass } from 'lucide-react-native';
import { color, space, icon } from '../../../../theme/tokens.ts'; import { brand } from '../../../../theme/brand.ts';
import {
  ActorByline,
  ContextualActionChips,
  PlaceLine,
  SocialActionRow,
  WallImage,
  wallImageRatio,
} from './wallItemShared.tsx';
import { ContextThreadView } from '../ContextThreadView.tsx';
import type { DiscoveryProjection } from '../../types/wallProjection.ts';

export function DiscoveryWallItem({ projection }: { projection: DiscoveryProjection }) {
  const media = projection.media?.[0];
  return (
    <View style={s.card} testID={`wall-item-${projection.objectType}`}>
      <View style={s.ribbon} accessible accessibilityRole="text">
        <Compass size={icon.s22} strokeWidth={2.3} color={color.deep} />
        <Text style={s.ribbonText} numberOfLines={2}>
          Discovered for you
        </Text>
      </View>
      <Text style={s.reason} numberOfLines={3}>
        {projection.discoveryReason}
      </Text>
      <ActorByline
        actor={projection.actor}
        publishedAt={projection.publishedAt}
        experienceAt={projection.experienceAt}
        accent
      />
      {media ? (
        <View style={s.media}>
          <WallImage media={media} postId={projection.canonicalObjectId} ratio={wallImageRatio(media)} />
        </View>
      ) : null}
      {projection.text ? (
        <Text style={s.text} numberOfLines={4}>
          {projection.text}
        </Text>
      ) : null}
      <PlaceLine projection={projection} />
      <ContextualActionChips projection={projection} />
      <SocialActionRow projection={projection} />
      {projection.contextThread ? (
        <ContextThreadView thread={projection.contextThread} projection={projection} onSoft />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  // The one item from outside the people one follows, so it stands on a ground of its own.
  card: { backgroundColor: brand.soft, borderRadius: space.xxl, padding: space.lg, paddingTop: space.xl },
  ribbon: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingRight: space.xxxl },
  ribbonText: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: color.deep, flexShrink: 1 },
  reason: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: color.ink, marginTop: space.xs, marginBottom: space.lg, paddingRight: space.xl },
  text: { fontSize: 19, lineHeight: 27, fontWeight: '500', letterSpacing: -0.3, color: color.ink, marginTop: space.md },
  media: { marginTop: space.md },
});
