import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable, RefreshControl, Alert,
} from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { DarkTop } from '../../../src/components/ui/DarkPage.tsx';
import { AlertCircle, DollarSign, Clock, TrendingUp, Flag } from 'lucide-react-native'; import { ArrowLeft, ChevronRight } from '../../../src/components/icons/directional';
import {
  TravelCard, TravelSectionHeader, TravelLoadingState, TravelErrorState,
  TravelEmptyState,
} from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { color, space, radius, type as t, shadow } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyEarnings, BuddyBooking } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice } from '../../../src/services/rentABuddyBookingErrors';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote'; import { formatISODay } from '../../../src/lib/dateTime/formatters';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey'; import { signedUsd } from '../../../src/lib/signedUsd'; import { appLocale, formatSpan, formatUsd, monthTitle, tr } from '../../../src/i18n/index.ts'; import { factsLine } from '../../../src/lib/factsLine';

function EarningBanner() {
  return (
    <View style={banner.wrap}>
      <AlertCircle size={16} color={color.warn} />
      <Text style={banner.text}>
        {tr('buddyHost.bookingsPaidAppCountWhatCreditedAll')
}
      </Text>
    </View>
  );
}

function StatBlock({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <View style={stat.wrap}>
      <Text style={stat.label}>{label}</Text>
      <Text style={[stat.value, accent ? { color: accent } : undefined]}>{value}</Text>
      {sub ? <Text style={stat.sub}>{sub}</Text> : null}
    </View>
  );
}

function BookingRow({ booking }: { booking: BuddyBooking }) {
  const date = formatISODay(booking.bookingDate, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  const statusColor: Record<string, string> = {
    completed: color.success,
    in_progress: color.deep,
    disputed: color.signal,
    requested: color.warn,
    scheduled: color.warn,
  };
  return (
    <Pressable style={bk.row} accessibilityRole="button" accessibilityHint={tr('buddyHost.opensTheBooking')} onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } })}>
      <View style={{ flex: 1 }}>
        <Text style={bk.date}>{date}</Text>
        <Text style={bk.meta}>{factsLine(buddyServiceName(booking.category), formatSpan(booking.durationH, 'hour'), booking.city)}</Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text style={bk.amount}>{formatUsd(booking.totalUsd.toFixed(2))}</Text>
        <Text style={[bk.status, { color: statusColor[booking.status] ?? color.mute }]}>
          {bookingStatusLabel(booking.status).toUpperCase()}
        </Text>
      </View>
    </Pressable>
  );
}

const FILTER_OPTIONS = { all: tr('buddyHost.allTime'), month: tr('buddyHost.thisMonth'), quarter: tr('buddyHost.last3Months'), year: tr('buddyHost.thisYear') };

/** One person's money: another account on this phone starts from an empty screen. */
export default function BuddyEarningsScreen() {
  return <EarningsView key={usePrivateSurfaceKey()} />;
}

