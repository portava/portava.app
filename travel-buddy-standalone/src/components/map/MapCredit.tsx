/** Names who made the map, on the map itself: OpenStreetMap and OpenFreeMap ask for that. A tap shows the whole credit. */
import React from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text } from 'react-native';
import { MAP_CREDIT } from '../../constants/mapStyle.ts';
import { radius } from '../../theme/tokens.ts';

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
  badge: { backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 },
  text: { color: '#fff', fontSize: 10 },
});
