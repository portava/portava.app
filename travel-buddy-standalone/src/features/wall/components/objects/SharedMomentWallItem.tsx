/**
 * SharedMomentWallItem — a Shared Moment (Wall spec §12).
 *
 * Real-world overlap surfaced as a DISCOVERED SOCIAL MEMORY, not a
 * location-tracking notification. Participants are shown only at the coarse
 * granularity the viewer is authorized for (never precise co-location), and the
 * framing is gentle and reminiscent rather than a "who's near you" alert.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Sparkles } from 'lucide-react-native';
import { color, space, radius, type as t, icon } from '../../../../theme/tokens.ts';
import {
  ContextualActionChips,
  PlaceLine,
  SocialActionRow,
  WallImage,
  formatRelative,
} from './wallItemShared.tsx';
import { ContextThreadView } from '../ContextThreadView.tsx';
import type { SharedMomentProjection } from '../../types/wallProjection.ts'; import { formatAgo, tr } from '../../../../i18n/index.ts';

export function SharedMomentWallItem({ projection }: { projection: SharedMomentProjection }) {
  'use no memo'; const media = projection.media?.[0];
  const people = projection.participants ?? [];
  const names = people.map((p) => p.displayName);
  const who =
    names.length === 0
      ? tr('memories.youAndSomeone')
      : names.length <= 2
        ? names.length === 1 ? names[0] : tr('memories.twoPeople', { first: names[0], second: names[1] })
        : tr('memories.twoPeopleAndMore', { first: names[0], second: names[1], count: names.length - 2 });
  const when = projection.experienceAt ?? projection.publishedAt;

  return (
    <View style={s.card} testID={`wall-item-${projection.objectType}`}>
      <View style={s.tagRow}>
        <Sparkles size={icon.s14} color={color.deep} />
        <Text style={s.tag}>{tr('memories.sharedMoment')}</Text>
      </View>
      <Text style={s.headline} numberOfLines={2}>
        {who}
      </Text>
      <Text style={s.sub} numberOfLines={1}>
        {tr('memories.crossedPaths', { relative: agoOrDate(when) })}
      </Text>
      {media ? (
        <View style={s.media}>
          <WallImage media={media} />
        </View>
      ) : null}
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
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    padding: space.lg,
    borderWidth: 1,
    borderColor: color.haze,
  },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  tag: { ...t.stamp, color: color.deep },
  headline: { ...t.heading, color: color.ink, marginTop: space.sm },
  // §36 contrast: see PostcardWallItem — `faint` is 2.73:1 on paper, `mute` 5.27:1.
  sub: { ...t.small, color: color.mute, marginTop: 2 },
  media: { marginTop: space.md },
});

/** formatRelative with the "ago" that a sentence needs: "Crossed paths 5m ago". Older days stay a date. */
function agoOrDate(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1 && minutes < 7 * 24 * 60)) return formatRelative(iso);
  if (minutes < 60) return formatAgo(minutes, 'minute');
  return minutes < 24 * 60 ? formatAgo(Math.floor(minutes / 60), 'hour') : formatAgo(Math.floor(minutes / (24 * 60)), 'day');
}
