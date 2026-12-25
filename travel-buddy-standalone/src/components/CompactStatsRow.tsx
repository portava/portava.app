import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import type { PassportStats } from '../services/passportStamps.ts';
import { getPassportStats } from '../services/passportStamps.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { formatCompact, tr } from '../i18n/index.ts';

interface Props {
  tripCount?: number;
  followersCount?: number;
  followingCount?: number;
  onCellPress?: (label: string) => void;
  onFollowersPress?: () => void;
  onFollowingPress?: () => void;
}

function fmt(n: number | undefined | null): string {
  const v = n ?? 0;
  if (!Number.isFinite(v) || isNaN(v)) return '0';
  if (v >= 1_000_000) return formatCompact((v / 1_000_000).toFixed(1), 'M');
  if (v >= 1000) return formatCompact((v / 1000).toFixed(1), 'k');
  return String(v);
}

export function CompactStatsRow({
  tripCount,
  followersCount,
  followingCount,
  onCellPress,
  onFollowersPress,
  onFollowingPress,
}: Props) {
  const [liveStats, setLiveStats] = useState<PassportStats | null>(null);

  useEffect(() => {
    getPassportStats()
      .then((res) => { if (res.ok) setLiveStats(res.data); })
      .catch(() => {});
  }, []);

  const trips      = tripCount ?? 0;
  const cities     = liveStats?.cities ?? 0;
  const postcards  = liveStats?.totalStamps != null ? liveStats.totalStamps : 0;
  const followers  = followersCount ?? 0;
  const following  = followingCount ?? 0;

  const items: Array<{ n: number; label: string; onPress?: () => void }> = [
    { n: trips,     label: tr('ui.trips'),      onPress: () => onCellPress?.('Trips') }, // i18n-ignore: onCellPress gets the name of the cell, not its label
    { n: cities,    label: tr('ui.cities'),     onPress: () => onCellPress?.('Cities') }, // i18n-ignore: the name of the cell
    { n: postcards, label: tr('ui.postcards'),  onPress: () => onCellPress?.('Postcards') }, // i18n-ignore: the name of the cell
    { n: followers, label: tr('common.followers'),  onPress: onFollowersPress ?? (() => onCellPress?.('Followers')) }, // i18n-ignore: the name of the cell
    { n: following, label: tr('passport.followingLabel'),  onPress: onFollowingPress ?? (() => onCellPress?.('Following')) }, // i18n-ignore: the name of the cell
  ];

  return (
    <View style={st.row}>
      {items.map((item, i) => (
        <React.Fragment key={item.label}>
          {i > 0 && <View style={st.divider} />}
          <Pressable
            style={({ pressed }) => [st.cell, pressed && st.cellPressed]}
            onPress={item.onPress}
            accessibilityLabel={`${item.n} ${item.label}`}
            accessibilityRole="button"
          >
            <Text style={st.n}>{fmt(item.n)}</Text>
            <Text style={st.l}>{item.label.toUpperCase()}</Text>
          </Pressable>
        </React.Fragment>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze,
    marginHorizontal: space.lg, marginTop: 0,
    paddingVertical: 10,
  },
  cell: { flex: 1, alignItems: 'center', gap: 1, paddingVertical: 2 },
  cellPressed: { opacity: 0.55 },
  divider: { width: 1, height: 28, backgroundColor: color.haze },
  n: { ...t.heading, color: color.ink, fontSize: 17 },
  l: { fontFamily: 'Courier', fontSize: 7, color: color.mute, letterSpacing: 0.5, fontWeight: '700' },
});
