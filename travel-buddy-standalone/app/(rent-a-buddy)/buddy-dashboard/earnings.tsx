import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, RefreshControl, Alert,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, Banknote, CalendarCheck2, Flag, Hourglass, ReceiptText } from 'lucide-react-native';
import { TravelErrorState } from '../../../src/components/primitives';
import { brand, corner } from '../../../src/theme/brand.ts';
import { SettingsButton } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Big, Heading, PAD, PriceLine, Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { Slab, Figure, MoneyRow, MoneyWords, Nothing, WorkLink, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyEarnings, BuddyBooking } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice } from '../../../src/services/rentABuddyBookingErrors';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote'; import { formatISODay } from '../../../src/lib/dateTime/formatters';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey'; import { signedUsd } from '../../../src/lib/signedUsd';

function BookingLine({ booking }: { booking: BuddyBooking }) {
  const date = formatISODay(booking.bookingDate, 'en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  return (
    <MoneyRow date={booking.bookingDate} amount={`$${booking.totalUsd.toFixed(2)}`} title={`${buddyServiceName(booking.category)} · ${booking.durationH}h · ${booking.city}`}
      onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: booking.id } })}>
      <MoneyWords>{`${date} · ${bookingStatusLabel(booking.status)}`}</MoneyWords>
    </MoneyRow>
  );
}

/** "2026-12", as the server says it, is a month with a name. */
const monthName = (month: string) => (/^\d{4}-\d{2}$/.test(month) ? formatISODay(`${month}-01`, 'en-US', { month: 'long', year: 'numeric' }) : month);

