/**
 * Rent a Buddy — Admin Buddy Profiles List
 *
 * Searchable, filterable list of all Buddy profiles.
 * Tap opens a detail sheet with full profile info and actions.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx'; import { closeThenNavigate } from '../../../src/lib/deferredNavigate.ts';
import { ExternalLink, Shield, ShieldAlert, ShieldOff, Star, StarOff, X } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFigures, AdminFilters, AdminLoading, AdminRow, AdminRowHead, AdminSearch, AdminSheet, StatusWord, adminLook, inWords,
} from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import { listAdminBuddies, setBuddyLevel, updateBuddyCategories, type AdminBuddy } from '../../../src/services/rentABuddyAdmin';
import { adminPost } from '../../../src/services/adminApi';

const STATUS_FILTERS = ['all', 'active', 'paused', 'suspended'] as const;
type StatusFilter = typeof STATUS_FILTERS[number];

const LEVELS = ['standard', 'pro', 'elite'] as const;

/** Each of these sets a state, so the same one twice changes nothing more. `riskHold`: the hold that was on the screen, which Reactivate lifts. */
function buddyAction(buddyId: string, action: 'suspend' | 'reactivate' | 'feature' | 'unfeature', riskHold: boolean) {
  return adminPost<{ message?: string }>(`/api/rent-a-buddy/admin/buddies/${buddyId}/${action}`, action === 'reactivate' ? { riskHold } : {}, { treat403AsForbidden: true });
}

const COLUMNS = [{ label: 'Admin', share: 0.8 }, { label: 'Rating', share: 0.6, end: true }, { label: 'Bookings', share: 0.7, end: true }] as const;

