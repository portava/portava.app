import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, Alert, RefreshControl,
} from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, X, Package } from 'lucide-react-native';
import { color, space, radius, type as t, shadow } from '../../../src/theme/tokens';
import { TravelLoadingState, TravelErrorState, TravelEmptyState } from '../../../src/components/primitives';
import { supabase } from '../../../src/lib/supabase';
import { adminPost } from '../../../src/services/adminApi';
import { answerWithin, READ_ANSWER_MS } from '../../../src/lib/answerWithin';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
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
    <View style={[item.wrap, shadow.card]}>
      <View style={item.header}>
        <Package size={16} color={color.deep} />
        <Text style={item.title} numberOfLines={1}>{pkg.title}</Text>
        <Text style={item.status}>{pkg.adminReviewStatus}</Text>
      </View>

      <View style={item.meta}>
        <Text style={item.metaText}>{pkg.category} · {pkg.city}</Text>
        <Text style={item.metaText}>{dollarsText(pkg.priceUsd)} · {pkg.durationH}h · Group {pkg.maxGroup}</Text>
      </View>

      {(needsNightlife || isGroup) && (
        <View style={item.flagRow}>
          {needsNightlife && <View style={item.flag}><Text style={item.flagText}>🌃 Nightlife</Text></View>}
          {isGroup && <View style={item.flag}><Text style={item.flagText}>👥 Large group</Text></View>}
        </View>
      )}

      <Text style={item.date}>Submitted {new Date(pkg.createdAt).toLocaleDateString()}</Text>

      <View style={item.actions}>
        <Pressable accessibilityRole="button" style={[item.btn, item.disableBtn]} onPress={onDisable} disabled={actioning}>
          <X size={16} color={color.signal} />
          <Text style={[item.btnLabel, { color: color.signal }]}>Disable</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[item.btn, item.approveBtn]} onPress={onApprove} disabled={actioning}>
          <Check size={16} color="#fff" />
          <Text style={[item.btnLabel, { color: '#fff' }]}>Approve</Text>
        </Pressable>
      </View>
    </View>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';

export default function PackageQueue() {
  useRequireAdmin();
  const insets = useSafeAreaInsets();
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
      Alert.alert(...changeNotice(res, 'Error'));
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

  if (loading) return <TravelLoadingState label="Loading package queue…" />;
  if (error) return <TravelErrorState title="Failed to load" sub={error} onRetry={() => load()} />;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/admin')} style={s.backBtn} hitSlop={8}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <View>
          <Text style={s.title}>Package Review Queue</Text>
          <Text style={s.sub}>{packages.length} pending</Text>
        </View>
      </View>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      <FlatList
        data={packages}
        keyExtractor={(p) => p.id}
        contentContainerStyle={[s.list, { paddingBottom: insets.bottom + space.xxxl }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}
        renderItem={({ item }) => (
          <PackageItem
            pkg={item}
            onApprove={() => approve(item)}
            onDisable={() => disable(item)}
            actioning={actioningId === item.id}
          />
        )}
        ListEmptyComponent={
          <TravelEmptyState title="Queue is empty" sub="All packages have been reviewed." />
        }
      />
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

const item = StyleSheet.create({
  wrap: { backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  title: { ...t.body, color: color.ink, fontWeight: '700', flex: 1 },
  status: { ...t.small, color: color.warn, fontWeight: '700', backgroundColor: `${color.warn}15`, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3 },
  meta: { gap: space.xs, marginBottom: space.sm },
  metaText: { ...t.small, color: color.mute },
  flagRow: { flexDirection: 'row', gap: space.sm, marginBottom: space.sm },
  flag: { backgroundColor: `${color.deep}12`, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3 },
  flagText: { ...t.small, color: color.deep },
  date: { ...t.small, color: color.mute, marginBottom: space.md },
  actions: { flexDirection: 'row', gap: space.md },
  btn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1.5 },
  disableBtn: { borderColor: `${color.signal}40`, backgroundColor: `${color.signal}08` },
  approveBtn: { borderColor: color.deep, backgroundColor: color.deep },
  btnLabel: { ...t.body, fontWeight: '700' },
});
