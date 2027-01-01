/**
 * What the traveller booked and asked for: open requests (their offers), bookings that are still going, waitlists (leave them
 * here), and past bookings.
 * The way back to a booking or an offer once the app was closed. A Buddy's own sessions: buddy-dashboard/sessions.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Ticket } from 'lucide-react-native';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { Big, DayBlock, PAD, column } from '../../src/components/rentabuddy/BookingKit.tsx';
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
import { webState } from '../../src/lib/spokenOnWeb.ts';

const OVER = ['completed', 'declined', 'expired', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy'];
type Row = {
  id: string; title: string; about: string; status: string; open?: () => void; leave?: () => void;
  /** What the row draws: the day in a block, the city, and the hour and the length beside it. */
  date?: string | null; service?: string; city?: string; facts?: string;
  /** The next booking, over a photograph of its city. A past one is quiet, and one that waits for the traveller is orange. */
  tone?: 'next' | 'going' | 'ask' | 'past';
};
type Wait = { id: string; city: string; category: string | null };

const day = (date: string | null) => date ? formatISODay(date, 'en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'Any day';
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const when = (date: string | null, time: string | null) => `${day(date)}${time ? ` · ${showClock(time, 'numeric')}` : ''}`;
const order = (b: BuddyBooking) => `${b.bookingDate} ${b.startTime ?? ''}`;

const bookingRow = (tone: 'going' | 'past') => (b: BuddyBooking, i: number): Row => ({
  id: b.id, tone: tone === 'going' && i === 0 ? 'next' : tone, date: b.bookingDate, city: b.city, service: buddyServiceName(b.category),
  facts: [b.startTime && showClock(b.startTime, 'numeric'), `${b.durationH}h`, people(b.groupSize)].filter(Boolean).join(' · '), title: when(b.bookingDate, b.startTime), status: bookingStatusLabel(b.status),
  about: `${buddyServiceName(b.category)} · ${b.city} · ${b.durationH}h · ${people(b.groupSize)}`,
  open: () => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: b.id } }),
});
const requestRow = (r: BuddyRequest): Row => ({
  id: r.id, tone: 'ask', date: r.desiredDate, city: r.city, service: buddyServiceName(r.category),
  facts: [r.desiredTime && showClock(r.desiredTime, 'numeric'), people(r.groupSize)].filter(Boolean).join(' · '), title: when(r.desiredDate, r.desiredTime), status: 'See offers',
  about: `${buddyServiceName(r.category)} · ${r.city} · ${people(r.groupSize)}`,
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
      else setError(bookingErrorCopy(booked.error, 'Please try again.'));
      return;
    }
    loaded.current = true;
    setBookings(booked.data?.bookings ?? []);
    setFailed([!asked.ok && 'open requests', !waiting.ok && 'waitlists'].filter(Boolean).join(' and ') || null);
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
  else if (error) body = <ErrorState message={`Couldn't load your bookings. ${error}`} onRetry={again} />;
  else if (!bookings) body = <Loading />;
  else {
    const past = bookings.filter((b) => OVER.includes(b.status)).sort((a, b) => order(b).localeCompare(order(a)));
    const going = bookings.filter((b) => !OVER.includes(b.status)).sort((a, b) => order(a).localeCompare(order(b)));
    const sections = [
      { title: 'Open requests', data: requests.map(requestRow) }, { title: 'Current', data: going.map(bookingRow('going')) },
      { title: 'Waitlists', data: waits.map((w): Row => ({ id: w.id, title: w.city, about: w.category ? buddyServiceName(w.category) : 'Any kind of Buddy', status: 'We tell you when a Buddy is there', leave: () => void leave(w) })) },
      { title: 'Past', data: past.map(bookingRow('past')) },
    ].filter((part) => part.data.length > 0);
    body = (
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={[column, { paddingHorizontal: PAD, paddingBottom: insets.bottom + 32 }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={brand.orange} />}
        ListHeaderComponent={failed ? (
          <View style={s.failed}>
            <Text accessibilityRole="alert" style={s.failedText}>{`Your ${failed} could not be loaded.`}</Text>
            <TryAgain onPress={() => void load()} />
          </View>
        ) : null}
        ListEmptyComponent={failed ? null : (
          <View style={s.empty}><EmptyState
            icon={Ticket}
            title="No bookings yet"
            description="When you book a Buddy or ask for one, you find it here."
            primaryAction={{ label: 'Find a Buddy', onPress: () => router.push('/(rent-a-buddy)/search' as any) }}
          /></View>
        )}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={s.section}>{section.title}</Text>}
        renderItem={({ item }) => item.leave ? <WaitRow row={item} leaving={leaving === item.id} /> : item.tone === 'next' ? <NextPass row={item} /> : <DayRow row={item} />}
      />
    );
  }
  return (
    <View style={s.page}>
      <BuddyPageHeader inColumn title="My bookings" />
      <StaleNote show={stale} onRetry={() => void load()} />
      {body}
    </View>
  );
}

const spoken = (row: Row) => `${row.title}, ${row.about}, ${row.status}`;