function EarningsView() {
  'use no memo'; const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [earnings, setEarnings] = useState<BuddyEarnings | null>(null);
  const [bookings, setBookings] = useState<BuddyBooking[]>([]);
  const [filter, setFilter] = useState('month');
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const [earningsRes, bookingsRes] = await Promise.all([
      rentABuddy.getDashboardEarnings(),
      rentABuddy.listMyBuddyBookings(['completed', 'scheduled', 'in_progress', 'disputed']), // as a Buddy, not what this person booked as a traveller
    ]);
    if (!silent) setLoading(false);
    if (earningsRes.ok) setEarnings(earningsRes.data);
    if (bookingsRes.ok) setBookings(bookingsRes.data.bookings);
    const failed = [bookingsRes, earningsRes].filter((r) => !r.ok) as { ok: false; error: string }[]; // an unread list is not an empty one
    if (!failed.length) loaded.current = true;
    const kept = loaded.current && failed.every(isTemporaryFailure);
    setStale(kept && failed.length > 0);
    if (failed.length && !kept) setError(bookingErrorCopy(failed[0].error, tr('common.pleaseTryAgain')));
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  // Completed list honors the date-range filter chips (previously a no-op).
  const filterCutoff = (() => {
    const now = new Date();
    switch (filter) {
      case 'month': return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      case 'quarter': return new Date(now.getFullYear(), now.getMonth() - 3, 1).getTime();
      case 'year': return new Date(now.getFullYear(), 0, 1).getTime();
      default: return 0; // all of them
    }
  })();
  const completed = bookings.filter((b) => {
    if (b.status !== 'completed') return false;
    if (filterCutoff === 0) return true;
    const when = Date.parse(b.completedAt ?? b.bookingDate ?? b.updatedAt ?? '');
    return Number.isFinite(when) ? when >= filterCutoff : true;
  });
  const pending = bookings.filter((b) => b.status === 'scheduled' || b.status === 'in_progress');
  const disputed = bookings.filter((b) => b.status === 'disputed');

  const estimatedWeek = (earnings?.thisMonthUsd ?? 0) / 4;

  return (<View style={{ flex: 1 }}>
    <ScrollView
      style={{ flex: 1, backgroundColor: color.paper }}
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.signal} />}
    >
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + space.md }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Stamp label={tr('buddyHost.estimatedOnly')} tone="onInk" rotate={-1} style={{ marginBottom: 4 }} />
          <Text style={s.headerTitle}>{tr('buddyHost.earnings')}</Text>
        </View>
      </View>
      {loading ? <TravelLoadingState label={tr('buddyHost.loadingEarnings')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.couldntLoadEarnings')} sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {/* Payout warning banner */}
      <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
        <EarningBanner />
      </View>

      {/* Summary grid */}
      <View style={s.grid}>
        <StatBlock
          label={tr('buddyHost.estThisWeek')}
          value={signedUsd(estimatedWeek)}
          sub={tr('buddyHost.estimateOnly')}
          accent={color.success}
        />
        <StatBlock
          label={tr('buddyHost.estThisMonth')}
          value={signedUsd(earnings?.thisMonthUsd ?? 0)}
          sub={tr('buddyHost.estimateOnly')}
          accent={color.success}
        />
        <StatBlock
          label={tr('buddyHost.allTimeEst')}
          value={signedUsd(earnings?.totalUsd ?? 0)}
          sub={tr('buddyHost.estimateOnly')}
        />
        <StatBlock
          label={tr('buddyHost.completed')}
          value={String(earnings?.completedBookings ?? 0)}
          sub={tr('buddyHost.bookingsUnderNumber')}
        />
      </View>

      <Pressable
        style={({ pressed }) => [s.ledgerRow, pressed && { opacity: 0.85 }]}
        onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/earnings-ledger' as any)}
        accessibilityRole="button"
      >
        <View style={{ flex: 1 }}>
          <Text style={{ ...t.bodyStrong, color: color.ink }}>{tr('buddyHost.allTransactions')}</Text>
          <Text style={{ ...t.small, color: color.mute }}>{tr('buddyHost.feesTipsAndWhatStillPaidOut')}</Text>
        </View>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>

      {/* Pending earnings */}
      <TravelSectionHeader title={tr('buddyHost.pendingClearance')} kicker={tr('buddyHost.awaiting')} />
      {pending.length === 0 ? (
        <TravelEmptyState title={tr('buddyHost.noPendingEarnings')} sub={tr('buddyHost.earningsFromConfirmedBookingsAppear')} />
      ) : (
        <View style={s.cardList}>
          {pending.map((b) => (
            <TravelCard key={b.id} style={{ padding: space.md }}>
              <BookingRow booking={b} />
            </TravelCard>
          ))}
        </View>
      )}

      {/* Cash balance */}
      <TravelSectionHeader title={tr('buddyHost.cashBalanceDue')} kicker={tr('buddyHost.collectInPerson')} />
      <View style={{ paddingHorizontal: space.lg }}>
        <TravelCard style={{ padding: space.lg, borderStartWidth: 4, borderStartColor: color.warn }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.xs }}>
            <DollarSign size={18} color={color.warn} />
            <Text style={{ ...t.bodyStrong, color: color.warn, flexShrink: 1 }}>{tr('buddyHost.cashPaymentBookings')}</Text>
          </View>
          <Text style={{ ...t.small, color: color.mute, lineHeight: 17 }}>
            {tr('buddyHost.someTravellersPayCashTimeBookingThese')
}
          </Text>
        </TravelCard>
      </View>

      {/* Completed bookings */}
      <TravelSectionHeader title={tr('buddyHost.completedBookings')} kicker={tr('buddyHost.history')} />
      {/* Filter chips */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ paddingHorizontal: space.lg, marginBottom: space.sm }}>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {Object.entries(FILTER_OPTIONS).map(([f, shown]) => (
            <Pressable
              key={f}
              style={[chip.base, filter === f && chip.active]}
              onPress={() => setFilter(f)}
            >
              <Text style={[chip.text, filter === f && chip.textActive]}>{shown}</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>

      {completed.length === 0 ? (
        <TravelEmptyState title={tr('buddyHost.noCompletedBookings')} sub={tr('buddyHost.yourCompletedBookingHistoryWillAppear')} />
      ) : (
        <View style={s.cardList}>
          {completed.map((b) => { const net = earnings?.bookings?.find((e) => e.bookingId === b.id)?.netUsd; return (
            <TravelCard key={b.id} style={{ padding: space.md }}>
              <BookingRow booking={b} />
              <View style={bk.breakdown}>
                {[
                  { label: tr('buddyHost.gross'), value: formatUsd(b.totalUsd.toFixed(2)) },
                  { label: tr('buddyHost.commissionRefundsAndDisputes'), value: net === undefined ? '—' : signedUsd(net - b.totalUsd) },
                  { label: tr('buddyHost.youKeepEst'), value: net === undefined ? '—' : signedUsd(net), bold: true },
                ].map(({ label, value, bold }) => (
                  <View key={label} style={bk.breakRow}>
                    <Text style={[bk.breakLabel, bold && { fontWeight: '600' }]}>{label}</Text>
                    <Text style={[bk.breakVal, bold && { color: color.success, fontWeight: '700' }]}>{value}</Text>
                  </View>
                ))}
              </View>
            </TravelCard>
          ); })}
        </View>
      )}

      {/* Disputed */}
      {disputed.length > 0 && (
        <>
          <TravelSectionHeader title={tr('buddyHost.disputedEarnings')} kicker={tr('buddyHost.needsAttention')} />
          <View style={s.cardList}>
            {disputed.map((b) => (
              <TravelCard key={b.id} style={{ padding: space.md }}>
                <BookingRow booking={b} />
                <Pressable
                  style={disp.btn}
                  onPress={() => {
                    // File a real report on the disputed booking — no fake tickets.
                    Alert.alert(tr('buddyHost.flagForReview'), tr('buddyHost.sendDisputedBookingOurTeamReview'), [
                      { text: tr('common.cancel'), style: 'cancel' },
                      {
                        text: tr('common.send'),
                        onPress: async () => {
                          const res = await rentABuddy.reportBooking(b.id, { reason: 'Earnings dispute', details: 'Flagged from the earnings screen.' }); // i18n-ignore: our team reads both
                          if (res.ok) Alert.alert(tr('buddyHost.sentForReview'), tr('buddyHost.ourTeamWillLookBooking'));
                          else Alert.alert(...changeNotice(res, tr('buddyHost.couldNotSend'), tr('common.pleaseTryAgain'), tr('buddyHost.portavaDidNotAnswerSoMayMay2')));
                        },
                      },
                    ]);
                  }}
                >
                  <Flag size={13} color={color.signal} />
                  <Text style={disp.btnText}>{tr('buddyHost.flagForReview')}</Text>
                </Pressable>
              </TravelCard>
            ))}
          </View>
        </>
      )}

      {/* Monthly breakdown */}
      {earnings?.breakdown && earnings.breakdown.length > 0 && (
        <>
          <TravelSectionHeader title={tr('buddyHost.monthlyBreakdown')} kicker={tr('buddyHost.estimates')} />
          <View style={s.cardList}>
            <TravelCard padded={false}>
              {earnings.breakdown.map((m, i) => (
                <View
                  key={m.month}
                  style={[month.row, i < earnings.breakdown.length - 1 && month.divider]}
                >
                  <Text style={month.label}>{monthText(m.month)}</Text>
                  <Text style={month.bookings}>{tr('buddyHost.bookings', { count: m.bookingCount })}</Text>
                  <Text style={month.amount}>{formatUsd(m.totalUsd.toFixed(0))}</Text>
                </View>
              ))}
            </TravelCard>
          </View>
        </>
      )}</>}
    </ScrollView><DarkTop /></View>
  );
}

