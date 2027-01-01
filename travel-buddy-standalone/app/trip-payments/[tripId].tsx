/**
 * The viewer's own Trail payments of one trip, without the trip.
 *
 * A payment can outlive the trip, or the viewer's place on it, and then the trip's page does not
 * open any more. The notice about such a payment opens this screen. The server checks whose
 * payments they are: somebody else sees none.
 */
import React from 'react';
import { View, ScrollView, StyleSheet, Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';

import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { TripFareFollowup } from '../../src/features/trips/planning/TrailFarePayments';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { brand } from '../../src/theme/brand.ts';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';

export default function TripPaymentsScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { isAuthed } = useSession();
  const bottomInset = usePlainBottomInset();
  return (
    <View style={s.root}>
      <AppHeader variant="detail" title="Trail payments" onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/trips'))} />
      {isAuthed && typeof tripId === 'string' ? (
        <ScrollView contentContainerStyle={[s.list, { paddingBottom: bottomInset + 24 }]} testID="trip-payments-screen">
          <Text style={s.body}>Ending a trip, or leaving it, does not cancel or refund a payment.</Text>
          <TripFareFollowup tripId={tripId} open />
        </ScrollView>
      ) : (
        <View style={s.list}>
          <Text style={s.body}>Sign in to see your payments.</Text>
          <RoundButton title="Sign in" onPress={() => router.push('/(auth)/sign-in' as never)} style={s.button} />
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  list: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingTop: 10, paddingHorizontal: 20, gap: 14 },
  body: { fontSize: 19, lineHeight: 27, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  button: { marginTop: 10 },
});
