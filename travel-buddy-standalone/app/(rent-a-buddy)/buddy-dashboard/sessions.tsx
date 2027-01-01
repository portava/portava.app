/**
 * Buddy — My sessions (testing mode, lane tm-rab, WP-01 / PLAT-F45).
 *
 * The buddy side of running a booking. Before this screen an ACCEPTED booking
 * disappeared from every buddy screen (the requests list shows only bookings
 * awaiting an answer), so there was nowhere to press Start, and nothing in the
 * app called startBooking or completeBooking at all.
 *
 * Lists the buddy's accepted, in-progress and awaiting-confirmation bookings
 * (listMyBuddySessions — one failed status read fails the whole list, so a
 * partial list is never shown as complete). Start / Complete are offered per
 * `lifecycleActions`, which mirrors the server's guards; the server re-checks.
 *
 * States: loading · error with retry · "no buddy profile" · a gate refusal as
 * its own state · a true empty.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, FlatList, Pressable, StyleSheet, Alert, RefreshControl } from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarCheck2, CheckCircle, Hourglass, MapPin, Play } from 'lucide-react-native';
import { brand, corner } from '../../../src/theme/brand.ts';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { formatISODay } from '../../../src/lib/dateTime/formatters.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { SettingsButton } from '../../../src/components/settings/SettingsUI.tsx';
import { Line, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { PassHead, WorkLoading, pictureFor } from '../../../src/components/buddyWork/WorkKit.tsx';
import {
  listMyBuddySessions, startBooking, completeBooking, bookingErrorCopy, type BuddyBooking,
} from '../../../src/services/rentABuddy';
import { lifecycleActions, bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { describeGateRefusal, type GateRefusal } from '../../../src/services/rentABuddyGates';
import { RabGateRefusalState } from '../../../src/components/rentabuddy/RabGateRefusalState';
import { showClock } from '../../../src/lib/meetupTime.ts';

export default function BuddySessions() {
  const insets = useSafeAreaInsets();
  const [sessions, setSessions] = useState<BuddyBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noProfile, setNoProfile] = useState(false);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const lock = useRef(false);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null); setNoProfile(false); setGate(null);
    const res = await listMyBuddySessions();
    if (!silent) setLoading(false);
    setStale(false);
    if (res.ok) { loaded.current = true; setSessions(res.data); return; }
    if (res.error === 'not_found') { setNoProfile(true); return; }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return; }
    if (loaded.current && isTemporaryFailure(res)) { setStale(true); return; }
    setError(bookingErrorCopy(res.error, 'Please try again.'));
  }, []);

  useEffect(() => { void load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  const act = useCallback(async (booking: BuddyBooking, kind: 'start' | 'complete') => {
    if (lock.current) return;
    lock.current = true;
    setActing(booking.id);
    try {
      const res = kind === 'start' ? await startBooking(booking.id) : await completeBooking(booking.id);
      if (res.ok) {
        Alert.alert(
          kind === 'start' ? 'Session started' : 'Marked complete',
          kind === 'start'
            ? 'The traveler can see the session is live.'
            : 'The traveler now confirms it went ahead (they have 24 hours to confirm or raise a problem).',
        );
        await load(true);
        return;
      }
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setGate(g); return; }
      if (noReply(res)) await load(true); // both happen only once; the list says what the server holds
      Alert.alert(...changeNotice(res, "That didn't go through", kind === 'start' ? 'Could not start the session.' : 'Could not complete the session.',
        `Rumazi did not answer, so the session may or may not have ${kind === 'start' ? 'started' : 'been completed'}. If its button is still here, you can press it again.`));
    } finally {
      lock.current = false;
      setActing(null);
    }
  }, [load]);

  const confirmAct = (booking: BuddyBooking, kind: 'start' | 'complete') => {
    Alert.alert(
      kind === 'start' ? 'Start the session?' : 'Mark the session complete?',
      kind === 'start'
        ? 'Start only once you and the traveler have met at the public meetup point.'
        : 'Only once the meetup has actually finished.',
      [
        { text: 'Not yet', style: 'cancel' },
        { text: kind === 'start' ? 'Start session' : 'Complete', onPress: () => { void act(booking, kind); } },
      ],
    );
  };

  const header = <BuddyPageHeader inColumn title="My sessions" onBack={() => (router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/buddy-dashboard' as any))} />;

  // One session has the main button: the one that is running, else the first one that can be worked with.
  const first = (sessions.find((b) => lifecycleActions(b.status, 'buddy').complete) ?? sessions.find((b) => lifecycleActions(b.status, 'buddy').start))?.id;
  let body: React.ReactNode;
  if (loading) body = <WorkLoading label="Loading your sessions…" tall={330} rows={1} />;
  else if (gate) body = <RabGateRefusalState refusal={gate} onRetry={() => { void load(); }} testID="sessions-gate" />;
  else if (noProfile) {
    body = (
      <EmptyState
        icon={CalendarCheck2}
        title="You're not a buddy yet"
        description="Sessions appear here once you have an approved buddy profile and a traveler's booking is accepted."
        primaryAction={{ label: 'Become a buddy', onPress: () => router.push('/(rent-a-buddy)/become' as any) }}
      />
    );
  } else if (error) body = <TravelErrorState title="Couldn't load your sessions" sub={error} onRetry={() => { void load(); }} />;
  else {
    body = (
      <FlatList
        data={sessions}
        keyExtractor={(b) => b.id}
        contentContainerStyle={[column, s.list, { paddingBottom: insets.bottom + 40 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
        ListEmptyComponent={
          <EmptyState
            icon={CalendarCheck2}
            title="No sessions to run"
            description="Accepted bookings appear here. New requests wait for you under Booking requests."
          />
        }
        renderItem={({ item, index }) => {
          const a = lifecycleActions(item.status, 'buddy');
          const busy = acting === item.id;
          return (
            <View style={s.card} testID={`session-${item.id}`}>
              <Pressable accessibilityRole="button" style={({ pressed }) => pressed && { opacity: 0.88 }}
                onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: item.id } })}
              >
                <PassHead service={item.category} city={item.city} date={item.bookingDate} photo={pictureFor(sessions, index)}
                  pill={bookingStatusLabel(item.status)} on={item.status === 'in_progress'}
                  line={item.startTime ? showClock(item.startTime, 'numeric') : formatISODay(item.bookingDate, 'en-US', { weekday: 'long', month: 'long', day: 'numeric' })} />
                <View style={s.facts}>
                  <Line icon={MapPin} on={brand.paper}>{`${item.meetingPlace ?? item.city} · ${item.durationH}h · ${countOf(item.groupSize, 'person', 'people')}`}</Line>
                  {item.status === 'completed_pending_traveler_confirmation' ? (
                    <Line icon={Hourglass} on={brand.paper}>Waiting for the traveler to confirm.</Line>
                  ) : null}
                </View>
              </Pressable>
              {a.start ? (
                <SettingsButton tone={item.id === first ? 'main' : 'paper'} icon={Play} label="Start session" busy={busy} disabled={busy} style={s.btn}
                  onPress={() => confirmAct(item, 'start')} testID={`session-start-${item.id}`} />
              ) : null}
              {a.complete ? (
                <SettingsButton tone={item.id === first ? 'main' : 'paper'} icon={CheckCircle} label="Complete session" busy={busy} disabled={busy} style={s.btn}
                  onPress={() => confirmAct(item, 'complete')} testID={`session-complete-${item.id}`} />
              ) : null}
            </View>
          );
        }}
      />
    );
  }

  return (
    <View style={s.wrap}>
      {header}
      <StaleNote show={stale} onRetry={() => { void load(true); }} />
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: brand.paper },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 10, gap: 14 },
  card: { borderRadius: corner.card, overflow: 'hidden', paddingBottom: 18, backgroundColor: brand.ink },
  facts: { gap: 12, paddingHorizontal: 18, paddingTop: 16 },
  btn: { marginHorizontal: 18, marginTop: 16 },
});
