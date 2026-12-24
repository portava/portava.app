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
import { color, space, type as t } from '../../src/theme/tokens';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset'; import { tr } from '../../src/i18n/index.ts';

export default function TripPaymentsScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { isAuthed } = useSession();
  const bottomInset = usePlainBottomInset();
  return (
    <View style={s.root}>
      <AppHeader variant="detail" title={tr('tripPayments.trailPayments')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/trips'))} />
      {isAuthed && typeof tripId === 'string' ? (
        <ScrollView contentContainerStyle={[s.list, { paddingBottom: bottomInset + space.lg }]} testID="trip-payments-screen">
          <Text style={s.body}>{tr('tripPayments.endingTripLeavingDoesNotCancelRefund')}</Text>
          <TripFareFollowup tripId={tripId} open />
        </ScrollView>
      ) : (
        <View style={s.list}><Text style={s.body}>{tr('tripPayments.signSeePayments')}</Text></View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  list: { padding: space.lg, gap: space.md },
  body: { ...t.small, color: color.mute },
});
