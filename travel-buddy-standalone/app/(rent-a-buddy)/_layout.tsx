import React from 'react';
import { Stack } from 'expo-router';
import { RentABuddyGate } from '../../src/components/rentBuddy/RentABuddyGate';

export default function RentABuddyLayout() {
  return <RentABuddyGate><Stack screenOptions={{ headerShown: false }} /></RentABuddyGate>;
}
