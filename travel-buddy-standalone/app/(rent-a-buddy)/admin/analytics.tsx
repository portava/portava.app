/**
 * Rent a Buddy — Admin Analytics Dashboard
 *
 * Stat cards + city/category breakdowns. All monetary figures
 * are labelled as estimates. Date range selector: 7d / 30d / 90d.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { RefreshCw } from 'lucide-react-native';
import { AdminBars, AdminError, AdminFigures, AdminFilters, AdminLoading, AdminPanel, AdminScroll, AdminSection, adminLook, inWords } from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { fetchAdminAnalytics, type AdminAnalytics } from '../../../src/services/rentABuddyAdmin';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';

const DATE_RANGES = [7, 30, 90] as const;
type DateRange = typeof DATE_RANGES[number];

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';

export default function AdminAnalyticsScreen() {
  useRequireAdmin();
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [days, setDays] = useState<DateRange>(30);
  const [data, setData] = useState<AdminAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await fetchAdminAnalytics(days);
      setFailed(!result);
      if (result) setData(result); // figures that were read stay, marked as old
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
    }
  }, [days]);

  useEffect(() => {
    setLoading(true); setData(null); // another period
    load().finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  if (!flagLoading && (forbidden || !featureEnabled)) return <RabAdminClosed forbidden={forbidden} />;

  return (
    <RabAdminScaffold
      title="Marketplace stats" subtitle="Estimated figures" back={() => returnToPreviousScreen('/(rent-a-buddy)/admin')}
      actions={loading ? undefined : [{ icon: <RefreshCw size={20} color={brand.ink} strokeWidth={2.3} />, onPress: () => { void onRefresh(); }, accessibilityLabel: 'Refresh' }]}
      top={<AdminFilters choices={DATE_RANGES.map((d) => ({ key: String(d), label: `${d} days` }))} value={String(days)} onChange={(key) => setDays(Number(key) as DateRange)} />}
    >
      {loading ? <AdminLoading label="Loading the analytics" /> : !data ? (
        <AdminError title="Couldn't load the analytics" onRetry={() => { setLoading(true); void load().finally(() => setLoading(false)); }} />
      ) : (
        <AdminScroll
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          showsVerticalScrollIndicator={false}
        >
          <RabAdminStale show={failed} onRetry={() => { void onRefresh(); }} />
          <AdminSection title="Overview" style={{ marginTop: 0 }}>
            <AdminFigures figures={[
              { label: 'Total bookings', value: data.totalBookings },
              { label: 'Est. revenue', value: `$${data.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, note: 'estimate only' },
              { label: 'Active Buddies', value: data.activeBuddies },
              { label: 'Pending applications', value: data.pendingApplications },
              { label: 'Open safety flags', value: data.openFlags, tone: data.openFlags > 0 ? 'alert' : undefined },
            ]} />
          </AdminSection>

          {data.bookingsByStatus.length > 0 && (
            <AdminSection title="Bookings by status">
              <AdminPanel><AdminBars rows={data.bookingsByStatus.map((r) => ({ label: inWords(r.status), value: r.count }))} max={data.totalBookings || 1} /></AdminPanel>
            </AdminSection>
          )}

          {data.bookingsByCity.length > 0 && (
            <AdminSection title="Top cities">
              <AdminPanel><AdminBars rows={data.bookingsByCity.slice(0, 10).map((r) => ({ label: r.city, value: r.count }))} max={data.bookingsByCity.reduce((m, r) => Math.max(m, r.count), 0)} /></AdminPanel>
            </AdminSection>
          )}

          {data.bookingsByCategory.length > 0 && (
            <AdminSection title="Top categories">
              <AdminPanel><AdminBars rows={data.bookingsByCategory.slice(0, 10).map((r) => ({ label: inWords(r.category), value: r.count }))} max={data.bookingsByCategory.reduce((m, r) => Math.max(m, r.count), 0)} /></AdminPanel>
            </AdminSection>
          )}

          <Text style={adminLook.meta}>
            Revenue figures are estimates based on booking totals and may not reflect actual settled payments or fees.
          </Text>
        </AdminScroll>
      )}
    </RabAdminScaffold>
  );
}
