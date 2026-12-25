/**
 * What the traveller booked and asked for: open requests (their offers), bookings that are still going, waitlists (leave them
 * here), and past bookings.
 * The way back to a booking or an offer once the app was closed. A Buddy's own sessions: buddy-dashboard/sessions.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight } from '../../src/components/icons/directional'; import { formatSpan, tr } from '../../src/i18n/index.ts'; import { dotted } from '../../src/lib/inLine.ts';
import { color, layout, radius, space, type as t } from '../../src/theme/tokens';
import { TravelEmptyState, TravelErrorState, TravelLoadingState } from '../../src/components/primitives';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { TryAgain } from '../../src/components/ui/TryAgain';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { formatISODay } from '../../src/lib/dateTime/formatters';
import { notDone } from '../../src/lib/notDone';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { bookingErrorCopy, getMyWaitlist, leaveWaitlist, listMyBookings, listMySentRequests, type BuddyBooking, type BuddyRequest } from '../../src/services/rentABuddy';
import { describeGateRefusal, type GateRefusal } from '../../src/services/rentABuddyGates';
import { bookingStatusLabel } from '../../src/services/rentABuddyLifecycle';
import { showClock } from '../../src/lib/meetupTime.ts';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';

const OVER = ['completed', 'declined', 'expired', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy'];
type Row = { id: string; title: string; about: string; status: string; open?: () => void; leave?: () => void };
type Wait = { id: string; city: string; category: string | null };

const day = (date: string | null) => date ? formatISODay(date, { weekday: 'short', month: 'short', day: 'numeric' }) : tr('buddy.anyDay');
const people = (n: number) => tr('buddyHost.people', { count: n });
const when = (date: string | null, time: string | null) => dotted(day(date), time && showClock(time, 'numeric'));
const order = (b: BuddyBooking) => `${b.bookingDate} ${b.startTime ?? ''}`;

const bookingRow = (b: BuddyBooking): Row => ({
  id: b.id, title: when(b.bookingDate, b.startTime), status: bookingStatusLabel(b.status),
  about: dotted(buddyServiceName(b.category), b.city, formatSpan(b.durationH, 'hour'), people(b.groupSize)),
  open: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: b.id } }),
});
const requestRow = (r: BuddyRequest): Row => ({
  id: r.id, title: when(r.desiredDate, r.desiredTime), status: tr('buddy.seeOffers'),
  about: dotted(buddyServiceName(r.category), r.city, people(r.groupSize)),
  open: () => router.push({ pathname: '/(rent-a-buddy)/offers' as any, params: { requestId: r.id } }),
});

export default function MyBookingsScreen() {
  return <MyBookings key={usePrivateSurfaceKey()} />;
}

function MyBookings() {
  const insets = useSafeAreaInsets();
  const [bookings, setBookings] = useState<BuddyBooking[] | null>(null);
  const [requests, setRequests] = useState<BuddyRequest[]>([]);
  const [waits, setWaits] = useState<Wait[]>([]);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false), run = useRef(0);

  const load = useCallback(async () => {
    const mine = ++run.current;
    const [booked, asked, waiting] = await Promise.all([listMyBookings(), listMySentRequests(), getMyWaitlist()]);
    if (mine !== run.current) return;
    setError(null); setGate(null); setStale(false);
    if (!booked.ok) {
      const refused = describeGateRefusal(booked.error, booked.gate);
      if (refused) setGate(refused);
      else if (loaded.current && isTemporaryFailure(booked)) setStale(true);
      else setError(bookingErrorCopy(booked.error, tr('buddy.yourBookingsCouldNotBeLoaded')));
      return;
    }
    loaded.current = true;
    setBookings(booked.data?.bookings ?? []);
    setFailed(asked.ok ? (waiting.ok ? null : tr('buddy.waitlistsNotLoaded')) : waiting.ok ? tr('buddy.openRequestsNotLoaded') : tr('buddy.openRequestsAndWaitlistsNotLoaded'));
    if (waiting.ok) setWaits(waiting.data?.waitlist ?? []);
    if (asked.ok) setRequests((asked.data?.requests ?? []).filter((r) => r.status === 'open' && !(Date.parse(r.expiresAt) <= Date.now())));
  }, []);
  useFocusEffect(useCallback(() => { void load(); return () => { run.current += 1; }; }, [load]));

  const refresh = async () => { setRefreshing(true); try { await load(); } finally { setRefreshing(false); } };
  const leave = async (wait: Wait) => {
    if (leaving) return;
    setLeaving(wait.id);
    const left = await leaveWaitlist(wait.city);
    setLeaving(null);
    if (left.ok) setWaits((now) => now.filter((w) => w.id !== wait.id));
    else notDone('leave this waitlist', left.error);
  };
  const again = () => { setError(null); setGate(null); void load(); };

  let body: React.ReactNode;
  if (gate) body = <RabGateRefusalState refusal={gate} onRetry={again} testID="my-bookings-gate" />;
  else if (error) body = <TravelErrorState title={tr('buddyHost.couldntLoadYourBookings')} sub={error} onRetry={again} />;
  else if (!bookings) body = <TravelLoadingState label={tr('buddy.loadingYourBookings')} />;
  else {
    const past = bookings.filter((b) => OVER.includes(b.status)).sort((a, b) => order(b).localeCompare(order(a)));
    const going = bookings.filter((b) => !OVER.includes(b.status)).sort((a, b) => order(a).localeCompare(order(b)));
    const sections = [
      { title: tr('buddy.openRequests'), data: requests.map(requestRow) }, { title: tr('buddy.currentBookings'), data: going.map(bookingRow) },
      { title: tr('buddy.waitlists'), data: waits.map((w): Row => ({ id: w.id, title: w.city, about: w.category ? buddyServiceName(w.category) : tr('buddy.anyKindOfBuddy'), status: tr('buddy.weTellYouWhenBuddyIsThere'), leave: () => void leave(w) })) },
      { title: tr('buddy.pastBookings'), data: past.map(bookingRow) },
    ].filter((part) => part.data.length > 0);
    body = (
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.sm }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={failed ? (
          <View style={s.failed}>
            <Text accessibilityRole="alert" style={s.about}>{failed}</Text>
            <TryAgain onPress={() => void load()} />
          </View>
        ) : null}
        ListEmptyComponent={failed ? null : (
          <TravelEmptyState
            title={tr('buddy.noBookingsYet')}
            sub={tr('buddy.whenYouBookYouFindItHere')}
            action={tr('buddy.findABuddy')}
            onAction={() => router.push('/(rent-a-buddy)/search' as any)}
          />
        )}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={s.section}>{section.title}</Text>}
        renderItem={({ item }) => item.leave ? (
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Text style={s.title}>{item.title}</Text>
              <Text style={s.about}>{item.about}</Text>
              <Text style={s.about}>{item.status}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddy.leaveTheWaitlistFor', { city: item.title })} disabled={leaving === item.id} onPress={item.leave} style={s.leave}>
              <Text style={s.status}>{leaving === item.id ? tr('buddy.leavingWaitlist') : tr('common.leave')}</Text>
            </Pressable>
          </View>
        ) : (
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
      <BuddyPageHeader title={tr('buddy.myBookings')} />
      <StaleNote show={stale} onRetry={() => void load()} />
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  section: { ...t.heading, color: color.ink, marginTop: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  leave: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  title: { ...t.bodyStrong, color: color.ink },
  about: { ...t.small, color: color.mute },
  status: { ...t.small, color: color.deep, fontWeight: '700' },
  failed: { alignItems: 'center', gap: space.sm, paddingTop: space.lg },
});
