import React from 'react';
import { Pressable, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { TripSavedPlacesSection } from '../../../src/components/TripPage.tsx';

export default function ParisTrip() {
  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Pressable accessibilityRole="button" onPress={() => router.back()} style={{ padding: 24 }}>
        <Text>Trips</Text>
      </Pressable>
      <TripSavedPlacesSection tripId="maestro-paris" />
    </SafeAreaView>
  );
}
