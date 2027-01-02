/**
 * SocialPostWallItem — a normal social post (Wall spec §7).
 *
 * The creator stays visually primary; intelligence is optional. With a picture,
 * the picture leads and the words follow it. A plain text post with no media,
 * place, actions or context thread renders as exactly that: its words, set
 * large, with no annotations bolted on.
 */

import React from 'react';
import { View, StyleSheet } from 'react-native';
import { color, space } from '../../../../theme/tokens.ts';
import {
  ActorByline,
  ContextualActionChips,
  PlaceLine,
  SocialActionRow,
  WallImage,
  WallPostText,
  wallImageRatio,
} from './wallItemShared.tsx';
import { PostSharePreview, postShareTarget } from '../../../../components/PostReferenceCard.tsx';
import { ContextThreadView } from '../ContextThreadView.tsx';
import type { SocialPostProjection } from '../../types/wallProjection.ts';

export function SocialPostWallItem({ projection }: { projection: SocialPostProjection }) {
  const media = projection.media?.[0];
  const share = postShareTarget(projection.postReferenceId, projection.text);
  return (
    <View style={s.card} testID={`wall-item-${projection.objectType}`}>
      <ActorByline
        actor={projection.actor}
        publishedAt={projection.publishedAt}
        experienceAt={projection.experienceAt}
      />
      {media ? (
        <View style={s.media}>
          <WallImage media={media} postId={projection.canonicalObjectId} ratio={wallImageRatio(media)} />
        </View>
      ) : null}
      {projection.text && !share?.legacyPostId ? (
        <WallPostText projection={projection} lines={6} style={media || projection.text.length > 160 ? s.text : s.words} />
      ) : null}
      {share && <PostSharePreview target={share} />}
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
  // No box: a post stands on the page itself, between the room above and below it.
  card: { backgroundColor: color.paperRaised },
  text: { fontSize: 19, lineHeight: 27, fontWeight: '500', letterSpacing: -0.3, color: color.ink, marginTop: space.md },
  /** A post that is only its words. */
  words: { fontSize: 28, lineHeight: 34, fontWeight: '800', letterSpacing: -0.9, color: color.ink, marginTop: space.lg, marginBottom: space.xs },
  media: { marginTop: space.md },
});
