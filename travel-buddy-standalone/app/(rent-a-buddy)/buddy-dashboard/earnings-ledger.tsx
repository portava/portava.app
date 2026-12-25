import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, RefreshControl, FlatList,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TrendingUp, AlertCircle } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { TravelLoadingState, TravelErrorState, TravelEmptyState } from '../../../src/components/primitives';
import {
  getEarningsSummary, getEarningsLedger,
  type EarningsSummary, type LedgerEntry,
} from '../../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy } from '../../../src/services/rentABuddyBookingErrors';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey'; import { signedUsd } from '../../../src/lib/signedUsd'; import { codeText, formatDate, formatUsd, formatDecimal, formatPercent, ltrText, tr } from '../../../src/i18n/index.ts';


function SummaryCard({ summary }: { summary: EarningsSummary }) {
  return (
    <View style={sum.wrap}>
      {summary.isEstimated ? (
        <View style={sum.notice}>
          <AlertCircle size={13} color={color.warn} />
          <Text style={sum.noticeText}>{summary.warning}</Text>
        </View>
      ) : null}
      <View style={sum.statsGrid}>
        <View style={sum.stat}>
          <Text style={sum.statVal}>{formatUsd(summary.estimatedBuddyEarningsUsd.toFixed(2))}</Text>
          <Text style={sum.statLbl}>{tr('buddyHost.estEarnings')}</Text>
        </View>
        <View style={sum.stat}>
          <Text style={sum.statVal}>{formatUsd(summary.estimatedPlatformFeeUsd.toFixed(2))}</Text>
          <Text style={sum.statLbl}>{tr('buddyHost.platformFee')}</Text>
        </View>
        <View style={sum.stat}>
          <Text style={sum.statVal}>{summary.completed.count}</Text>
          <Text style={sum.statLbl}>{tr('buddyHost.completed')}</Text>
        </View>
        <View style={sum.stat}>
          <Text style={sum.statVal}>{formatUsd(summary.tips.total.toFixed(2))}</Text>
          <Text style={sum.statLbl}>{tr('buddyHost.tips')}</Text>
        </View>
      </View>
      <View style={sum.row}>
        {/*
          Was "Deposit collected" over `depositCollected` — a claim that the
          money had been taken, on the one screen where a buddy decides whether
          they have been paid. Nothing is charged (the API now reports
          `depositCollected: 0`), so the label says what the figure is: the
          deposit the booking schedules.
        */}
        <View style={sum.col}>
          <Text style={sum.colLbl}>{tr('buddyHost.depositScheduled')}</Text>
          <Text style={sum.colVal}>{formatUsd(summary.completed.depositScheduled.toFixed(2))}</Text>
        </View>
        <View style={sum.col}>
          <Text style={sum.colLbl}>{tr('buddyHost.cashBalanceDue')}</Text>
          <Text style={sum.colVal}>{formatUsd(summary.completed.cashBalanceDue.toFixed(2))}</Text>
        </View>
      </View>
      {summary.completed.depositCollected || summary.awaitingPayoutUsd ? (
        <View style={sum.row}>
          <View style={sum.col}>
            <Text style={sum.colLbl}>{tr('buddyHost.creditedFromAppPayments')}</Text>
            <Text style={sum.colVal}>{signedUsd(summary.completed.depositCollected)}</Text>
          </View>
          <View style={sum.col}>
            <Text style={sum.colLbl}>{tr('buddyHost.awaitingPayout')}</Text>
            <Text style={sum.colVal}>{(summary.awaitingPayoutUsd ?? 0) < 0 ? tr('buddyHost.toSettle', { amount: signedUsd(summary.awaitingPayoutUsd ?? 0) }) : signedUsd(summary.awaitingPayoutUsd ?? 0)}</Text>
          </View>
        </View>
      ) : null}
      {summary.upcoming.bookingCount > 0 ? (
        <View style={sum.upcomingBanner}>
          <TrendingUp size={14} color={color.success} />
          <Text style={sum.upcomingText}>
            {tr('buddyHost.upcomingBookings', { count: summary.upcoming.bookingCount })}
          </Text>
        </View>
      ) : null}
      {summary.averageRating != null ? (
        <View style={sum.ratingRow}>
          <Text style={sum.ratingText}>{tr('buddyHost.avgRatingReviews', { decimal: formatDecimal(summary.averageRating.toFixed(1)), count: summary.reviewCount })}</Text>
          {summary.trustLevel ? <Text style={sum.trustText}>{tr('buddyHost.trust', { trustLevel: codeText(summary.trustLevel) })}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function LedgerRow({ entry }: { entry: LedgerEntry }) {
  return (
    <Pressable style={row.wrap} accessibilityRole="button" accessibilityHint={tr('buddyHost.opensTheBooking')} onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: entry.bookingId } })}>
      <View style={row.header}>
        <Text style={row.type}>{entry.pricingType ? codeText(entry.pricingType) : tr('buddyHost.booking')}</Text>
        <Text style={row.net}>{entry.buddyNetEstimatedAmount < 0 ? signedUsd(entry.buddyNetEstimatedAmount) : ltrText(`+${signedUsd(entry.buddyNetEstimatedAmount)}`)}</Text>
      </View>
      <View style={row.details}>
        {/*
          The rate is whatever this ledger row records and NOTHING ELSE. This
          line used to read `{entry.platformFeePercent ?? 22}%`: a row that
          carried no rate was shown to the buddy as a 22 % fee, a figure no
          operator had ever configured, rendered beside the real fee amount as
          though it explained it. That is the same defect the server-side
          `DEFAULT_PLATFORM_FEE_PERCENT = 22` literal was, surviving in the
          client because the server-side guard only scans the API's own tree.
          A missing rate now shows the amount and says the rate is unavailable.
        */}
        <Text style={row.detail}>
          {entry.platformFeePercent != null ? tr('buddyHost.grossFee', { usd: formatUsd(entry.totalBookingUsd.toFixed(2)), percent: formatPercent(entry.platformFeePercent), usd2: formatUsd(entry.platformFeeAmount.toFixed(2)) }) : tr('buddyHost.grossFeeRateNotRecordedBooking', { usd: formatUsd(entry.totalBookingUsd.toFixed(2)), usd2: formatUsd(entry.platformFeeAmount.toFixed(2)) })


}
        </Text>
        {entry.tipUsd > 0 ? <Text style={row.detail}>{tr('buddyHost.tip', { usd: ltrText(`+${formatUsd(entry.tipUsd.toFixed(2))}`) })}</Text> : null}
        {/*
          `depositAmount` is the ledger row's `deposit_amount` — scheduled, not
          taken. "In-app $X" read as money received; "In-app due" does not.
          The collected figure on the same row is `inAppAmountCollected`, which
          the writer records as 0.
        */}
        {entry.depositAmount > 0 ? (
          <Text style={row.detail}>{tr('buddyHost.inAppDueCash', { usd: formatUsd(entry.depositAmount.toFixed(2)), usd2: formatUsd(entry.cashBalanceDue.toFixed(2)) })}</Text>
        ) : null}
        {entry.isEstimated
          ? <Text style={row.estimated}>{tr('buddyHost.estimatedNotYetPaid')}</Text>
          : entry.warning ? <Text style={row.detail}>{entry.warning}</Text> : null}
      </View>
      <Text style={row.date}>{formatDate(entry.createdAt)}</Text>
    </Pressable>
  );
}

/** One person's money: another account on this phone starts from an empty screen. */
export default function EarningsLedger() {
  return <Ledger key={usePrivateSurfaceKey()} />;
}

function Ledger() {
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<EarningsSummary | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingData, setLoadingData] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [offset, setOffset] = useState(0);
  const PAGE_SIZE = 20;
  // Which read is the current one, and whether a page is already on its way. Refs: two events can arrive before a render.
  const run = useRef(0);
  const paging = useRef(false);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);
  useEffect(() => () => { run.current++; }, []);

  const load = useCallback(async (silent = false) => {
    const mine = ++run.current;
    paging.current = false;
    if (!silent) setLoadingData(true);
    setError(null);
    const [sumRes, ledRes] = await Promise.all([
      getEarningsSummary(),
      getEarningsLedger(PAGE_SIZE, 0),
    ]);
    if (run.current !== mine) return;
    setLoadingData(false);
    setRefreshing(false);
    const failed = !sumRes.ok ? sumRes : !ledRes.ok ? ledRes : null;
    const kept = loaded.current && !!failed && isTemporaryFailure(failed);
    setStale(kept);
    if (kept) return;
    if (!sumRes.ok || !ledRes.ok) { setError(bookingErrorCopy(failed!.error, tr('common.pleaseTryAgain'))); return; }
    loaded.current = true;
    setSummary(sumRes.data);
    setLedger(ledRes.data.ledger);
    setTotal(ledRes.data.total);
    setOffset(PAGE_SIZE);
  }, []);

  const loadMore = useCallback(async () => {
    if (paging.current || ledger.length >= total) return;
    paging.current = true;
    const mine = run.current;
    const res = await getEarningsLedger(PAGE_SIZE, offset);
    if (run.current !== mine) return;
    paging.current = false;
    setStale(!res.ok); // scrolling further asks again
    if (!res.ok) return;
    setLedger((prev) => [...prev, ...res.data.ledger]);
    setOffset((o) => o + PAGE_SIZE);
  }, [ledger.length, total, offset]);

  useEffect(() => { load(); }, [load]);

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('buddyHost.earnings')}</Text>
      </View>
      {loadingData ? <TravelLoadingState label={tr('buddyHost.loadingEarnings')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.failedToLoadEarnings')} sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        testID="earnings-ledger"
        data={ledger}
        keyExtractor={(e) => e.id ?? e.bookingId}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}
        ListHeaderComponent={
          <>
            {summary ? <SummaryCard summary={summary} /> : null}
            <Text style={s.sectionTitle}>{tr('buddyHost.transactionLedger')}</Text>
          </>
        }
        ListEmptyComponent={
          <TravelEmptyState title={tr('buddyHost.noTransactionsYet')} sub={tr('buddyHost.completedBookingsWillAppearHere')} />
        }
        renderItem={({ item }) => <LedgerRow entry={item} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.3}
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxxl }}
      /></>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink },
  sectionTitle: { ...t.small, color: color.mute, fontWeight: '700', paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
});

