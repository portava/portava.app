import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, RefreshControl,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Clock, Users, DollarSign, MapPin } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { TravelLoadingState, TravelErrorState, TravelEmptyState } from '../../../src/components/primitives';
import { bookingErrorCopy, getMatchingRequests, type BuddyRequest } from '../../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { deadlinePassed, useDeadlineClock } from '../../../src/hooks/useDeadlineClock';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey';
import { dollarsText } from '../../../src/lib/currencyDigits.ts'; import { codeText, formatHoursMinutes, formatLeft, formatSpan, tr } from '../../../src/i18n/index.ts';

function RequestCard({ item, onPress }: { item: BuddyRequest; onPress: () => void }) {
  'use no memo'; const timeLeft = item.expiresAt
    ? Math.max(0, Math.round((new Date(item.expiresAt).getTime() - Date.now()) / 60000))
    : null;
  const hoursLeft = timeLeft != null ? Math.floor(timeLeft / 60) : null;
  const minsLeft = timeLeft != null ? timeLeft % 60 : null;
  const expiringSoon = timeLeft != null && timeLeft < 60;

  return (
    <Pressable style={c.card} onPress={onPress}>
      <View style={c.header}>
        <View style={c.categoryBadge}>
          <Text style={c.categoryText}>{buddyServiceName(item.category)}</Text>
        </View>
        {timeLeft != null ? (
          <View style={[c.timeBadge, expiringSoon && c.timeBadgeUrgent]}>
            <Clock size={11} color={expiringSoon ? color.signal : color.mute} />
            <Text style={[c.timeText, expiringSoon && c.timeTextUrgent]}>
              {formatLeft(hoursLeft ? formatHoursMinutes(hoursLeft, minsLeft ?? 0) : formatSpan(minsLeft ?? 0, 'minute'))}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={c.row}>
        <MapPin size={14} color={color.mute} />
        <Text style={c.city}>{item.city}</Text>
        {item.languageNeeded ? <Text style={c.lang}>· {codeText(item.languageNeeded)}</Text> : null}
      </View>

      <View style={c.statsRow}>
        <View style={c.stat}>
          <Clock size={13} color={color.mute} />
          <Text style={c.statLabel}>{formatSpan(item.durationMinutes / 60, 'hour')}</Text>
        </View>
        {item.groupSize > 1 ? (
          <View style={c.stat}>
            <Users size={13} color={color.mute} />
            <Text style={c.statLabel}>{tr('buddyHost.people', { count: item.groupSize })}</Text>
          </View>
        ) : null}
        {item.budgetMaxUsd != null ? (
          <View style={c.stat}>
            <DollarSign size={13} color={color.mute} />
            <Text style={c.statLabel}>{tr('buddyHost.upToHr', { usd: dollarsText(item.budgetMaxUsd) })}</Text>
          </View>
        ) : null}
      </View>

      {item.notes ? <Text style={c.notes} numberOfLines={2}>{item.notes}</Text> : null}

      <View style={c.offerBtn}>
        <Text style={c.offerBtnLabel}>{tr('buddyHost.sendOffer')}</Text>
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
    if (!res.ok) { setError(bookingErrorCopy(res.error, tr('common.pleaseTryAgain'))); return; }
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
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <View style={{ flexShrink: 1 }}>
          <Text style={s.title}>{tr('buddyHost.travelerRequests')}</Text>
          <Text style={s.sub}>{loading || error ? ' ' : tr('buddyHost.openInYourCity', { count: open.length })}</Text>
        </View>
      </View>
      {loading ? <TravelLoadingState label={tr('buddyHost.loadingRequests')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.failedToLoad')} sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        data={open}
        keyExtractor={(r) => r.id}
        contentContainerStyle={[s.list, { paddingBottom: insets.bottom + space.xxxl }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}
        renderItem={({ item }) => (
          <RequestCard
            item={item}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/buddy-dashboard/offer-create', params: { requestId: item.id } } as any)}
          />
        )}
        ListEmptyComponent={
          <TravelEmptyState
            title={tr('buddyHost.noMatchingRequests')}
            sub={tr('buddyHost.whenTravelersPostRequestsCityCategory')}
          />
        }
      /></>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink },
  sub: { ...t.small, color: color.mute },
  list: { padding: space.lg, gap: space.md },
});

const c = StyleSheet.create({
  card: { backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, marginBottom: space.md },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.md },
  categoryBadge: { backgroundColor: `${color.deep}15`, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  categoryText: { ...t.small, color: color.deep, fontWeight: '700' },
  timeBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.haze, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3 },
  timeBadgeUrgent: { backgroundColor: `${color.signal}15` },
  timeText: { ...t.small, color: color.mute },
  timeTextUrgent: { color: color.signal, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  city: { ...t.body, color: color.ink, fontWeight: '600' },
  lang: { ...t.small, color: color.mute },
  statsRow: { flexDirection: 'row', gap: space.lg, marginBottom: space.sm },
  stat: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  statLabel: { ...t.small, color: color.mute },
  notes: { ...t.small, color: color.mute, fontStyle: 'italic', marginBottom: space.md },
  offerBtn: { backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center' },
  offerBtnLabel: { ...t.body, color: '#fff', fontWeight: '700' },
});