const s = StyleSheet.create({
  header: {
    backgroundColor: color.ink, flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.xl,
  },
  headerTitle: { ...t.heading, color: color.onInk },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm },
  cardList: { paddingHorizontal: space.lg, gap: space.sm, marginBottom: space.sm },
  ledgerRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, marginHorizontal: space.lg, marginTop: space.lg,
    padding: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
  },
});

const stat = StyleSheet.create({
  wrap: {
    flex: 1, minWidth: '46%', backgroundColor: color.paperRaised,
    borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: color.haze, ...shadow.card,
    alignItems: 'flex-start',
  },
  label: { fontFamily: 'Courier', fontSize: 9, color: color.mute, letterSpacing: 1, marginBottom: 4 },
  value: { ...t.heading, color: color.ink, fontSize: 22 },
  sub: { ...t.small, color: color.mute, marginTop: 2 },
});

const banner = StyleSheet.create({
  wrap: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    backgroundColor: '#FFF8ED', borderRadius: radius.md,
    padding: space.md, borderWidth: 1, borderColor: '#F5D090',
  },
  text: { ...t.small, color: color.warn, lineHeight: 18, flex: 1 },
});

const bk = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  date: { ...t.bodyStrong, color: color.ink },
  meta: { ...t.small, color: color.mute, marginTop: 2 },
  amount: { ...t.bodyStrong, color: color.ink },
  status: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5, marginTop: 2 },
  breakdown: {
    marginTop: space.sm, paddingTop: space.sm,
    borderTopWidth: 1, borderTopColor: color.haze, gap: 4,
  },
  breakRow: { flexDirection: 'row', justifyContent: 'space-between' },
  breakLabel: { ...t.small, color: color.mute },
  breakVal: { ...t.small, color: color.ink },
});

const chip = StyleSheet.create({
  base: {
    paddingHorizontal: space.md, paddingVertical: space.xs,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  active: { backgroundColor: color.ink, borderColor: color.ink },
  text: { ...t.small, color: color.ink, fontWeight: '600' },
  textActive: { color: color.onInk },
});

const month = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  divider: { borderBottomWidth: 1, borderBottomColor: color.haze },
  label: { ...t.bodyStrong, color: color.ink, flex: 1 },
  bookings: { ...t.small, color: color.mute, marginEnd: space.lg },
  amount: { ...t.bodyStrong, color: color.success },
});

const disp = StyleSheet.create({
  btn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: space.md, paddingTop: space.sm,
    borderTopWidth: 1, borderTopColor: color.haze,
  },
  btnText: { ...t.small, color: color.signal, fontWeight: '700', flexShrink: 1 },
});

/** "2026-03" stays as it is in English. The other languages name the month. */
const monthText = (stored: string): string =>
  (appLocale() !== 'en' && /^\d{4}-\d{2}$/.test(stored) ? monthTitle(Number(stored.slice(0, 4)), Number(stored.slice(5)) - 1) : stored);
