/** Names who made the map, on the map itself: OpenStreetMap and OpenFreeMap ask for that. A tap shows the whole credit. */
import React from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text } from 'react-native';
import { MAP_CREDIT } from '../../constants/mapStyle.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { radius } from '../../theme/tokens.ts';
import { mapInk } from './mapLook.ts';

export function MapCredit() {
  return (
    <Pressable
      style={s.badge}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="About this map" accessibilityValue={{ text: '© OpenStreetMap' }}
      onPress={() => Alert.alert('About this map', MAP_CREDIT, [
        { text: 'Copyright page', onPress: () => { void Linking.openURL('https://www.openstreetmap.org/copyright').catch(() => undefined); } },
        { text: 'OK', style: 'cancel' },
      ])}
    >
      <Text style={s.text}>© OpenStreetMap</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  badge: { backgroundColor: mapChrome.surface, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5 },
  text: { color: mapInk.quiet, fontSize: 12, lineHeight: 17, fontWeight: '600', letterSpacing: -0.1 },
});
