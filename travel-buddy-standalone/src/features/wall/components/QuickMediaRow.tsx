/**
 * QuickMediaRow — the lightweight top row of short-lived stories / quick media
 * (Wall spec §18).
 *
 * A quiet, optional strip of quick media from followed people. It is NOT the
 * main Media system and must not compete visually with Live For You (spec §18),
 * so it stays small and understated, and renders nothing when there is nothing
 * to show (keeping the feed uncluttered). Content is supplied by the caller;
 * the shell keeps it presentational.
 */

import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { avatarImageUri } from '../../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { color, space, radius, avatar } from '../../../theme/tokens.ts';

export interface QuickMediaEntry {
  id: string;
  label: string;
  avatarUrl?: string | null;
  /** True for the viewer's own "add" affordance. */
  isSelf?: boolean;
  /** The canonical post the newest item opens into (spec §24) — null: no route. */
  postId?: string | null;
  /** How many unexpired items this person has (folded by useQuickMedia). */
  mediaCount?: number;
}

function initialsOf(name: string): string {
  const parts = name.trim().replace(/^@/, '').split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

export function QuickMediaRow({
  entries,
  onOpen,
}: {
  entries: QuickMediaEntry[];
  onOpen?: (entry: QuickMediaEntry) => void;
}) {
  if (!entries || entries.length === 0) return null;
  return (
    <ScrollView keyboardShouldPersistTaps="handled"
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={s.row}
      testID="wall-quick-media"
      accessibilityRole="list"
    >
      {entries.map((entry) => (
        <Pressable
          key={entry.id}
          style={({ pressed }) => [s.item, pressed && s.pressed]}
          onPress={() => onOpen?.(entry)}
          accessibilityRole="button"
          accessibilityLabel={
            entry.mediaCount && entry.mediaCount > 1
              ? `${entry.label}, ${entry.mediaCount} new`
              : entry.label
          }
          testID={`wall-quick-media-${entry.id}`}
        >
          <View style={[s.ring, entry.isSelf && s.ringSelf]}><View style={s.face}>
            {avatarImageUri(entry.avatarUrl) ? (
              <CachedImage source={{ uri: avatarImageUri(entry.avatarUrl) ?? undefined }} style={s.avatarImg} fallbackLabel="" />
            ) : (
              <Text style={s.initials}>{entry.isSelf ? '+' : initialsOf(entry.label)}</Text>
            )}
          </View></View>
          <Text style={s.label} numberOfLines={1}>
            {entry.label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  row: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md },
  item: { alignItems: 'center', width: 76 },
  pressed: { transform: [{ scale: 0.96 }], opacity: 0.85 },
  // A ring with air between it and the face.
  ring: {
    width: avatar.s72,
    height: avatar.s72,
    borderRadius: radius.pill,
    borderWidth: 3,
    borderColor: color.signal,
    padding: 3,
  },
  ringSelf: { borderColor: color.haze },
  face: { flex: 1, borderRadius: radius.pill, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImg: { width: '100%', height: '100%' },
  initials: { fontSize: 21, lineHeight: 26, letterSpacing: -0.6, color: color.ink, fontWeight: '800' },
  label: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: color.ink, fontWeight: '600', marginTop: space.xs },
});
