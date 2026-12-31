/**
 * PlaceStatusBadge — what a place page says when the place is not simply there and in use.
 * An active place has no badge. "Not confirmed yet" says nothing about being open: a place
 * gets that status when a merge is undone and nobody knows what was true before.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CircleAlert, CircleHelp, CircleX, MapPinOff, type LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import type { PlaceStatus } from '../../types/canonicalPlace.ts';

const BADGES: Record<Exclude<PlaceStatus, 'active'>, { label: string; icon: LucideIcon }> = {
  closed:             { label: 'Closed',             icon: CircleX },
  temporarily_closed: { label: 'Temporarily closed', icon: CircleAlert },
  moved:              { label: 'Moved',              icon: MapPinOff },
  unverified:         { label: 'Not confirmed yet',  icon: CircleHelp },
};

/** `onPhoto`: over the name of the place, where the ground is dark. */
export function PlaceStatusBadge({ status, onPhoto }: { status: PlaceStatus; onPhoto?: boolean }) {
  if (status === 'active') return null;
  const { label, icon: Icon } = BADGES[status];
  return (
    <View style={[s.badge, onPhoto ? s.onPhoto : null]}>
      <Icon size={18} strokeWidth={2.4} color={onPhoto ? brand.ink : brand.paper} />
      <Text style={[s.text, onPhoto ? s.textOnPhoto : null]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  badge: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36, paddingLeft: 11, paddingRight: 14, paddingVertical: 6, borderRadius: 18, backgroundColor: brand.ink },
  onPhoto: { backgroundColor: brand.paper },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  textOnPhoto: { color: brand.ink },
});
