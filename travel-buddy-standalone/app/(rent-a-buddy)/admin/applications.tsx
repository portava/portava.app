/**
 * Rent a Buddy — Admin Applications Queue
 *
 * Tabbed list: Pending / Under Review / Approved / Rejected.
 * Each row: applicant user ID, city, categories, submission date, action buttons.
 * Approve/Reject/Under Review calls the PATCH /admin/applications/:id endpoint.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable,
  StyleSheet, ActivityIndicator, Alert, RefreshControl, ScrollView,
} from 'react-native'; import { Modal, DraftChoices, DraftInput, DraftDismiss } from '../../../src/components/ui/Modal.tsx';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { ArrowLeft, Check, X, Clock, Eye } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import {
  applicantAge, listAdminApplications, reviewApplication, suspendApplication,
  type AdminApplication,
} from '../../../src/services/rentABuddyAdmin';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

type Tab = 'pending' | 'under_review' | 'approved' | 'rejected';

const TABS: { key: Tab; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'under_review', label: 'Review' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
];

const STATUS_COLORS: Record<string, string> = {
  pending: '#F59E0B',
  under_review: '#3B82F6',
  approved: '#10B981',
  rejected: '#EF4444',
};

function formatAvailability(blocks: Array<Record<string, unknown>> | null | undefined): string {
  if (!blocks || blocks.length === 0) return '—';
  return blocks
    .map((b) => {
      const day = typeof b.day === 'string' ? b.day.charAt(0).toUpperCase() + b.day.slice(1) : null;
      const from = typeof b.from === 'string' ? b.from : null;
      const to = typeof b.to === 'string' ? b.to : null;
      if (day && from && to) return `${day} ${from}–${to}`;
      if (day) return day;
      return null;
    })
    .filter(Boolean)
    .join('\n') || '—';
}

function ApplicationRow({
  item,
  onAction,
  onView,
}: {
  item: AdminApplication;
  onAction: (id: string, action: 'approved' | 'rejected' | 'under_review') => void;
  onView: (item: AdminApplication) => void;
}) {
  const statusColor = STATUS_COLORS[item.status] ?? color.mute;
  return (
    <View style={row.wrap}>
      <View style={row.top}>
        <View style={[row.badge, { backgroundColor: statusColor + '22', borderColor: statusColor }]}>
          <Text style={[row.badgeText, { color: statusColor }]}>{item.status.replace('_', ' ')}</Text>
        </View>
        <Text style={row.date}>{new Date(item.createdAt).toLocaleDateString()}</Text>
      </View>
      <Text style={row.city}>{item.city}{item.country ? `, ${item.country}` : ''}</Text>
      <Text style={row.userId} numberOfLines={1}>ID: {item.userId}</Text>
      {item.categories.length > 0 && (
        <Text style={row.cats} numberOfLines={1}>{item.categories.join(', ')}</Text>
      )}
      <View style={row.actions}>
        <Pressable accessibilityRole="button" style={[row.btn, { backgroundColor: '#10B98120' }]}
          onPress={() => onAction(item.id, 'approved')}>
          <Check size={14} color='#10B981' />
          <Text style={[row.btnText, { color: '#10B981' }]}>Approve</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[row.btn, { backgroundColor: '#F59E0B20' }]}
          onPress={() => onAction(item.id, 'under_review')}>
          <Clock size={14} color='#F59E0B' />
          <Text style={[row.btnText, { color: '#F59E0B' }]}>Review</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[row.btn, { backgroundColor: '#EF444420' }]}
          onPress={() => onAction(item.id, 'rejected')}>
          <X size={14} color='#EF4444' />
          <Text style={[row.btnText, { color: '#EF4444' }]}>Reject</Text>
        </Pressable>
        <Pressable style={[row.btn, { backgroundColor: color.haze }]} accessibilityRole="button" accessibilityLabel="View application" hitSlop={{ top: 8, bottom: 12, left: 7, right: 7 }}
          onPress={() => onView(item)}>
          <Eye size={14} color={color.mute} />
        </Pressable>
      </View>
    </View>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { changeNotice, ENTRY_KEPT, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { staffErrorCopy } from '../../../src/lib/errorCopy.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';

export default function AdminApplicationsScreen() {
  useRequireAdmin();
  // ── ALL hooks before any conditional return ─────────────────────────────────
  const insets = useSafeAreaInsets();
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [tab, setTab] = useState<Tab>('pending');
  const [items, setItems] = useState<AdminApplication[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AdminApplication | null>(null);
  const [notes, setNotes] = useState('');
  const [actionTarget, setActionTarget] = useState<{ id: string; action: 'approved' | 'rejected' | 'under_review'; seen?: AdminApplication } | null>(null);
  const [approvedCategories, setApprovedCategories] = useState<string[] | undefined>(); // undefined: the form did not show them, so nothing is said about them
  const [saving, setSaving] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [suspending, setSuspending] = useState(false);
  const unanswered = useRef(new Map<string, { notes: string; categories?: string[] }>()); // of every decision that got no answer: what was sent, for the next try of that decision

  const load = useCallback(async (p = 1, append = false) => {
    try {
      const data = await listAdminApplications(tab, p);
      setItems(prev => append ? [...prev, ...data.applications] : data.applications);
      setTotal(data.total);
      setPage(p);
      setFailed(false);
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
      else setFailed(true); // the rows that were read stay, and none is not "no applications"
    }
  }, [tab]);

  useEffect(() => {
    setLoading(true); setItems([]); setTotal(0); // the rows of the tab just left are not the rows of this one
    load(1).finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(1);
    setRefreshing(false);
  }, [load]);

  // ── Conditional return AFTER all hooks ─────────────────────────────────────
  if (!flagLoading && (forbidden || !featureEnabled)) {
    const msg = forbidden
      ? 'Admin access required.\nYour account does not have admin privileges.'
      : 'Rent a Buddy is not enabled in this environment.';
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Text style={{ fontFamily: 'Courier', fontSize: 12, color: '#9CA3AF', textAlign: 'center' }}>{msg}</Text>
      </View>
    );
  }

  function initiateAction(id: string, action: 'approved' | 'rejected' | 'under_review') {
    const again = unanswered.current.get(action + id);
    unanswered.current.delete(action + id);
    setNotes(again?.notes ?? '');
    setApprovedCategories(again?.categories ?? selected?.categories);
    setActionTarget({ id, action, seen: selected ?? items.find((one) => one.id === id) }); // what the decision is about
  }

  async function confirmAction() {
    if (!actionTarget) return;
    if (actionTarget.action === 'approved' && selected?.categories?.length && !approvedCategories?.length) { Alert.alert('No category chosen', 'Choose at least one category before you approve this application.'); return; }
    setSaving(true);
    const cats = actionTarget.action === 'approved' ? approvedCategories : undefined;
    const res = await reviewApplication(actionTarget.id, actionTarget.action, notes || undefined, cats, actionTarget.seen?.status, actionTarget.seen?.updatedAt);
    setSaving(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'Error', 'Failed to update', ENTRY_KEPT));
      if (!noReply(res)) { unanswered.current.delete(actionTarget.action + actionTarget.id); if (!res.conflict) return; setSelected(null); }
      else unanswered.current.set(actionTarget.action + actionTarget.id, { notes, categories: approvedCategories });
    } else { for (const action of ['approved', 'rejected', 'under_review']) unanswered.current.delete(action + actionTarget.id); if (res.note) Alert.alert('Saved', staffErrorCopy(res.note, 'The decision is saved.')); } // all of them write the same notes
    setActionTarget((open) => (open === actionTarget ? null : open)); // meanwhile another form may have been opened
    load(1);
  }

  // Over an open application the form lies inside its sheet: an iPhone does not bring up a second sheet beside an open one.
  const decisionForm = actionTarget ? (
    <Modal visible dirty={saving ? false : undefined} transparent animationType="fade" onRequestClose={() => setActionTarget(null)}><DraftChoices now={approvedCategories ?? []} saved={actionTarget.action === 'approved' && selected ? selected.categories ?? [] : approvedCategories ?? [] /* not shown */} /><KeyboardSafeScrollView>
      <View style={modal.overlay}>
        <View style={modal.sheet}>
          <Text style={modal.title}>
            {actionTarget?.action === 'approved' ? 'Approve' : actionTarget?.action === 'rejected' ? 'Reject' : 'Mark Under Review'} Application
          </Text>

          {actionTarget.action === 'approved' && applicantAge(actionTarget.seen)?.warn && (
            <Text style={[modal.label, { marginBottom: space.sm, color: '#B45309' }]}>{applicantAge(actionTarget.seen)?.text}</Text>
          )}

          {actionTarget?.action === 'approved' && (selected?.categories?.length ?? 0) > 0 && (
            <>
              <Text style={[modal.label, { marginBottom: 4 }]}>Approved categories (tap to toggle):</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: space.sm }}>
                {selected?.categories.map(cat => {
                  const on = !!approvedCategories?.includes(cat);
                  return (
                    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} key={cat}
                      style={[modal.catChip, on && modal.catChipOn]}
                      onPress={() => setApprovedCategories((prev = []) =>
                        on ? prev.filter(c => c !== cat) : [...prev, cat]
                      )}>
                      <Text style={[modal.catChipText, on && modal.catChipTextOn]}>{cat}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}

          <DraftInput saved=""
            style={modal.input}
            placeholder="Review notes (optional)" accessibilityLabel="Review notes (optional)"
            placeholderTextColor={color.mute}
            value={notes}
            onChangeText={setNotes}
            multiline
            numberOfLines={3}
          />
          <View style={modal.actions}>
            <DraftDismiss accessibilityRole="button" style={[modal.btn, modal.cancel]} onPress={() => setActionTarget(null)}>
              <Text style={modal.cancelText}>Cancel</Text>
            </DraftDismiss>
            <Pressable accessibilityRole="button" accessibilityLabel="Confirm" accessibilityState={{ busy: saving }} style={[modal.btn, modal.confirm]} onPress={confirmAction} disabled={saving}>
              {saving ? <ActivityIndicator color={color.onInk} size="small" /> : <Text style={modal.confirmText}>Confirm</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </KeyboardSafeScrollView></Modal>
  ) : null;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/admin')} style={({ pressed }) => pressed && { opacity: 0.6 }}
          hitSlop={11}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <View>
          <Text style={styles.stamp}>ADMIN</Text>
          <Text style={styles.title}>Applications Queue</Text>
        </View>
        <Text style={styles.count}>{total}</Text>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabsInner}>
        {TABS.map((tb) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === tb.key }} key={tb.key} style={[styles.tab, tab === tb.key && styles.tabActive]}
            onPress={() => setTab(tb.key)}>
            <Text style={[styles.tabText, tab === tb.key && styles.tabTextActive]}>{tb.label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={color.signal} /></View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={({ item }) => (
            <ApplicationRow item={item}
              onAction={initiateAction}
              onView={setSelected}
            />
          )}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.signal} />}
          onEndReached={() => { if (items.length < total) load(page + 1, true); }}
          onEndReachedThreshold={0.3}
          contentContainerStyle={styles.list}
          ListHeaderComponent={<StaleNote show={failed && items.length > 0} onRetry={() => { void onRefresh(); }} />}
          ListEmptyComponent={failed ? <TravelErrorState title="Couldn't load the applications" onRetry={() => { void onRefresh(); }} /> : <Text style={styles.empty}>No {tab.replace('_', ' ')} applications.</Text>}
        />
      )}

      {selected ? null : decisionForm}

      {/* Detail modal */}
      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <View style={modal.overlay}>
          <View style={[modal.sheet, { maxHeight: '80%' }]}>
            <Text style={modal.title}>Application Detail</Text>
            {selected && (
              <ScrollView showsVerticalScrollIndicator={false}>
                <Text style={detail.label}>USER ID</Text>
                <Text style={detail.value}>{selected.userId}</Text>
                <Text style={detail.label}>CITY</Text>
                <Text style={detail.value}>{selected.city}{selected.country ? `, ${selected.country}` : ''}</Text>
                <Text style={detail.label}>CATEGORIES</Text>
                <Text style={detail.value}>{selected.categories.join(', ') || '—'}</Text>
                <Text style={detail.label}>LANGUAGES</Text>
                <Text style={detail.value}>{selected.languages.join(', ') || '—'}</Text>
                <Text style={detail.label}>MOTIVATION</Text>
                <Text style={detail.value}>{selected.motivation || '—'}</Text>
                <Text style={detail.label}>DISPLAY NAME</Text>
                <Text style={detail.value}>{selected.displayName || '—'}</Text>
                <Text style={detail.label}>BIO</Text>
                <Text style={detail.value}>{selected.bio || '—'}</Text>
                <Text style={detail.label}>HOURLY RATE</Text>
                <Text style={detail.value}>{selected.hourlyRateUsd != null ? `${dollarsText(selected.hourlyRateUsd)}/hr` : '—'}</Text>
                <Text style={detail.label}>AVAILABILITY</Text>
                <Text style={detail.value}>{formatAvailability(selected.availability)}</Text>
                <Text style={detail.label}>MEETUP ZONES</Text>
                <Text style={detail.value}>{(selected.zones ?? []).join(', ') || '—'}</Text>
                {applicantAge(selected) && (<>
                  <Text style={detail.label}>AGE</Text>
                  <Text style={detail.value}>{applicantAge(selected)?.text}</Text>
                </>)}
                <Text style={detail.label}>POLICY ACCEPTED</Text>
                <Text style={[detail.value, { color: selected.policyAccepted ? '#10B981' : '#EF4444' }]}>
                  {selected.policyAccepted ? '✓ Yes' : '✗ No'}
                </Text>
                <Text style={detail.label}>PHOTO VERIFIED</Text>
                <Text style={[detail.value, { color: (selected as any).photoVerified ? '#10B981' : color.mute }]}>
                  {(selected as any).photoVerified ? '✓ Verified' : 'Not submitted'}
                </Text>
                <Text style={detail.label}>STATUS</Text>
                <Text style={detail.value}>{selected.status}</Text>
                {selected.reviewNotes && (<>
                  <Text style={detail.label}>REVIEW NOTES</Text>
                  <Text style={detail.value}>{selected.reviewNotes}</Text>
                </>)}
                <Text style={detail.label}>SUBMITTED</Text>
                <Text style={detail.value}>{new Date(selected.createdAt).toLocaleString()}</Text>
                {/* All of them rest while one is on its way: this sheet closes with the answer, and closing it under a form that is just coming up leaves an iPhone without touches. */}
                <View style={detail.actions}>
                  <Pressable accessibilityRole="button" style={[detail.btn, { backgroundColor: '#EF444420' }]}
                    onPress={async () => {
                      setSuspending(true);
                      const res = await suspendApplication(selected.id);
                      setSuspending(false);
                      if (!res.ok) Alert.alert(...changeNotice(res, 'Error', 'Failed to update'));
                      if (!res.ok && !noReply(res)) return;
                      setSelected(null);
                      load(1);
                    }} disabled={suspending || saving}>
                    <X size={14} color='#EF4444' />
                    <Text style={[detail.btnText, { color: '#EF4444' }]}>Suspend</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" style={[detail.btn, { backgroundColor: '#10B98120' }]}
                    onPress={() => initiateAction(selected.id, 'approved')} disabled={suspending || saving}>
                    <Check size={14} color='#10B981' />
                    <Text style={[detail.btnText, { color: '#10B981' }]}>Approve</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" style={[detail.btn, { backgroundColor: '#EF444420' }]}
                    onPress={() => initiateAction(selected.id, 'rejected')} disabled={suspending || saving}>
                    <X size={14} color='#EF4444' />
                    <Text style={[detail.btnText, { color: '#EF4444' }]}>Reject</Text>
                  </Pressable>
                </View>
              </ScrollView>
            )}
            <Pressable accessibilityRole="button" style={[modal.cancel, modal.close]} onPress={() => setSelected(null)}>
              <Text style={modal.cancelText}>Close</Text>
            </Pressable>
          </View>
        </View>
        {selected && decisionForm}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderColor: color.haze,
  },
  stamp: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 2 },
  title: { ...t.heading, color: color.ink },
  count: { ...t.stamp, color: color.mute, marginLeft: 'auto' },
  tabs: { flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderColor: color.haze },
  tabsInner: { paddingHorizontal: space.lg, gap: space.sm, paddingVertical: space.sm },
  tab: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  tabActive: { backgroundColor: color.ink, borderColor: color.ink },
  tabText: { ...t.small, fontWeight: '700', color: color.mute },
  tabTextActive: { color: color.onInk },
  list: { padding: space.lg, gap: space.md, paddingBottom: 48 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { ...t.body, color: color.mute, textAlign: 'center', paddingVertical: space.xxl },
});

