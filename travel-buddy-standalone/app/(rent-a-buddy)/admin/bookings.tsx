/**
 * Rent a Buddy — Admin Bookings Dashboard
 *
 * Paginated list of all bookings with status/city filters.
 * Tap opens a detail sheet with full booking context.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx'; import { closeThenNavigate } from '../../../src/lib/deferredNavigate.ts';
import { AlertTriangle, MessageCircle } from 'lucide-react-native';
import {
  AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFilters, AdminLoading, AdminRow, AdminRowHead, AdminSearch, AdminSheet, StatusWord, adminLook, figures, inWords,
} from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand, voice } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import { listAdminBookings, type AdminBooking } from '../../../src/services/rentABuddyAdmin';
import { BookingRefundPanel } from '../../../src/components/rentabuddy/BookingRefundPanel';
import { formatISODay } from '../../../src/lib/dateTime/formatters'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';
import { DatePickerField } from '../../../src/components/DatePickerField';

const STATUS_FILTERS = ['all', 'pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'disputed'] as const;
type StatusFilter = typeof STATUS_FILTERS[number];

// The two ways a booking is paid, in the words of the offer form.
const PAYMENT_LABELS: Record<string, string> = { full_in_app: 'Full in-app', deposit_plus_cash: 'Deposit + cash' };
const paymentLabel = (mode: string) => PAYMENT_LABELS[mode] ?? inWords(mode);

function fmtDate(iso: string) {
  return formatISODay(iso, undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

const COLUMNS = [{ label: 'Date', share: 0.9 }, { label: 'Payment', share: 1.1 }, { label: 'Total', share: 0.8, end: true }] as const;

function BookingRow({ item, onPress }: { item: AdminBooking; onPress: () => void }) {
  const hasCashIssue = item.cashBalanceUsd > 0 && (
    item.cashBalanceConfirmedByBuddy === false || item.cashBalanceConfirmedByTraveler === false
  );
  return (
    <AdminRow
      onPress={onPress} title={`${item.city} · ${inWords(item.category)}`}
      sub={<>
        <Text style={adminLook.code} numberOfLines={1}>{item.id.slice(0, 8)}…</Text>
        {hasCashIssue && <StatusWord tone="wait" icon={AlertTriangle} label="Cash unconfirmed" />}
        {item.safetyStatus && item.safetyStatus !== 'normal' && <StatusWord tone="bad" state={item.safetyStatus} />}
      </>}
      status={<StatusWord state={item.status} />}
      cells={[
        { ...COLUMNS[0], value: fmtDate(item.bookingDate) },
        ...(item.paymentMode ? [{ ...COLUMNS[1], value: paymentLabel(item.paymentMode) }] : [{ ...COLUMNS[1], value: 'Not known' }]),
        { ...COLUMNS[2], value: `$${item.totalUsd.toFixed(2)}`, strong: true },
      ]}
    />
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';

export default function AdminBookingsScreen() {
  useRequireAdmin();
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [cityFilter, setCityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [items, setItems] = useState<AdminBooking[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AdminBooking | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (p = 1, append = false) => {
    try {
      const data = await listAdminBookings({
        status: statusFilter === 'all' ? undefined : statusFilter,
        city: cityFilter.trim() || undefined,
        category: categoryFilter.trim().toLowerCase().replace(/[\s-]+/g, '_') || undefined, // the rows show words, the server compares codes
        paymentMode: paymentFilter || undefined,
        dateFrom: dateFrom.trim() || undefined,
        dateTo: dateTo.trim() || undefined,
        page: p,
      });

      setItems(prev => append ? [...prev, ...data.bookings] : data.bookings);
      setTotal(data.total);
      setPage(p);
      setFailed(false);
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
      else setFailed(true); // the rows that were read stay, and none is not "no bookings"
    }
  }, [statusFilter, cityFilter, categoryFilter, paymentFilter, dateFrom, dateTo]);

  useEffect(() => {
    setLoading(true); setItems([]); setTotal(0); // another filter: what was shown is not its answer
    load(1).finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(1);
    setRefreshing(false);
  }, [load]);

  if (!flagLoading && (forbidden || !featureEnabled)) return <RabAdminClosed forbidden={forbidden} />;

  const close = () => setSelected(null);
  return (
    <RabAdminScaffold
      title="All bookings" subtitle={loading || (failed && !total) ? undefined : `${total} in this list`} back={() => returnToPreviousScreen('/(rent-a-buddy)/admin')}
      top={<>
        <AdminFilters choices={STATUS_FILTERS.map((key) => ({ key, label: inWords(key) }))} value={statusFilter} onChange={setStatusFilter} />
        <View style={look.fields}>
          <AdminSearch style={look.half} label="City" placeholder="City…" value={cityFilter} onChangeText={setCityFilter} />
          <AdminSearch style={look.half} label="Category" placeholder="Category…" value={categoryFilter} onChangeText={setCategoryFilter} />
          {/* A browser writes "mm/dd/yyyy" into both of them, so which is which stands above. */}
          <View style={look.half}>
            <Text style={adminLook.label}>From</Text>
            <DatePickerField value={dateFrom} label="From date" onChange={setDateFrom} placeholder="Any day" />
          </View>
          <View style={look.half}>
            <Text style={adminLook.label}>To</Text>
            <DatePickerField value={dateTo} label="To date" onChange={setDateTo} placeholder="Any day" />
          </View>
        </View>
        <AdminFilters choices={['', ...Object.keys(PAYMENT_LABELS)].map((key) => ({ key, label: key ? paymentLabel(key) : 'Any payment' }))} value={paymentFilter} onChange={setPaymentFilter} />
      </>}
    >
      {loading ? <AdminLoading label="Loading the bookings" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={({ item }) => <BookingRow item={item} onPress={() => setSelected(item)} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={() => { if (items.length < total) load(page + 1, true); }}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.table}
          ListHeaderComponent={<>
            <RabAdminStale show={failed && items.length > 0} onRetry={() => { void onRefresh(); }} />
            {items.length > 0 ? <AdminRowHead title="Booking" cells={COLUMNS} status="Status" opens /> : null}
          </>}
          ListEmptyComponent={failed ? <AdminError inList title="Couldn't load the bookings" onRetry={() => { void onRefresh(); }} /> : <AdminEmpty inList message="No bookings found." />}
        />
      )}

      <AdminSheet visible={!!selected} title="Booking detail" subtitle={selected ? `${selected.city} · ${inWords(selected.category)}` : undefined} closeLabel="Close the booking" onClose={close}
        foot={selected && <>
          {selected.telegraphThreadId && (
            <AdminButton dismiss large tone="primary" icon={MessageCircle} label="View booking thread"
              onPress={() => {
                closeThenNavigate(() => setSelected(null),
                  `/messages/${selected.telegraphThreadId}`);
              }} />
          )}
          <AdminButton dismiss large label="Close" onPress={close} />
        </>}
      >
        {selected && (
          <>
            <Text style={look.total}>${selected.totalUsd.toFixed(2)}</Text>
            <AdminFacts selectable facts={[
              ['Status', <StatusWord key="status" state={selected.status} />],
              selected.safetyStatus && ['Safety status', <StatusWord key="safety" tone={selected.safetyStatus === 'normal' ? undefined : 'bad'} state={selected.safetyStatus} />],
              selected.safetyStatusHidden && ['Safety status', 'Not shown, whatever it is: you are on this booking, or that could not be checked.'],
              ['Date', fmtDate(selected.bookingDate)],
              ['Payment', selected.paymentMode ? paymentLabel(selected.paymentMode) : 'Not known'],
              selected.cashBalanceUsd > 0 && ['Cash balance', `$${selected.cashBalanceUsd.toFixed(2)} · Buddy: ${selected.cashBalanceConfirmedByBuddy == null ? 'pending' : selected.cashBalanceConfirmedByBuddy ? 'confirmed' : 'disputed'} · Traveler: ${selected.cashBalanceConfirmedByTraveler == null ? 'pending' : selected.cashBalanceConfirmedByTraveler ? 'confirmed' : 'disputed'}`],
            ]} />
            <BookingRefundPanel key={selected.id} bookingId={selected.id} />
            <AdminFacts selectable facts={[
              ['Booking ID', selected.id],
              ['Buddy ID', selected.buddyId],
              ['Traveler ID', selected.travelerId],
              ['Created', dayTime(selected.createdAt)],
            ]} />
          </>
        )}
      </AdminSheet>
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  fields: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: space.sm },
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 150, gap: 4 },
  total: { ...voice.code, color: brand.ink, ...figures },
});
