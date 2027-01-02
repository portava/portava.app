/**
 * MediaPeopleScreen — the PEOPLE lens (spec §5/§27).
 *
 * The explicitly social lens: followed users, Trip Crew, Shared Moment
 * participants, and relevant creators. The §43 /media/people projection groups
 * eligible perspectives BY contributor server-side, so this lens renders a
 * per-person section (identity header + that person's perspective mosaic) rather
 * than a flat creator feed. Creator identity is visible but the section still
 * leads with perspectives, not vanity metrics (§46 / §46.2).
 *
 * Uploading media does NOT imply a precise live location (§27) — this lens shows
 * perspectives, never a live map of people. Visual mode only (§5). Degrades
 * cleanly (§33/§39): 404 / empty ⇒ clean empty state, never a throw.
 */
import React, { useCallback } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { BadgeCheck } from 'lucide-react-native';
import { avatar, color } from '../../../theme/tokens.ts';
import { voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { avatarImageUri } from '../../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import type { MediaProjection } from '../types/media.ts';
import type { PeopleLensGroup, PeopleLensProjection } from '../types/peopleLens.ts';
import { peopleOffline } from '../../../services/media/mediaOffline.ts'; // §39: offline, the Trip Crew perspectives cached
import { useOfflineLens } from '../../../services/media/useOfflineLens.ts';
import { PerspectiveMosaic } from '../components/PerspectiveMosaic.tsx';
import { FreshnessBadge } from '../components/FreshnessBadge.tsx';
import { LensStateView } from '../components/LensStateView.tsx';
import { PageHead, kit } from '../components/worldKit.tsx';

export interface MediaPeopleScreenProps {
  onOpenMedia?: (media: MediaProjection) => void; /** §14 People entry context — preferred over onOpenMedia (census-media §19). */ onOpenPerson?: (group: PeopleLensGroup, media: MediaProjection) => void;
}

export function MediaPeopleScreen({ onOpenMedia, onOpenPerson }: MediaPeopleScreenProps) {
  const fetcher = useCallback((opts: { signal: AbortSignal }) => peopleOffline({ signal: opts.signal }), []);
  const { state, reload, cachedLabel } = useOfflineLens<PeopleLensProjection>(
    fetcher,
    (data) => data.people.length === 0,
    [],
  );

  if (state.status !== 'ready' || !state.data) {
    return (
      <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false}>
      <PageHead title="Seen by your people" label="People" max={72} />
      <LensStateView inline
        status={state.status === 'idle' ? 'loading' : state.status}
        title={state.status === 'error' ? undefined : 'Nothing from your people yet'}
        message={state.status === 'error' ? undefined : 'Perspectives from people you follow, your Trip Crew, and Shared Moments will appear here.'}
        onRetry={reload}
      />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={kit.page} showsVerticalScrollIndicator={false}>
      <PageHead title="Seen by your people" label="People" max={72}
        line="From people you follow and your Trip Crew. Sharing a photo never reveals someone&apos;s precise live location.">
        {cachedLabel ? <Text style={kit.line}>{cachedLabel}, your Trip Crew only</Text> : null}
      </PageHead>
      {state.data.people.map((group) => (
        <PeopleGroupSection
          key={group.contributor.id}
          group={group}
          // §14 "People → that person / social context": a tap pages THIS
          // person's perspectives, not everyone's (census-media §19, MD90).
          onOpenMedia={onOpenPerson ? (m) => onOpenPerson(group, m) : onOpenMedia}
        />
      ))}
    </ScrollView>
  );
}

function PeopleGroupSection({
  group,
  onOpenMedia,
}: {
  group: PeopleLensGroup;
  onOpenMedia?: (media: MediaProjection) => void;
}) {
  const { contributor: c, perspectiveCount, relation } = group;
  const relationLabel =
    relation === 'trip_crew' ? 'Trip Crew' : relation === 'shared_moment' ? 'Shared Moment' : null;
  return (
    <View style={styles.group}>
      <View style={styles.header}>
        {avatarImageUri(c.avatarUrl) ? (
          <CachedImage source={{ uri: avatarImageUri(c.avatarUrl) ?? undefined }} style={styles.avatar} resizeMode="cover" fallbackBg={color.mute} />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback]}><Text style={styles.initial}>{c.displayName.charAt(0).toUpperCase()}</Text></View>
        )}
        <View style={styles.words}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={2}>
              {c.displayName}
            </Text>
            {c.verified ? <View accessible accessibilityRole="image" accessibilityLabel="Verified"><BadgeCheck size={20} color={color.onInk} strokeWidth={2.4} /></View> : null}
          </View>
          <View style={styles.facts}><Text style={styles.meta}>
            {relationLabel ??
              c.trustLabel ??
              `${perspectiveCount} ${perspectiveCount === 1 ? 'perspective' : 'perspectives'}`}
          </Text><FreshnessBadge freshness={group.freshness} /></View>
        </View>
      </View>
      <PerspectiveMosaic media={group.media} onOpen={onOpenMedia} />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 16 },
  header: { ...kit.inset, flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2, backgroundColor: '#22221E' },
  avatarFallback: { backgroundColor: '#2C2C27', alignItems: 'center', justifyContent: 'center' },
  initial: { ...voice.section, color: color.onInk },
  words: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  name: { ...voice.section, color: color.onInk, flexShrink: 1 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2 },
  meta: { color: color.onInkMute, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25 },
});