function BuddyRow({ item, onPress }: { item: AdminBuddy; onPress: () => void }) {
  return (
    <AdminRow
      onPress={onPress} title={item.displayName ?? '(no name)'}
      sub={<>
        <Text style={adminLook.meta}>{item.city}{item.country ? `, ${item.country}` : ''}</Text>
        {item.categories.length ? <Text style={look.categories} numberOfLines={1}>{item.categories.map(inWords).join(', ')}</Text> : <Text style={adminLook.meta} numberOfLines={1}>No category</Text>}
        {item.riskHold && <StatusWord tone="bad" icon={ShieldAlert} label="Risk hold" />}
      </>}
      status={<StatusWord state={item.status} />}
      cells={[
        { ...COLUMNS[0], value: inWords(item.adminStatus), tone: item.adminStatus === 'limited' ? 'wait' : ['suspended', 'disabled'].includes(item.adminStatus) ? 'bad' : undefined },
        { ...COLUMNS[1], value: item.averageRating != null ? item.averageRating.toFixed(1) : 'None yet' },
        { ...COLUMNS[2], value: item.completedBookings, strong: true },
      ]}
    />
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { staffErrorCopy } from '../../../src/lib/errorCopy.ts';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { dayOnly } from '../../../src/lib/dateTime/dayTime.ts';

export default function AdminBuddiesScreen() {
  useRequireAdmin();
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState<'all' | 'standard' | 'pro' | 'elite'>('all');
  const [items, setItems] = useState<AdminBuddy[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AdminBuddy | null>(null);
  const [acting, setActing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (p = 1, append = false) => {
    try {
      const data = await listAdminBuddies({
        city: search.trim() || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
        category: categoryFilter.trim().toLowerCase().replace(/[\s-]+/g, '_') || undefined, // the rows show words, the server compares codes
        level: levelFilter === 'all' ? undefined : levelFilter,
        page: p,
      });
      setItems(prev => append ? [...prev, ...data.buddies] : data.buddies);
      setTotal(data.total);
      setPage(p);
      setFailed(false);
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
      else setFailed(true); // the rows that were read stay, and none is not "no Buddy profiles"
    }
  }, [search, statusFilter, categoryFilter, levelFilter]);

  useEffect(() => {
    setLoading(true); setItems([]); setTotal(0); // another filter: what was shown is not its answer
    const t = setTimeout(() => load(1).finally(() => setLoading(false)), 300);
    return () => clearTimeout(t);
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(1);
    setRefreshing(false);
  }, [load]);

  async function handleAction(action: 'suspend' | 'reactivate' | 'feature' | 'unfeature') {
    if (!selected) return;
    setActing(true);
    const res = await buddyAction(selected.id, action, selected.riskHold);
    setActing(false);
    if (res.ok && res.data?.message) Alert.alert('Saved', staffErrorCopy(res.data.message, 'The change is saved.'));
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'There was a problem', 'Failed'));
      if (!noReply(res) && !res.conflict) return;
    }
    setSelected(null); // the list is read again
    load(1);
  }

  /** It closes the page of a person at once, so it asks, by name. */
  function suspend() {
    Alert.alert('Suspend this Buddy?', `The page of ${selected?.displayName || 'this Buddy'} is closed at once, until an administrator reactivates it.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Suspend', style: 'destructive', onPress: () => { void handleAction('suspend'); } },
    ]);
  }

  function reactivate() {
    if (!selected?.riskHold) { void handleAction('reactivate'); return; }
    Alert.alert('Lift the hold?', 'This page is on hold after a report. Reactivate lifts the hold and opens the page again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reactivate', style: 'destructive', onPress: () => { void handleAction('reactivate'); } },
    ]);
  }

  /** The sheet and its row show a new level or category only once it is saved. From an old row the next change would store what this one took away. */
  async function saveDetail(send: () => Promise<{ ok: boolean; error?: string; uncertain?: boolean }>, change: Partial<AdminBuddy>) {
    const id = selected?.id;
    setActing(true);
    const res = await send();
    setActing(false);
    if (res.ok) {
      const changed = (b: AdminBuddy) => (b.id === id ? { ...b, ...change } : b);
      setSelected((was) => was && changed(was));
      setItems((rows) => rows.map(changed));
      return;
    }
    Alert.alert(...changeNotice(res, 'There was a problem', 'Failed'));
    if (noReply(res)) { setSelected(null); load(1); }
  }

  if (!flagLoading && (forbidden || !featureEnabled)) return <RabAdminClosed forbidden={forbidden} />;

  return (
    <RabAdminScaffold
      title="Buddy profiles" subtitle={loading || (failed && !total) ? undefined : `${total} in this list`} back={() => returnToPreviousScreen('/(rent-a-buddy)/admin')}
      top={<>
        <View style={look.fields}>
          <AdminSearch style={look.half} label="Filter by city" placeholder="Filter by city…" value={search} onChangeText={setSearch} />
          <AdminSearch style={look.half} label="Filter by category" placeholder="Filter by category…" value={categoryFilter} onChangeText={setCategoryFilter} />
        </View>
        <AdminFilters choices={(['all', ...LEVELS] as const).map((key) => ({ key, label: key === 'all' ? 'Any level' : inWords(key) }))} value={levelFilter} onChange={setLevelFilter} />
        <AdminFilters choices={STATUS_FILTERS.map((key) => ({ key, label: inWords(key) }))} value={statusFilter} onChange={setStatusFilter} />
      </>}
    >
      {loading ? <AdminLoading label="Loading the Buddy profiles" /> : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={({ item }) => <BuddyRow item={item} onPress={() => setSelected(item)} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={() => { if (items.length < total) load(page + 1, true); }}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.table}
          ListHeaderComponent={<>
            <RabAdminStale show={failed && items.length > 0} onRetry={() => { void onRefresh(); }} />
            {items.length > 0 ? <AdminRowHead title="Buddy" cells={COLUMNS} status="Status" opens /> : null}
          </>}
          ListEmptyComponent={failed ? <AdminError inList title="Couldn't load the Buddy profiles" onRetry={() => { void onRefresh(); }} /> : <AdminEmpty inList message="No Buddy profiles found." />}
        />
      )}

      {/* Detail sheet */}
      <AdminSheet visible={!!selected} title={selected?.displayName ?? '(no name)'} subtitle={selected ? `${selected.city}${selected.country ? `, ${selected.country}` : ''}` : undefined}
        closeLabel="Close this Buddy" onClose={() => setSelected(null)}
        foot={selected && <>
          <AdminButton large tone="primary" icon={ExternalLink} label="View Buddy listing"
            onPress={() => {
              // /profile/[handle] resolves by @handle, not user id — a raw
              // UUID 404s. The buddy's public listing page takes the buddy id.
              const buddyId = selected.id;
              closeThenNavigate(() => setSelected(null),
                `/(rent-a-buddy)/buddy/${buddyId}`);
            }} />
          <AdminButton large label="Close" onPress={() => setSelected(null)} />
        </>}
      >
        {selected && (
          <>
            <AdminFigures figures={[
              { label: 'Bookings completed', value: selected.completedBookings },
              selected.averageRating != null
                ? { label: 'Rating', value: selected.averageRating.toFixed(1), note: selected.reviewCount === 1 ? '1 review' : `${selected.reviewCount} reviews` }
                : { label: 'Rating', value: 'None', note: 'No reviews yet' },
            ]} />
            <AdminFacts selectable facts={[
              ['Status', <StatusWord key="status" state={selected.status} />],
              ['Admin', <StatusWord key="admin" state={selected.adminStatus} tone={selected.adminStatus === 'disabled' ? 'bad' : undefined} />],
              ['Risk hold', <StatusWord key="hold" tone={selected.riskHold ? 'bad' : 'off'} icon={selected.riskHold ? ShieldAlert : undefined} label={selected.riskHold ? 'Yes' : 'No'} />],
              ['Featured', <StatusWord key="featured" tone={selected.featured ? 'on' : 'off'} icon={selected.featured ? Star : undefined} label={selected.featured ? 'Yes' : 'No'} />],
              ['Joined', dayOnly(selected.createdAt)],
              ['Buddy ID', selected.id],
              ['User ID', selected.userId],
            ]} />
            <View style={look.group}>
              <Text style={adminLook.label}>Level</Text>
              <AdminActions style={look.flat}>
                {LEVELS.map(lvl => {
                  const active = (selected.buddyLevel ?? 'standard').toLowerCase() === lvl;
                  return (
                    <AdminButton key={lvl} label={inWords(lvl)} selected={active} tone={active ? 'primary' : 'neutral'} disabled={acting}
                      onPress={() => { void saveDetail(() => setBuddyLevel(selected.id, lvl), { buddyLevel: lvl }); }} />
                  );
                })}
              </AdminActions>
            </View>
            <View style={look.group}>
              <Text style={adminLook.label}>Categories</Text>
              <Text style={adminLook.meta}>{selected.categories.length ? 'Press one to take it away from this Buddy.' : 'This Buddy has no category.'}</Text>
              <AdminActions style={look.flat}>
                {selected.categories.map(cat => (
                  <AdminButton key={cat} label={inWords(cat)} accessibilityLabel={`Remove ${cat}`} icon={X} disabled={acting}
                    onPress={() => {
                      const next = selected.categories.filter(c => c !== cat);
                      void saveDetail(() => updateBuddyCategories(selected.id, next), { categories: next });
                    }} />
                ))}
              </AdminActions>
            </View>
            <View style={look.group}>
              <Text style={adminLook.label}>Change this page</Text>
              <AdminActions style={look.flat}>
                <AdminButton tone="danger" icon={ShieldOff} label="Suspend" onPress={suspend} disabled={acting} />
                <AdminButton icon={Shield} label="Reactivate" onPress={reactivate} disabled={acting} />
                <AdminButton icon={Star} label="Feature" onPress={() => handleAction('feature')} disabled={acting} />
                <AdminButton icon={StarOff} label="Unfeature" onPress={() => handleAction('unfeature')} disabled={acting} />
              </AdminActions>
            </View>
          </>
        )}
      </AdminSheet>
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 230 },
  categories: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  group: { gap: space.sm },
  flat: { marginTop: 0 },
});
