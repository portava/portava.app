import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, RefreshControl, FlatList,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, CalendarDays, ReceiptText, ShieldCheck, Star } from 'lucide-react-native';
import { brand, corner } from '../../../src/theme/brand.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { Big, Heading, Line, PAD, PriceLine, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { Slab, Figure, MoneyRow, MoneyWords, Nothing, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { formatISODay, toISODate } from '../../../src/lib/dateTime/formatters';
import {
  getEarningsSummary, getEarningsLedger,
  type EarningsSummary, type LedgerEntry,
} from '../../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy } from '../../../src/services/rentABuddyBookingErrors';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey'; import { signedUsd } from '../../../src/lib/signedUsd';


function SummaryCard({ summary }: { summary: EarningsSummary }) {
  const amounts = [`$${summary.estimatedPlatformFeeUsd.toFixed(2)}`, `$${summary.tips.total.toFixed(2)}`];
  return (
    <View style={{ gap: 12 }}>
      <View style={sum.wrap}>
        <Text style={sum.label}>Est. Earnings</Text>
        <Big most={84} inset={2 * (12 + PAD)} style={sum.value}>{signedUsd(summary.estimatedBuddyEarningsUsd)}</Big>
        <View style={sum.figures}>
          <Figure beside={amounts} on={brand.paper} label="Platform Fee" value={amounts[0]!} />
          <Figure beside={amounts} on={brand.paper} label="Tips" value={amounts[1]!} />
          <Figure beside={amounts} on={brand.paper} label="Completed" value={String(summary.completed.count)} />
        </View>
        {summary.isEstimated ? (
          <View style={sum.notice}>
            <AlertCircle size={20} strokeWidth={2.2} color={brand.accent} />
            <Text style={sum.noticeText}>{summary.warning}</Text>
          </View>
        ) : null}
      </View>
      <Slab>
        <View style={{ gap: 8 }}>
          {/*
            Was "Deposit collected" over `depositCollected` — a claim that the
            money had been taken, on the one screen where a buddy decides whether
            they have been paid. Nothing is charged (the API now reports
            `depositCollected: 0`), so the label says what the figure is: the
            deposit the booking schedules.
          */}
          <PriceLine quiet={brand.ink} label="Deposit scheduled" value={`$${summary.completed.depositScheduled.toFixed(2)}`} />
          <PriceLine quiet={brand.ink} label="Cash balance due" value={`$${summary.completed.cashBalanceDue.toFixed(2)}`} />
          {summary.completed.depositCollected || summary.awaitingPayoutUsd ? (
            <>
              <PriceLine quiet={brand.ink} label="Credited from in-app payments" value={signedUsd(summary.completed.depositCollected)} />
              <PriceLine quiet={brand.ink} label="Awaiting payout" value={`${signedUsd(summary.awaitingPayoutUsd ?? 0)}${(summary.awaitingPayoutUsd ?? 0) < 0 ? ' to settle' : ''}`} />
            </>
          ) : null}
        </View>
        {summary.upcoming.bookingCount > 0 ? <Line icon={CalendarDays}>{countOf(summary.upcoming.bookingCount, 'upcoming booking')}</Line> : null}
        {summary.averageRating != null ? (
          <>
            <Line icon={Star}>{`${summary.averageRating.toFixed(1)} avg rating · ${summary.reviewCount} reviews`}</Line>
            {summary.trustLevel ? <Line icon={ShieldCheck}>{`Trust: ${summary.trustLevel}`}</Line> : null}
          </>
        ) : null}
      </Slab>
    </View>
  );
}

function LedgerRow({ entry }: { entry: LedgerEntry }) {
  const written = new Date(entry.createdAt), day = Number.isFinite(written.getTime()) ? toISODate(written) : null;
  return (
    <MoneyRow date={day} capital title={entry.pricingType ?? 'Booking'} amount={`${entry.buddyNetEstimatedAmount < 0 ? '' : '+'}${signedUsd(entry.buddyNetEstimatedAmount)}`}
      onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: entry.bookingId } })}>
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
      <MoneyWords>
        Gross ${entry.totalBookingUsd.toFixed(2)} · Fee{' '}
        {entry.platformFeePercent != null
          ? `${entry.platformFeePercent}% = $${entry.platformFeeAmount.toFixed(2)}`
          : `$${entry.platformFeeAmount.toFixed(2)} (rate not recorded for this booking)`}
      </MoneyWords>
      {entry.tipUsd > 0 ? <MoneyWords>Tip: +${entry.tipUsd.toFixed(2)}</MoneyWords> : null}
      {/*
        `depositAmount` is the ledger row's `deposit_amount` — scheduled, not
        taken. "In-app $X" read as money received; "In-app due" does not.
        The collected figure on the same row is `inAppAmountCollected`, which
        the writer records as 0.
      */}
      {entry.depositAmount > 0 ? (
        <MoneyWords>In-app due ${entry.depositAmount.toFixed(2)} · Cash ${entry.cashBalanceDue.toFixed(2)}</MoneyWords>
      ) : null}
      {entry.isEstimated
        ? <Text style={s.estimated}>Estimated, not yet paid</Text>
        : entry.warning ? <MoneyWords>{entry.warning}</MoneyWords> : null}
      {day ? <MoneyWords>{formatISODay(day, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</MoneyWords> : null}
    </MoneyRow>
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
    if (!sumRes.ok || !ledRes.ok) { setError(bookingErrorCopy(failed!.error, 'Please try again.')); return; }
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
    <View style={s.root}>
      <BuddyPageHeader inColumn quiet title="Earnings" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />
      {loadingData ? <WorkLoading label="Loading earnings…" tall={280} rows={3} />
        : error ? <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Failed to load earnings" sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        testID="earnings-ledger"
        data={ledger}
        keyExtractor={(e) => e.id ?? e.bookingId}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={() => { setRefreshing(true); load(true); }} />}
        ListHeaderComponent={
          <>
            {summary ? <SummaryCard summary={summary} /> : null}
            <Heading style={s.heading}>Transaction Ledger</Heading>
          </>
        }
        ListEmptyComponent={
          <Nothing icon={ReceiptText} title="No transactions yet" sub="Completed bookings will appear here." />
        }
        renderItem={({ item }) => <View style={s.row}><LedgerRow entry={item} /></View>}
        onEndReached={loadMore}
        onEndReachedThreshold={0.3}
        contentContainerStyle={[column, s.list, { paddingBottom: insets.bottom + 48 }]}
      /></>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  list: { paddingHorizontal: 12, paddingTop: 8 },
  heading: { marginTop: 40, marginBottom: 8, paddingHorizontal: PAD - 12 },
  row: { paddingHorizontal: PAD - 12, paddingBottom: 14 },
  estimated: { fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
});

const sum = StyleSheet.create({
  wrap: { borderRadius: corner.card, padding: PAD, backgroundColor: brand.ink },
  label: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.paper },
  value: { color: brand.accent, fontVariant: ['tabular-nums'], marginTop: 14 },
  figures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 22, marginTop: 26 },
  notice: { flexDirection: 'row', gap: 12, marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderTopColor: brand.inkLine },
  noticeText: { flex: 1, fontSize: 15, lineHeight: 22, fontWeight: '500', letterSpacing: -0.2, color: brand.paper },
});
