/**
 * PostcardWallItem — a first-class Postcard (Wall spec §10).
 *
 * A Postcard is NOT a Post with a badge. It gets a distinct travel-story
 * presentation: a paper frame around the picture, the place in the largest
 * print, and the experience date (the two-clock "happened" time, spec §16) as
 * a stamp that hangs at the angle of the logo. Readable typography (spec §36),
 * and a collectible feel that periodically breaks feed rhythm.
 * Opening it enters the canonical Postcard viewer.
 */

import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { color, space, radius, icon, aspect, shadow } from '../../../../theme/tokens.ts'; import { TILT_DEG } from '../../../../theme/brand.ts';
import {
  ContextualActionChips,
  WallImage,
  formatDate,
  runWallAction,
} from './wallItemShared.tsx';
import { ContextThreadView } from '../ContextThreadView.tsx';
import type { PostcardProjection } from '../../types/wallProjection.ts'; import { HideCardMenu } from '../../../../components/compass/HideCardMenu.tsx'; import { fromFeedback } from '../../../../services/hiddenChoices.ts'; import { spokenValue } from '../../../../lib/spokenValue.ts'; import { wallActorText } from '../../actorIdentity.ts';

export function PostcardWallItem({ projection }: { projection: PostcardProjection }) {
  const media = projection.media?.[0];
  const place = projection.place;
  const experience = projection.experienceAt ?? projection.publishedAt;
  const authorName = wallActorText(projection.actor) ?? 'A traveler';
  const open = () => runWallAction({ type: 'open_object', label: 'Open Postcard' }, projection);

  return (
    <View style={s.outer} testID={`wall-item-${projection.objectType}`}>
      {/* Keep taps on the paper and empty previews working without grouping
          the full-screen action into the control that opens the Postcard. */}
      <View style={s.card}>
        <Pressable accessible={false} onPress={open} style={s.mediaWrap}>
          <WallImage media={media} ratio={aspect.card} rounded={false} />
          <View style={s.dateStamp}>
            <Text style={s.dateStampText}>{formatDate(experience).toUpperCase()}</Text>
          </View>
        </Pressable>
        <Pressable
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`Postcard from ${place?.name ?? place?.city ?? 'somewhere'}`} accessibilityValue={spokenValue([authorName, projection.text].filter(Boolean).join(', '))}
          style={s.footer}
        >
          <View style={s.locRow}>
            <MapPin size={icon.s22} strokeWidth={2.3} color={color.deep} style={s.pin} />
            <Text style={s.place} numberOfLines={2}>
              {place?.name ?? place?.city ?? 'Somewhere'}
            </Text>
          </View>
          {projection.text ? (
            <Text style={s.caption} numberOfLines={3}>
              {projection.text}
            </Text>
          ) : null}
          <Text style={s.byline} numberOfLines={1}>
            Postcard · {authorName}
          </Text>
        </Pressable>
      </View>
      <View style={s.below}><View style={s.chips}><ContextualActionChips projection={projection} /></View><HideCardMenu card={fromFeedback(projection.feedback)} style={s.menu} /></View>
      {projection.contextThread ? (
        <ContextThreadView thread={projection.contextThread} projection={projection} />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  outer: {},
  card: {
    backgroundColor: '#FFFDF7',
    borderRadius: radius.sm,
    padding: space.md, // the paper around the picture
    ...shadow.float,
  },
  mediaWrap: { width: '100%' }, below: { flexDirection: 'row', alignItems: 'flex-start', marginTop: space.md }, chips: { flex: 1 }, menu: { marginTop: space.sm }, // the menu level with the chips
  dateStamp: {
    position: 'absolute',
    top: space.lg,
    left: space.sm, // on the right it covered the button that opens the picture in full
    backgroundColor: color.paperRaised,
    borderRadius: 3,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    transform: [{ rotate: TILT_DEG }],
    ...shadow.card,
  },
  dateStampText: { fontSize: 20, lineHeight: 24, fontWeight: '900', letterSpacing: -0.4, fontVariant: ['tabular-nums'], color: color.deep },
  footer: { paddingHorizontal: space.sm, paddingTop: space.lg, paddingBottom: space.md, gap: space.sm },
  locRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  pin: { marginTop: space.sm },
  place: { fontSize: 30, lineHeight: 35, fontWeight: '800', letterSpacing: -1.1, color: color.ink, flexShrink: 1 },
  caption: { fontSize: 19, lineHeight: 27, fontWeight: '500', letterSpacing: -0.3, color: color.ink },
  // §36 contrast: `faint` (#9C988F) is 2.73:1 on paper — below WCAG AA for
  // normal text (4.5:1) and below even the 3:1 large-text floor. `mute` is
  // 5.27:1 and is the quietest token that actually passes.
  byline: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: color.mute, marginTop: space.xs },
});
