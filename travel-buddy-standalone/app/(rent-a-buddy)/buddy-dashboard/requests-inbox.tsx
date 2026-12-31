import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, RefreshControl,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Clock3, Languages, UserSearch, Wallet } from 'lucide-react-native';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { showClock } from '../../../src/lib/meetupTime.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { Line, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { PassHead, QUIET, WorkLoading, answerTime, pictureFor } from '../../../src/components/buddyWork/WorkKit.tsx';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { bookingErrorCopy, getMatchingRequests, type BuddyRequest } from '../../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { deadlinePassed, useDeadlineClock } from '../../../src/hooks/useDeadlineClock';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

function RequestCard({ item, photo, first, onPress }: { item: BuddyRequest; photo?: 'city' | 'service'; first: boolean; onPress: () => void }) {
  'use no memo';
  const facts = [item.desiredTime && showClock(item.desiredTime, 'numeric'), `${item.durationMinutes / 60}h`, item.groupSize > 1 ? countOf(item.groupSize, 'person', 'people') : null];
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [c.card, pressed && c.pressed]} onPress={onPress}>
      <PassHead service={item.category} city={item.city} date={item.desiredDate} photo={photo} left={answerTime(item.expiresAt, Date.now())} line={item.city} />
      <View style={c.words}>
        <Line icon={Clock3} on={brand.paper}>{facts.filter(Boolean).join(' · ')}</Line>
        {item.budgetMaxUsd != null ? <Line icon={Wallet} on={brand.paper}>{`Up to ${dollarsText(item.budgetMaxUsd)}/hr`}</Line> : null}
        {item.languageNeeded ? <Line icon={Languages} on={brand.paper}>{item.languageNeeded}</Line> : null}
        {item.notes ? <Text style={c.notes} numberOfLines={2}>{item.notes}</Text> : null}
        <View style={[c.offerBtn, first && { backgroundColor: brand.orange }]}>
          <Text style={c.offerBtnLabel}>Send Offer</Text>
          <ArrowRight size={20} strokeWidth={2.4} color={brand.ink} />
        </View>
      </View>
    </Pressable>
  );
}

export default function RequestsInbox() {
  return <OpenRequests key={usePrivateSurfaceKey()} />;
}

function OpenRequests() {
  const insets = useSafeAreaInsets();
  const [requests, setRequests] = useState<BuddyRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const reads = useRef(0); // the newest read wins
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);
  const now = useDeadlineClock(requests.map((request) => request.expiresAt));
  const open = requests.filter((request) => !deadlinePassed(request.expiresAt, now));

  const load = useCallback(async (silent = false) => {
    const read = ++reads.current;
    if (!silent) setLoading(true);
    const res = await getMatchingRequests();
    if (read !== reads.current) return;
    setLoading(false);
    setRefreshing(false);
    setError(null);
    const kept = loaded.current && isTemporaryFailure(res);
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(bookingErrorCopy(res.error, 'Please try again.')); return; }
    loaded.current = true;
    setRequests(res.data.requests);
  }, []);

  // Requests are matched, cancelled and expire while an offer is being written
  // on the next screen, so the queue re-reads each time it comes back.
  usePrivateFocusEffect(useCallback(() => {
    void load(loaded.current);
    return () => { reads.current++; };
  }, [load]));

  return (
    <View style={s.root}>
      <BuddyPageHeader inColumn title="Traveler Requests" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />
      {loading ? <WorkLoading label="Loading requests…" tall={330} rows={1} />
        : error ? <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Failed to load" sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        data={open}
        keyExtractor={(r) => r.id}
        contentContainerStyle={[column, s.list, { paddingBottom: insets.bottom + 48 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={() => { setRefreshing(true); load(true); }} />}
        ListHeaderComponent={<Text style={s.sub}>{`${open.length} open in your city`}</Text>}
        renderItem={({ item, index }) => (
          <RequestCard
            item={item} photo={pictureFor(open, index)} first={index === 0}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/buddy-dashboard/offer-create', params: { requestId: item.id } } as any)}
          />
        )}
        ListEmptyComponent={
          <EmptyState
            icon={UserSearch}
            title="No matching requests"
            description="When travelers post requests in your city and category, they'll appear here."
          />
        }
      /></>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 2, gap: 14 },
  sub: { paddingHorizontal: 8, fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, fontVariant: ['tabular-nums'], color: QUIET },
});

const c = StyleSheet.create({
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.9 },
  words: { gap: 11, padding: 18, paddingTop: 16 },
  notes: { fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.25, color: brand.paper },
  offerBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 12, marginTop: 8, backgroundColor: brand.paper },
  offerBtnLabel: { ...voice.button, fontSize: 17, color: brand.ink },
});
