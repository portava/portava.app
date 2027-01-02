import React, { useCallback, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { categoryStorageKey } from '../../../src/components/savedPlacesMapFilterStorage.ts';
import { toggleSave } from '../../../src/services/discoveryBookmarks.ts';

const trip = 'maestro-paris';
const filterKey = categoryStorageKey(trip);

async function seed() {
  await AsyncStorage.removeItem(filterKey);
  const pins = [
    ['park', 'Luxembourg Gardens', 'Parks', 48.846, 2.337],
    ['museum', 'Louvre', 'Museums', 48.861, 2.336],
    ['bistro', 'Le Marais Bistro', 'Restaurants', 48.857, 2.358],
  ] as const;
  for (const [id, name, category, lat, lng] of pins) {
    await toggleSave({ id, name, category, lat, lng, type: null, address: null, savedAt: Date.now() }, trip, true);
  }
}

// Seed once per cold launch. Returning to the list must read the actual stored
// value, even when the map already hides an unavailable category.
let seeded: Promise<void> | undefined;
export default function Trips() {
  const [filter, setFilter] = useState<string>();
  useFocusEffect(useCallback(() => {
    let focused = true;
    setFilter(undefined);
    seeded ??= seed();
    seeded.then(() => AsyncStorage.getItem(filterKey)).then(
      raw => { if (focused) setFilter(raw ?? 'All'); },
      () => { if (focused) setFilter('Storage error'); },
    );
    return () => { focused = false; };
  }, []));
  return (
    <SafeAreaView style={{ flex: 1, padding: 32 }}>
      <Text testID="maestro-trips">Trips</Text>
      {filter !== undefined && <>
        <Text>Stored filter {filter}</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push('/paris')} style={{ paddingVertical: 24 }}>
          <Text>Paris Trip</Text>
        </Pressable>
      </>}
    </SafeAreaView>
  );
}