/** The booking that comes next, as a pass with the city behind it. */
function NextPass({ row }: { row: Row }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken(row)} onPress={row.open} style={({ pressed }) => [s.next, pressed && s.pressed]}>
      <CityPhoto city={row.city} shade="foot" style={StyleSheet.absoluteFill} width={720} height={480} />
      <View style={s.statusPill}><Text style={s.statusText}>{row.status}</Text></View>
      <View style={s.nextFoot}>
        <DayBlock date={row.date} tone="orange" />
        <View style={s.words}>
          <Big byDay most={36} inset={2 * PAD + 32 + 14 + 84} style={s.nextCity}>{row.city ?? ''}</Big>
          <Text style={s.nextFacts}>{[row.service, row.facts].filter(Boolean).join(' · ')}</Text>
        </View>
      </View>
    </Pressable>
  );
}

/** A booking or a request: its day as a block, and what it is. */
function DayRow({ row }: { row: Row }) {
  const ask = row.tone === 'ask', past = row.tone === 'past';
  // In large print the way to the offers stands under the words, which need the width for themselves.
  const under = useWindowDimensions().fontScale > 1.3 && ask;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken(row)} onPress={row.open} style={({ pressed }) => [s.row, under && s.rowTall, pressed && s.pressed]}>
      <DayBlock date={row.date} tone={ask ? 'orange' : past ? 'soft' : 'ink'} />
      <View style={s.words}>
        <Text style={s.city}>{row.city}</Text>
        <Text style={s.facts}>{[row.service, row.facts].filter(Boolean).join(' · ')}</Text>
        {ask ? null : <Text style={[s.status, past && s.statusPast]}>{row.status}</Text>}
      </View>
      {ask ? <View style={[s.offers, under && s.offersUnder]}><Text style={s.offersText}>{row.status}</Text></View> : <ArrowRight size={22} strokeWidth={2.3} color={brand.ink} />}
    </Pressable>
  );
}

function WaitRow({ row, leaving }: { row: Row; leaving: boolean }) {
  return (
    <View style={s.wait}>
      <View style={s.words}>
        <Text style={s.city}>{row.title}</Text>
        <Text style={s.facts}>{row.about}</Text>
        <Text style={s.facts}>{row.status}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Leave the waitlist for ${row.title}`} accessibilityState={{ disabled: leaving, busy: leaving }} {...webState({ disabled: leaving, busy: leaving })} disabled={leaving} onPress={row.leave} style={({ pressed }) => [s.leave, pressed && s.pressed]}>
        {leaving ? <ActivityIndicator size="small" color={brand.ink} /> : null}
        <Text style={s.leaveText}>{leaving ? 'Leaving…' : 'Leave'}</Text>
      </Pressable>
    </View>
  );
}

/** The list in its shape while it is read. */
function Loading() {
  return (
    <View accessible accessibilityLabel="Loading your bookings" accessibilityState={{ busy: true }} style={[column, s.loading]}>
      <ShimmerBox width="46%" height={26} borderRadius={13} />
      <ShimmerBox width="100%" height={250} borderRadius={corner.card} />
      {[0, 1].map((i) => (
        <View key={i} style={s.loadingRow}>
          <ShimmerBox width={66} height={82} borderRadius={20} />
          <View style={{ flex: 1, gap: 9 }}><ShimmerBox width="56%" height={18} borderRadius={9} /><ShimmerBox width="82%" height={13} borderRadius={7} /></View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.88 },
  section: { ...voice.section, color: brand.ink, marginTop: 34, marginBottom: 12 },
  words: { flex: 1, gap: 2 },
  empty: { marginHorizontal: -24 },

  next: { minHeight: 300, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'space-between', padding: 16, marginBottom: 10, backgroundColor: brand.ink },
  statusPill: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: brand.paper },
  statusText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  nextFoot: { flexDirection: 'row', alignItems: 'flex-end', gap: 14, paddingTop: 60 },
  nextCity: { color: brand.paper },
  nextFacts: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },

  rowTall: { flexWrap: 'wrap', rowGap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 98, paddingVertical: 8 },
  city: { ...voice.card, color: brand.ink },
  facts: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: '#5E5E65' },
  status: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  statusPast: { fontWeight: '600', color: '#5E5E65' },
  offers: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, backgroundColor: brand.ink },
  offersUnder: { flexBasis: '100%', alignItems: 'center' },
  offersText: { ...voice.button, fontSize: 15, color: brand.paper },

  wait: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: corner.tile, paddingLeft: 20, paddingRight: 14, paddingVertical: 16, marginBottom: 8, backgroundColor: brand.soft },
  leave: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 44, borderRadius: 22, paddingHorizontal: 17, backgroundColor: brand.paper },
  leaveText: { ...voice.button, fontSize: 15, color: brand.ink },

  failed: { alignItems: 'flex-start', gap: 14, marginTop: 14, borderRadius: corner.tile, padding: PAD, backgroundColor: brand.tint },
  failedText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: brand.ink },
  loading: { paddingHorizontal: PAD, paddingTop: 34, gap: 14 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 8 },
});
