/**
 * PlaceStatusBadge — what a place page says when the place is not simply there and in use.
 * An active place has no badge. "Not confirmed yet" says nothing about being open: a place
 * gets that status when a merge is undone and nobody knows what was true before.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { radius, space, type as t } from '../../theme/tokens.ts';
import type { PlaceStatus } from '../../types/canonicalPlace.ts';

const BADGES: Record<Exclude<PlaceStatus, 'active'>, { label: string; tint: string }> = {
  closed:             { label: 'Closed',             tint: '#DC2626' },
  temporarily_closed: { label: 'Temporarily closed', tint: '#F59E0B' },
  moved:              { label: 'Moved',              tint: '#6B7280' },
  unverified:         { label: 'Not confirmed yet',  tint: '#6B7280' },
};

export function PlaceStatusBadge({ status }: { status: PlaceStatus }) {
  if (status === 'active') return null;
  const { label, tint } = BADGES[status];
  return (
    <View style={[s.badge, { backgroundColor: tint + '18', borderColor: tint + '44' }]}>
      <Text style={[s.text, { color: tint }]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    marginBottom: space.xs,
  },
  text: { ...t.small, fontWeight: '700', fontSize: 12 },
});
