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
import { View, Text, FlatList, Pressable, StyleSheet, Alert, RefreshControl, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { Play, CheckCircle } from 'lucide-react-native'; import { ArrowLeft, ChevronRight } from '../../../src/components/icons/directional';
import { color, space, radius, type as t, layout } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { formatISODay } from '../../../src/lib/dateTime/formatters.ts';
import { TravelLoadingState, TravelErrorState, TravelEmptyState } from '../../../src/components/primitives';
import {
  listMyBuddySessions, startBooking, completeBooking, bookingErrorCopy, type BuddyBooking,
} from '../../../src/services/rentABuddy';
import { lifecycleActions, bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { describeGateRefusal, type GateRefusal } from '../../../src/services/rentABuddyGates';
import { RabGateRefusalState } from '../../../src/components/rentabuddy/RabGateRefusalState';
import { showClock } from '../../../src/lib/meetupTime.ts'; import { meetingPlaceText } from '../../../src/lib/rentBuddyPublicZones.ts'; import { formatSpan, tr } from '../../../src/i18n/index.ts'; import { factsLine } from '../../../src/lib/factsLine';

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
    setError(bookingErrorCopy(res.error, tr('buddyHost.couldntLoadYourSessions')));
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
          kind === 'start' ? tr('buddyHost.sessionStarted') : tr('buddyHost.markedComplete'),
          kind === 'start'
            ? tr('buddyHost.theTravellerCanSeeSessionLive')
            : tr('buddyHost.theTravellerNowConfirmsWentAheadThey'),
        );
        await load(true);
        return;
      }
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setGate(g); return; }
      if (noReply(res)) await load(true); // both happen only once; the list says what the server holds
      Alert.alert(...changeNotice(res, tr('buddyHost.thatDidntGoThrough'), kind === 'start' ? tr('buddyHost.couldNotStartSession') : tr('buddyHost.couldNotCompleteSession'),
        kind === 'start' ? tr('buddyHost.portavaDidNotAnswerSoSessionMay2') : tr('buddyHost.portavaDidNotAnswerSoSessionMay3')));
    } finally {
      lock.current = false;
      setActing(null);
    }
  }, [load]);

  const confirmAct = (booking: BuddyBooking, kind: 'start' | 'complete') => {
    Alert.alert(
      kind === 'start' ? tr('buddyHost.startTheSession') : tr('buddyHost.markTheSessionComplete'),
      kind === 'start'
        ? tr('buddyHost.startOnlyOnceTravellerHaveMetPublic')
        : tr('buddyHost.onlyOnceMeetupHasActuallyFinished'),
      [
        { text: tr('buddyHost.notYet'), style: 'cancel' },
        { text: kind === 'start' ? tr('buddyHost.startSession') : tr('buddyHost.complete'), onPress: () => { void act(booking, kind); } },
      ],
    );
  };

  const header = (
    <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => (router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/buddy-dashboard' as any))} hitSlop={10}>
        <ArrowLeft size={20} color={color.onInk} />
      </Pressable>
      <Text style={s.headerTitle}>{tr('buddyHost.mySessions')}</Text>
    </View>
  );

  let body: React.ReactNode;
  if (loading) body = <TravelLoadingState label={tr('buddyHost.loadingYourSessions')} />;
  else if (gate) body = <RabGateRefusalState refusal={gate} onRetry={() => { void load(); }} testID="sessions-gate" />;
  else if (noProfile) {
    body = (
      <TravelEmptyState
        title={tr('buddyHost.youreNotBuddyYet')}
        sub={tr('buddyHost.sessionsAppearHereOnceHaveApprovedBuddy')}
        action={tr('buddyHost.becomeABuddy2')}
        onAction={() => router.push('/(rent-a-buddy)/become' as any)}
      />
    );
  } else if (error) body = <TravelErrorState title={tr('buddyHost.couldntLoadYourSessions2')} sub={error} onRetry={() => { void load(); }} />;
  else {
    body = (
      <FlatList
        data={sessions}
        keyExtractor={(b) => b.id}
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListEmptyComponent={
          <TravelEmptyState
            title={tr('buddyHost.noSessionsToRun')}
            sub={tr('buddyHost.acceptedBookingsAppearHereNewRequests')}
          />
        }
        renderItem={({ item }) => {
          const a = lifecycleActions(item.status, 'buddy');
          const busy = acting === item.id;
          return (
            <View style={s.card} testID={`session-${item.id}`}>
              <Pressable
                style={s.cardHead}
                onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: item.id } })}
              >
                <View style={{ flex: 1 }}>
                  <Text style={s.date}>{factsLine(formatISODay(item.bookingDate, { weekday: 'short', month: 'short', day: 'numeric' }), item.startTime && showClock(item.startTime, 'numeric'))}</Text>
                  <Text style={s.meta}>{factsLine(buddyServiceName(item.category), item.meetingPlace ? meetingPlaceText(item.meetingPlace) : item.city, formatSpan(item.durationH, 'hour'), countOf(item.groupSize, 'person'))}</Text>
                </View>
                <Text style={s.status}>{bookingStatusLabel(item.status)}</Text>
                <ChevronRight size={16} color={color.mute} />
              </Pressable>
              {item.status === 'completed_pending_traveler_confirmation' ? (
                <Text style={s.note}>{tr('buddyHost.waitingTravellerConfirm')}</Text>
              ) : null}
              {a.start ? (
                <Pressable
                  style={({ pressed }) => [s.btn, pressed && { opacity: layout.pressedOpacity }]}
                  disabled={busy}
                  onPress={() => confirmAct(item, 'start')}
                  testID={`session-start-${item.id}`}
                >
                  {busy ? <ActivityIndicator color={color.onInk} /> : <Play size={15} color={color.onInk} />}
                  <Text style={s.btnText}>{tr('buddyHost.startSession')}</Text>
                </Pressable>
              ) : null}
              {a.complete ? (
                <Pressable
                  style={({ pressed }) => [s.btn, pressed && { opacity: layout.pressedOpacity }]}
                  disabled={busy}
                  onPress={() => confirmAct(item, 'complete')}
                  testID={`session-complete-${item.id}`}
                >
                  {busy ? <ActivityIndicator color={color.onInk} /> : <CheckCircle size={15} color={color.onInk} />}
                  <Text style={s.btnText}>{tr('buddyHost.completeSession')}</Text>
                </Pressable>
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
  wrap: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.md, backgroundColor: color.ink },
  headerTitle: { ...t.heading, color: color.onInk },
  card: { gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  date: { ...t.bodyStrong, color: color.ink },
  meta: { ...t.small, color: color.mute },
  status: { ...t.small, color: color.deep, fontWeight: '700', flexShrink: 1 },
  note: { ...t.small, color: color.mute },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, backgroundColor: color.ink, borderRadius: radius.md, paddingVertical: space.sm },
  btnText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
});
