import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { RelationshipLabel } from '../../hooks/useRelationshipLabel.ts';
import { color, radius } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

const CONFIG: Record<RelationshipLabel, { label: string; bg: string; text: string } | null> = {
  blocked_by_you: { label: tr('ui.blocked2'), bg: '#FEE2E2', text: '#DC2626' },
  blocked_you: { label: tr('ui.blockedYou'), bg: '#FEE2E2', text: '#DC2626' },
  mutual: { label: tr('ui.mutual'), bg: color.signal + '20', text: color.signal },
  following: { label: tr('common.following'), bg: color.deep + '20', text: color.deep },
  follower: { label: tr('ui.followsYou'), bg: color.haze, text: color.mute },
  friend: { label: tr('ui.friend'), bg: '#F0FFF4', text: '#16A34A' },
  restricted: { label: tr('ui.restricted'), bg: '#FEF9C3', text: '#92400E' },
  muted: { label: tr('ui.muted'), bg: color.haze, text: color.mute },
  none: null,
};

interface Props {
  label: RelationshipLabel;
}

export function RelationshipBadge({ label }: Props) {
  const cfg = CONFIG[label];
  if (!cfg) return null;
  return (
    <View style={[s.badge, { backgroundColor: cfg.bg }]}>
      <Text style={[s.text, { color: cfg.text }]}>{cfg.label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    alignSelf: 'flex-start',
  },
  text: { fontSize: 11, fontWeight: '600' },
});