const FILTER_OPTIONS = ['All time', 'This month', 'Last 3 months', 'This year'];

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
  const [filter, setFilter] = useState('This month');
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
    if (failed.length && !kept) setError(bookingErrorCopy(failed[0].error, 'Please try again.'));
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
      case 'This month': return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      case 'Last 3 months': return new Date(now.getFullYear(), now.getMonth() - 3, 1).getTime();
      case 'This year': return new Date(now.getFullYear(), 0, 1).getTime();
      default: return 0; // 'All time'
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
  const amounts = [signedUsd(estimatedWeek), signedUsd(earnings?.totalUsd ?? 0)];

  const bestMonth = Math.max(1, ...(earnings?.breakdown ?? []).map((m) => m.totalUsd));

  return (<View style={s.page}>
    <BuddyPageHeader inColumn quiet title="Earnings" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />
    <ScrollView
      style={s.page}
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
    >
      {loading ? <WorkLoading label="Loading earnings…" tall={330} rows={2} />
        : error ? <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Couldn't load earnings" sub={error} onRetry={() => load()} /></View>
        : <View style={column}>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {/* What it came to, and how sure the figures are: never one without the other */}
      <View style={s.sum}>
        <View style={s.sumHead}>
          <Text style={s.sumLabel}>Est. this month</Text>
          <View style={s.pill}><Text style={s.pillText}>Estimated only</Text></View>
        </View>
        <Big most={84} inset={2 * (12 + PAD)} style={s.sumValue}>{signedUsd(earnings?.thisMonthUsd ?? 0)}</Big>
        <View style={s.figures}>
          <Figure beside={amounts} on={brand.paper} quiet={brand.onInk} label="Est. this week" value={amounts[0]!} sub="Estimate only" />
          <Figure beside={amounts} on={brand.paper} quiet={brand.onInk} label="All-time est." value={amounts[1]!} sub="Estimate only" />
          <Figure beside={amounts} on={brand.paper} quiet={brand.onInk} label="Completed" value={String(earnings?.completedBookings ?? 0)} sub="bookings" />
        </View>
        <View style={s.sure}>
          <AlertCircle size={20} strokeWidth={2.2} color={brand.accent} />
          <Text style={s.sureText}>
            Bookings paid in app count what was credited to you; all others are estimates.
            Cash balance is tracked but not processed.
          </Text>
        </View>
      </View>

      <View style={s.ledger}>
        <WorkLink icon={ReceiptText} label="All transactions" sub="Fees, tips and what is still to be paid out" onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/earnings-ledger' as any)} />
      </View>

      {/* Disputed */}
      {disputed.length > 0 && (
        <View style={s.part}>
          <Heading>Disputed earnings</Heading>
          <Words as="quiet">Needs attention</Words>
          {disputed.map((b) => (
            <Slab key={b.id}>
              <BookingLine booking={b} />
              <SettingsButton tone="ink" icon={Flag} label="Flag for review"
                onPress={() => {
                  // File a real report on the disputed booking — no fake tickets.
                  Alert.alert('Flag for review', 'Send this disputed booking to our team for review?', [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Send',
                      onPress: async () => {
                        const res = await rentABuddy.reportBooking(b.id, { reason: 'Earnings dispute', details: 'Flagged from the earnings screen.' });
                        if (res.ok) Alert.alert('Sent for review', 'Our team will look at this booking.');
                        else Alert.alert(...changeNotice(res, 'Could not send', 'Please try again.', 'Rumazi did not answer, so this may or may not have arrived. If you send it again, our team may see it twice. That does no harm.'));
                      },
                    },
                  ]);
                }}
              />
            </Slab>
          ))}
        </View>
      )}

      {/* Pending earnings */}
      <View style={s.part}>
        <Heading>Pending clearance</Heading>
        {pending.length === 0
          ? <Nothing icon={Hourglass} title="No pending earnings" sub="Earnings from confirmed bookings appear here." />
          : <View>{pending.map((b) => <BookingLine key={b.id} booking={b} />)}</View>}
      </View>

      {/* Cash balance */}
      <View style={s.part}>
        <Heading>Cash balance due</Heading>
        <Slab title="Cash-payment bookings" icon={Banknote}>
          <Words as="strong">Collect in person</Words>
          <Words>
            Some travelers pay in cash at the time of booking. These amounts are tracked here but are not processed through the app.
            Mark as collected in each booking's detail screen once received.
          </Words>
        </Slab>
      </View>

      {/* Completed bookings */}
      <View style={s.part}>
        <Heading>Completed bookings</Heading>
        <Choices options={FILTER_OPTIONS.map((f) => ({ key: f, label: f }))} chosen={filter} onPick={setFilter} />

        {completed.length === 0
          ? <Nothing icon={CalendarCheck2} title="No completed bookings" sub="Your completed booking history will appear here." />
          : completed.map((b) => { const net = earnings?.bookings?.find((e) => e.bookingId === b.id)?.netUsd; return (
            <Slab key={b.id}>
              <BookingLine booking={b} />
              <View style={s.lines}>
                <PriceLine label="Gross" value={`$${b.totalUsd.toFixed(2)}`} quiet={brand.ink} />
                <PriceLine label="Commission, refunds and disputes" value={net === undefined ? 'Not available' : signedUsd(net - b.totalUsd)} quiet={brand.ink} />
                <PriceLine sum label="You keep (est.)" value={net === undefined ? 'Not available' : signedUsd(net)} />
              </View>
            </Slab>
          ); })}
      </View>

      {/* Monthly breakdown */}
      {earnings?.breakdown && earnings.breakdown.length > 0 && (
        <View style={s.part}>
          <Heading>Monthly breakdown</Heading>
          <Words as="quiet">Estimates</Words>
          {earnings.breakdown.map((m) => (
            <View key={m.month} accessible style={s.month}>
              <View style={s.monthLine}>
                <Text style={s.monthName}>{monthName(m.month)}</Text>
                <Big most={27} inset={2 * PAD} style={s.monthSum}>{`${Math.round(m.totalUsd) < 0 ? '−' : ''}$${Math.abs(m.totalUsd).toFixed(0)}`}</Big>
              </View>
              <View style={s.bar}><View style={[s.barOn, { width: `${Math.max(0, Math.min(100, (m.totalUsd / bestMonth) * 100))}%` }]} /></View>
              <MoneyWords>{countOf(m.bookingCount, 'booking')}</MoneyWords>
            </View>
          ))}
        </View>
      )}</View>}
    </ScrollView></View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  part: { marginTop: 42, paddingHorizontal: PAD, gap: 14 },
  sum: { marginHorizontal: 12, marginTop: 8, borderRadius: corner.card, padding: PAD, backgroundColor: brand.ink },
  sumHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  sumLabel: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.paper },
  sumValue: { color: brand.accent, fontVariant: ['tabular-nums'], marginTop: 18 },
  pill: { minHeight: 34, justifyContent: 'center', borderRadius: 17, paddingHorizontal: 14, paddingVertical: 5, backgroundColor: brand.paper },
  pillText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  figures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 22, marginTop: 26 },
  sure: { flexDirection: 'row', gap: 12, marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderTopColor: brand.inkLine },
  sureText: { flex: 1, fontSize: 15, lineHeight: 22, fontWeight: '500', letterSpacing: -0.2, color: brand.paper },
  ledger: { paddingHorizontal: PAD, marginTop: 14 },

  lines: { gap: 8 },
  month: { gap: 7, paddingVertical: 6 },
  monthLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 },
  monthName: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  monthSum: { fontVariant: ['tabular-nums'], color: brand.ink },
  bar: { height: 10, borderRadius: 5, overflow: 'hidden', backgroundColor: brand.soft },
  barOn: { height: 10, borderRadius: 5, backgroundColor: brand.orange },
});
