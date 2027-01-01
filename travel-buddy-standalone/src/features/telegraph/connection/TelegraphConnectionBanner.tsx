/**
 * The one line that says, truthfully, when messaging is not working right —
 * §30A.15's OFFLINE / RECONNECTING / POOR_CONNECTION. Nothing is drawn while
 * the connection is fine. Announced politely to screen readers, because a
 * change in whether messages can arrive is news.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CloudOff, RefreshCw, Wifi } from 'lucide-react-native';

import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { say } from '../ui/look.ts';
import { connectionCopy } from './connectionState.ts';
import { useTelegraphConnection } from './connectionMonitor.ts';

export function TelegraphConnectionBanner() {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const v = useTelegraphConnection();
  const copy = connectionCopy(v);
  if (!copy) return null;
  const Icon = v.state === 'OFFLINE' ? CloudOff : v.state === 'RECONNECTING' ? RefreshCw : Wifi;
  return (
    <View
      style={[s.bar, v.state === 'OFFLINE' ? s.barOffline : s.barSoft]}
      testID={`telegraph-connection-${v.state}`}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <Icon size={16} strokeWidth={2.3} color={v.state === 'OFFLINE' ? palette.surface : palette.mute} />
      <Text style={[s.text, v.state === 'OFFLINE' ? s.textOffline : null]}>{copy}</Text>
    </View>
  );
}

// census T123: OFFLINE inverts the surface in either scheme (ink on light, light on dark).
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 9, marginHorizontal: 12, marginBottom: 8, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9 },
  barOffline: { backgroundColor: p.recvText },
  /** Late, not lost: a quiet line. Only a connection that is gone gets a ground of its own. */
  barSoft: { paddingVertical: 1, paddingHorizontal: 4 },
  text: { ...say.small, flex: 1, color: p.mute },
  textOffline: { color: p.surface },
});
