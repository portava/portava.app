import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Banknote, ClipboardCheck, ShieldAlert } from 'lucide-react-native';
import { AdminBars, AdminError, AdminFacts, AdminFigures, AdminLoading, AdminNotice, AdminPanel, AdminRow, AdminScroll, AdminSection, inWords } from '../../../src/components/admin/AdminKit';
import { RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { adminGet } from '../../../src/services/adminApi';
import { bookingErrorCopy } from '../../../src/services/rentABuddyBookingErrors';

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';

export default function AdminMarketplace() {
  useRequireAdmin();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await adminGet<any>('/api/rent-a-buddy/admin/marketplace/analytics');
    if (!silent) setLoading(false);
    setRefreshing(false);
    const kept = silent && !res.ok && res.temporary === true; // the figures on screen stay
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(bookingErrorCopy(res.error, 'Please try again.')); return; }
    setData(res.data);
  }, []);

  useEffect(() => { load(); }, [load]);

  const back = () => returnToPreviousScreen('/(rent-a-buddy)/admin');
  if (loading || error) return (
    <RabAdminScaffold title="Marketplace" back={back}>
      {loading ? <AdminLoading label="Loading analytics…" /> : <AdminError title="Failed to load" message={error ?? undefined} onRetry={() => load()} />}
    </RabAdminScaffold>
  );

  const byCitySorted = data?.bookings?.byCity
    ? Object.entries(data.bookings.byCity as Record<string, any>).sort((a, b) => b[1].bookings - a[1].bookings)
    : [];

  const byCatSorted = data?.bookings?.byCategory
    ? Object.entries(data.bookings.byCategory as Record<string, any>).sort((a, b) => b[1].count - a[1].count)
    : [];

  return (
    <RabAdminScaffold title="Marketplace" subtitle="Last 30 days" back={back}>
      <AdminScroll
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={() => { setRefreshing(true); load(true); }} />}
      >
        <RabAdminStale show={stale} onRetry={() => { void load(true); }} />
        {data?.warning ? <AdminNotice tone="warn">{String(data.warning)}</AdminNotice> : null}

        <AdminFigures figures={[
          { label: 'Total bookings', value: data?.bookings?.total ?? 0 },
          { label: 'Revenue', value: `$${(data?.revenue?.total ?? 0).toFixed(0)}` },
          { label: 'Conversion', value: `${data?.conversion?.conversionRate ?? 0}%`, note: `${data?.conversion?.searches ?? 0} searches` },
          { label: 'Open flags', value: data?.policyFlags?.open ?? 0, note: `${data?.policyFlags?.critical ?? 0} critical`, tone: data?.policyFlags?.critical > 0 ? 'alert' : undefined },
        ]} />

        <AdminPanel>
          {/*
            Was "Deposit collected" over `revenue.deposit`, which is the sum of
            `deposit_usd` across booked bookings — booked value, never money
            received. An operator reading a launch decision off this cell was
            reading pipeline as cash. The API publishes `revenue.depositCollected`
            at 0 alongside it; this cell shows the booked figure under a name
            that matches it.
          */}
          <AdminFacts columns facts={[
            ['Deposit scheduled', `$${(data?.revenue?.deposit ?? 0).toFixed(2)}`],
            ['Cash balance', `$${(data?.revenue?.cashBalance ?? 0).toFixed(2)}`],
          ]} />
        </AdminPanel>

        <AdminSection title="Go to" style={{ gap: 4 }}>
          <AdminRow title="Package review queue" lead={<ClipboardCheck size={24} color={brand.ink} strokeWidth={2.1} />} onPress={() => router.push('/(rent-a-buddy)/admin/package-queue' as any)} />
          <AdminRow title="Edit fee rules" lead={<Banknote size={24} color={brand.ink} strokeWidth={2.1} />} onPress={() => router.push('/(rent-a-buddy)/admin/fee-rules' as any)} />
          <AdminRow title={`Policy flags (${data?.policyFlags?.open ?? 0} open)`} lead={<ShieldAlert size={24} color={brand.strong} strokeWidth={2.1} />} onPress={() => router.push('/(rent-a-buddy)/admin/flags' as any)} />
        </AdminSection>

        {data?.bookings?.byStatus ? (
          <AdminSection title="By status">
            <AdminPanel><AdminBars rows={Object.entries(data.bookings.byStatus as Record<string, number>).map(([status, count]) => ({ label: inWords(status), value: count }))} max={data?.bookings?.total} /></AdminPanel>
          </AdminSection>
        ) : null}

        {byCitySorted.length > 0 ? (
          <AdminSection title="By city">
            <AdminPanel><AdminBars rows={byCitySorted.map(([city, stats]) => ({ label: city, value: stats.bookings, words: `${stats.bookings} bookings · $${stats.revenue.toFixed(0)}` }))} /></AdminPanel>
          </AdminSection>
        ) : null}

        {byCatSorted.length > 0 ? (
          <AdminSection title="By category">
            <AdminPanel><AdminBars rows={byCatSorted.map(([cat, stats]) => ({ label: inWords(cat), value: stats.count, words: `${stats.count} · $${(stats.revenue ?? 0).toFixed(0)}` }))} /></AdminPanel>
          </AdminSection>
        ) : null}
      </AdminScroll>
    </RabAdminScaffold>
  );
}
