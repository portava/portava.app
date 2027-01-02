import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Check, Moon, UsersRound, X } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminLoading, AdminRecord, StatusWord, adminLook, inWords } from '../../../src/components/admin/AdminKit';
import { RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { supabase } from '../../../src/lib/supabase';
import { adminPost } from '../../../src/services/adminApi';
import { answerWithin, READ_ANSWER_MS } from '../../../src/lib/answerWithin';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

interface PendingPackage {
  id: string;
  title: string;
  category: string;
  city: string;
  priceUsd: number;
  maxGroup: number;
  durationH: number;
  adminReviewStatus: string;
  createdAt: string;
  buddyId: string;
}

async function fetchPendingPackagesDirect(): Promise<PendingPackage[]> {
  const { data, error } = await answerWithin(READ_ANSWER_MS, async (signal) => supabase
    .from('rent_buddy_packages')
    .select('id, title, category, city, price_usd, max_group, duration_h, admin_review_status, created_at, buddy_id')
    .eq('admin_review_status', 'pending')
    .order('created_at', { ascending: true })
    .abortSignal(signal), { data: null, error: new Error('Rumazi did not answer. Please try again.') });

  if (error) throw error;
  return (data ?? []).map((p: any) => ({
    id: p.id,
    title: p.title,
    category: p.category,
    city: p.city,
    priceUsd: Number(p.price_usd),
    maxGroup: p.max_group,
    durationH: Number(p.duration_h),
    adminReviewStatus: p.admin_review_status,
    createdAt: p.created_at,
    buddyId: p.buddy_id,
  }));
}

function PackageItem({ pkg, onApprove, onDisable, actioning }: {
  pkg: PendingPackage;
  onApprove: () => void;
  onDisable: () => void;
  actioning: boolean;
}) {
  const needsNightlife = pkg.category === 'nightlife';
  const isGroup = pkg.maxGroup > 4;

  return (
    <AdminRecord
      title={pkg.title} status={<StatusWord state={pkg.adminReviewStatus} />} meta={`Submitted ${dayOnly(pkg.createdAt)}`}
      side={<AdminFacts columns facts={[
        ['Price', dollarsText(pkg.priceUsd)],
        ['Length', `${pkg.durationH}h`],
        ['Group', `Up to ${pkg.maxGroup}`],
      ]} />}
      actions={<AdminActions>
        <AdminButton tone="primary" icon={Check} label="Approve" accessibilityLabel={`Approve. ${pkg.title}`} onPress={onApprove} disabled={actioning} />
        <AdminButton tone="danger" icon={X} label="Disable" accessibilityLabel={`Disable. ${pkg.title}`} onPress={onDisable} disabled={actioning} />
      </AdminActions>}
    >
      <Text style={adminLook.bodyStrong}>{inWords(pkg.category)} · {pkg.city}</Text>
      {needsNightlife && <StatusWord tone="wait" icon={Moon} label="Nightlife" />}
      {isGroup && <StatusWord tone="wait" icon={UsersRound} label="Large group" />}
    </AdminRecord>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { dayOnly } from '../../../src/lib/dateTime/dayTime.ts';

export default function PackageQueue() {
  useRequireAdmin();
  const [packages, setPackages] = useState<PendingPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const pkgs = await fetchPendingPackagesDirect();
      loaded.current = true;
      setStale(false);
      setPackages(pkgs);
    } catch (err: any) {
      if (silent && loaded.current) setStale(true); // the packages on screen stay
      else setError(bookingErrorCopy(err?.message, 'Please try again.'));
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const decide = useCallback(async (pkg: PendingPackage, action: 'approve' | 'disable') => {
    setActioningId(pkg.id);
    const res = await adminPost(`/api/rent-a-buddy/admin/packages/${pkg.id}/${action}`, {});
    if (res.ok) setPackages((prev) => prev.filter((p) => p.id !== pkg.id));
    else {
      if (noReply(res) || res.conflict) await load(true); // a decided package is no longer pending
      Alert.alert(...changeNotice(res, 'There was a problem'));
    }
    setActioningId(null);
  }, [load]);
  const approve = useCallback((pkg: PendingPackage) => decide(pkg, 'approve'), [decide]);

  const disable = useCallback(async (pkg: PendingPackage) => {
    Alert.alert('Disable Package', `Disable "${pkg.title}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disable', style: 'destructive',
        onPress: () => { void decide(pkg, 'disable'); },
      },
    ]);
  }, [decide]);

  const back = () => returnToPreviousScreen('/(rent-a-buddy)/admin');
  if (loading || error) return (
    <RabAdminScaffold title="Package review queue" back={back}>
      {loading ? <AdminLoading label="Loading package queue…" /> : <AdminError title="Failed to load" message={error ?? undefined} onRetry={() => load()} />}
    </RabAdminScaffold>
  );

  return (
    <RabAdminScaffold title="Package review queue" subtitle={`${packages.length} pending`} back={back}>
      <RabAdminStale inPage show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        data={packages}
        keyExtractor={(p) => p.id}
        contentContainerStyle={adminLook.list}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={() => { setRefreshing(true); load(true); }} />}
        renderItem={({ item }) => (
          <PackageItem
            pkg={item}
            onApprove={() => approve(item)}
            onDisable={() => disable(item)}
            actioning={actioningId === item.id}
          />
        )}
        ListEmptyComponent={
          <AdminEmpty inList message="Queue is empty" detail="All packages have been reviewed." />
        }
      />
    </RabAdminScaffold>
  );
}