const row = StyleSheet.create({
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: 6 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badge: { borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  date: { ...t.small, color: color.mute, marginLeft: 'auto' },
  city: { ...t.bodyStrong, color: color.ink },
  userId: { ...t.small, color: color.mute },
  cats: { ...t.small, color: color.deep },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: 4, flexWrap: 'wrap' },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.sm },
  btnText: { ...t.small, fontWeight: '700' },
});

const modal = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'flex-end', padding: space.lg },
  sheet: { width: '100%', backgroundColor: color.paperRaised, borderRadius: radius.lg, padding: space.xl, gap: space.md },
  title: { ...t.heading, color: color.ink },
  label: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 1.5 },
  input: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.md, ...t.body, color: color.ink, minHeight: 72 },
  actions: { flexDirection: 'row', gap: space.md },
  btn: { flex: 1, padding: space.md, borderRadius: radius.md, alignItems: 'center' },
  cancel: { backgroundColor: color.haze }, close: { padding: space.md, borderRadius: radius.md, alignItems: 'center', marginTop: space.lg },
  confirm: { backgroundColor: color.ink },
  cancelText: { ...t.bodyStrong, color: color.mute },
  confirmText: { ...t.bodyStrong, color: color.onInk },
  catChip: {
    paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.sm,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.haze,
  },
  catChipOn: { borderColor: '#10B981', backgroundColor: '#10B98120' },
  catChipText: { ...t.small, color: color.mute },
  catChipTextOn: { color: '#10B981', fontWeight: '700' },
});

const detail = StyleSheet.create({
  label: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 1.5, marginTop: space.md },
  value: { ...t.body, color: color.ink },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.lg, flexWrap: 'wrap' },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.sm },
  btnText: { ...t.small, fontWeight: '700' },
});
