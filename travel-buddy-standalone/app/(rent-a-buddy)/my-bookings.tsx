/**
 * What the traveller booked and asked for: open requests (their offers), bookings that are still going, and past ones.
 * The way back to a booking or an offer once the app was closed. A Buddy's own sessions: buddy-dashboard/sessions.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight } from 'lucide-react-native';
import { color, layout, radius, space, type as t } from '../../src/theme/tokens';
import { TravelEmptyState, TravelErrorState, TravelLoadingState } from '../../src/components/primitives';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { TryAgain } from '../../src/components/ui/TryAgain';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { formatISODay } from '../../src/lib/dateTime/formatters';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { bookingErrorCopy, listMyBookings, listMySentRequests, type BuddyBooking, type BuddyRequest } from '../../src/services/rentABuddy';
import { describeGateRefusal, type GateRefusal } from '../../src/services/rentABuddyGates';
import { bookingStatusLabel } from '../../src/services/rentABuddyLifecycle';

const OVER = ['completed', 'declined', 'expired', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy'];
type Row = { id: string; title: string; about: string; status: string; open: () => void };

const day = (date: string | null) => date ? formatISODay(date, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'Any day';
const words = (value: string) => { const text = value.replace(/_/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const when = (date: string | null, time: string | null) => `${day(date)}${time ? ` · ${time.slice(0, 5)}` : ''}`;
const order = (b: BuddyBooking) => `${b.bookingDate} ${b.startTime ?? ''}`;

const bookingRow = (b: BuddyBooking): Row => ({
  id: b.id, title: when(b.bookingDate, b.startTime), status: bookingStatusLabel(b.status),
  about: `${words(b.category)} · ${b.city} · ${b.durationH}h · ${people(b.groupSize)}`,
  open: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: b.id } }),
});
const requestRow = (r: BuddyRequest): Row => ({
  id: r.id, title: when(r.desiredDate, r.desiredTime), status: 'See offers',
  about: `${words(r.category)} · ${r.city} · ${people(r.groupSize)}`,
  open: () => router.push({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId: r.id } }),
});

export default function MyBookingsScreen() {
  return <MyBookings key={usePrivateSurfaceKey()} />;
}

function MyBookings() {
  const insets = useSafeAreaInsets();
  const [bookings, setBookings] = useState<BuddyBooking[] | null>(null);
  const [requests, setRequests] = useState<BuddyRequest[]>([]);
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false), run = useRef(0);

  const load = useCallback(async () => {
    const mine = ++run.current;
    const [booked, asked] = await Promise.all([listMyBookings(), listMySentRequests()]);
    if (mine !== run.current) return;
    setError(null); setGate(null); setStale(false);
    if (!booked.ok) {
      const refused = describeGateRefusal(booked.error, booked.gate);
      if (refused) setGate(refused);
      else if (loaded.current && isTemporaryFailure(booked)) setStale(true);
      else setError(bookingErrorCopy(booked.error, 'Your bookings could not be loaded.'));
      return;
    }
    loaded.current = true;
    setBookings(booked.data?.bookings ?? []);
    setRequestsFailed(!asked.ok);
    if (asked.ok) setRequests((asked.data?.requests ?? []).filter((r) => r.status === 'open' && !(Date.parse(r.expiresAt) <= Date.now())));
  }, []);
  useFocusEffect(useCallback(() => { void load(); return () => { run.current += 1; }; }, [load]));

  const refresh = async () => { setRefreshing(true); try { await load(); } finally { setRefreshing(false); } };
  const again = () => { setError(null); setGate(null); void load(); };

  let body: React.ReactNode;
  if (gate) body = <RabGateRefusalState refusal={gate} onRetry={again} testID="my-bookings-gate" />;
  else if (error) body = <TravelErrorState title="Couldn't load your bookings" sub={error} onRetry={again} />;
  else if (!bookings) body = <TravelLoadingState label="Loading your bookings…" />;
  else {
    const past = bookings.filter((b) => OVER.includes(b.status)).sort((a, b) => order(b).localeCompare(order(a)));
    const going = bookings.filter((b) => !OVER.includes(b.status)).sort((a, b) => order(a).localeCompare(order(b)));
    const sections = [
      { title: 'Open requests', data: requests.map(requestRow) }, { title: 'Current', data: going.map(bookingRow) }, { title: 'Past', data: past.map(bookingRow) },
    ].filter((part) => part.data.length > 0);
    body = (
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.sm }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={requestsFailed ? (
          <View style={s.failed}>
            <Text accessibilityRole="alert" style={s.about}>Your open requests could not be loaded.</Text>
            <TryAgain onPress={() => void load()} />
          </View>
        ) : null}
        ListEmptyComponent={requestsFailed ? null : (
          <TravelEmptyState
            title="No bookings yet"
            sub="When you book a Buddy or ask for one, you find it here."
            action="Find a Buddy"
            onAction={() => router.push('/(rent-a-buddy)/search' as any)}
          />
        )}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={s.section}>{section.title}</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" onPress={item.open} style={({ pressed }) => [s.row, pressed && { opacity: layout.pressedOpacity }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.title}>{item.title}</Text>
              <Text style={s.about}>{item.about}</Text>
              <Text style={s.status}>{item.status}</Text>
            </View>
            <ChevronRight size={16} color={color.mute} />
          </Pressable>
        )}
      />
    );
  }
  return (
    <View style={s.page}>
      <BuddyPageHeader title="My bookings" />
      <StaleNote show={stale} onRetry={() => void load()} />
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  section: { ...t.heading, color: color.ink, marginTop: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  title: { ...t.bodyStrong, color: color.ink },
  about: { ...t.small, color: color.mute },
  status: { ...t.small, color: color.deep, fontWeight: '700' },
  failed: { alignItems: 'center', gap: space.sm, paddingTop: space.lg },
});