const sum = StyleSheet.create({
  wrap: { margin: space.lg, backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.md },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, backgroundColor: `${color.warn}12`, borderRadius: radius.sm, padding: space.md },
  noticeText: { ...t.small, color: color.warn, flex: 1 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  stat: { flex: 1, minWidth: '40%' as any, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, alignItems: 'center' },
  statVal: { ...t.heading, color: color.ink },
  statLbl: { ...t.small, color: color.mute, marginTop: 2 },
  row: { flexDirection: 'row', gap: space.md },
  col: { flex: 1 },
  colLbl: { ...t.small, color: color.mute },
  colVal: { ...t.body, color: color.ink, fontWeight: '600' },
  upcomingBanner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: `${color.success}12`, borderRadius: radius.sm, padding: space.md },
  upcomingText: { ...t.small, color: color.success, fontWeight: '600', flexShrink: 1 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  ratingText: { ...t.small, color: color.mute, flexShrink: 1 },
  trustText: { ...t.small, color: color.deep, fontWeight: '600', flexShrink: 1 },
});

const row = StyleSheet.create({
  wrap: { paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.xs },
  type: { ...t.body, color: color.ink, fontWeight: '600', textTransform: 'capitalize' },
  net: { ...t.body, color: color.success, fontWeight: '700' },
  details: { gap: 2 },
  detail: { ...t.small, color: color.mute },
  estimated: { ...t.small, color: color.warn, fontStyle: 'italic' },
  date: { ...t.small, color: color.mute, marginTop: space.xs },
});
