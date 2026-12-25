/** Names who made the map, on the map itself: OpenStreetMap and OpenFreeMap ask for that. A tap shows the whole credit. */
import React from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text } from 'react-native';
import { MAP_CREDIT } from '../../constants/mapStyle.ts';
import { radius } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export function MapCredit() {
  return (
    <Pressable
      style={s.badge}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={tr('map.aboutThisMap')}
      onPress={() => Alert.alert(tr('map.aboutThisMap'), MAP_CREDIT, [
        { text: tr('map.copyrightPage'), onPress: () => { void Linking.openURL('https://www.openstreetmap.org/copyright').catch(() => undefined); } },
        { text: tr('common.ok'), style: 'cancel' },
      ])}
    >
      <Text style={s.text}>© OpenStreetMap</Text>{/* i18n-ignore: a name */}
    </Pressable>
  );
}

const s = StyleSheet.create({
  badge: { backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 },
  text: { color: '#fff', fontSize: 10 },
});
