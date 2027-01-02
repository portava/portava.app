/**
 * Trails — browse and search Discovery Trails (owner decision 2026-10-04:
 * Trails are a user-facing feature). The behaviour is TrailsBrowser's.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';

import { AppHeader } from '../../src/components/ui/AppHeader';
import { firstParam } from '../../src/lib/routeParams.ts';
import { TrailsBrowser } from '../../src/features/discovery/trails/TrailsBrowser.tsx';
import { brand } from '../../src/theme/brand.ts';
import { useSession } from '../../src/context/SessionContext.tsx';

export default function TrailsScreen() {
  const params = useLocalSearchParams<{ destination?: string | string[] }>();
  const destination = firstParam(params.destination) ?? null;
  const { userId } = useSession();
  return (
    <View style={s.root}>
      <AppHeader variant="detail" title="Trails" onBack={() => returnToPreviousScreen('/(tabs)/discovery')} />
      <TrailsBrowser
        key={userId ?? 'guest'}
        initialDestination={destination}
        onOpen={(id) => router.push(`/trails/${encodeURIComponent(id)}` as never)}
        onCreate={(d) => router.push((d ? `/trails/new?destination=${encodeURIComponent(d)}` : '/trails/new') as never)}
        onReviewSuggestions={userId ? () => router.push('/trails/suggestions' as never) : undefined}
      />
    </View>
  );
}

const s = StyleSheet.create({ root: { flex: 1, backgroundColor: brand.paper } });
