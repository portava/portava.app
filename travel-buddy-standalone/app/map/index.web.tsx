/**
 * app/map/index.web.tsx — web-platform stub for the full-screen map route.
 *
 * Metro selects this file when bundling for web, which keeps every byte of
 * @maplibre/maplibre-react-native out of the web bundle entirely.
 * The native implementation lives in app/map/index.tsx.
 */
import React from 'react';
import { Text, Pressable } from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { MapGate, gate } from '../../src/components/map/MapGate.tsx';

export default function FullScreenMapScreenWeb() {
  return (
    <MapGate lead="The full map is in the" accent="app" text="Open the Rumazi app on your phone to explore the interactive map.">
      <Pressable accessibilityRole="button" style={({ pressed }) => [gate.main, pressed && gate.pressed]} onPress={() => returnToPreviousScreen('/(tabs)/discovery')}>
        <Text style={gate.mainText}>Go back</Text>
      </Pressable>
    </MapGate>
  );
}
