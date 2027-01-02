/**
 * Join requests — the hosts' review screen (TRIP-F06, WP-10; census-trips §77, §79).
 *
 * Every pending request on every trip the viewer owns or co-hosts (GET
 * /trips/join-requests), grouped by trip, each approved or declined in place.
 * The list is JoinRequestsList, the same component the trip page mounts for a
 * single trip. Trip titles are enrichment only: if they cannot be read the
 * requests still list, under a neutral heading.
 */
import React, { useEffect, useState } from 'react';
import { View, ScrollView, StyleSheet } from 'react-native';
import { UserPlus } from 'lucide-react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';

import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { listMyTrips } from '../../src/services/trips';
import { JoinRequestsList } from '../../src/features/trips/joinRequests/JoinRequestsList.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { brand } from '../../src/theme/brand.ts';
import { space } from '../../src/theme/tokens';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';

export default function TripJoinRequestsScreen() {
  const { isAuthed } = useSession();
  const bottomInset = usePlainBottomInset();
  const [titles, setTitles] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isAuthed) return;
    let cancelled = false;
    listMyTrips()
      .then((rows) => {
        if (cancelled) return;
        const m: Record<string, string> = {};
        for (const r of rows) m[r.id] = r.title ?? r.destinationCity ?? 'Your trip';
        setTitles(m);
      })
      .catch(() => { /* headings fall back to a neutral label */ });
    return () => { cancelled = true; };
  }, [isAuthed]);

  return (
    <View style={s.root}>
      <AppHeader variant="detail" title="Join requests" onBack={() => returnToPreviousScreen('/(tabs)/trips')} />
      {!isAuthed ? (
        <View style={s.center}>
          <EmptyState
            icon={UserPlus} title="Who wants to come along"
            description="Sign in to review who has asked to join your trips."
            primaryAction={{ label: 'Go back', onPress: () => returnToPreviousScreen('/(tabs)/trips') }}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={[s.list, { paddingBottom: bottomInset + space.lg }]} testID="join-requests-screen">
          <JoinRequestsList tripTitles={titles} />
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  center: { flex: 1, justifyContent: 'center' },
  list: { width: '100%', maxWidth: 720, alignSelf: 'center' },
});
