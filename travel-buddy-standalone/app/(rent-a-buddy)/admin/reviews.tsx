/**
 * Rent a Buddy — Admin review moderation (testing mode, lane tm-rab, PLAT-F49).
 *
 * Every buddy review is written `pending_moderation` and only becomes public
 * when an admin approves it (docs/rent-buddy-product.md "Moderation"), but the
 * moderation routes had no screen, so no review could ever reach a profile
 * from the app. This is that queue: list by moderation status, approve (the
 * server recalculates the buddy's rating) or reject with a reason.
 *
 * A failed read is an error with retry, never an empty queue (the server now
 * answers 5xx on a failed read); a failed approve/reject is reported, never
 * shown as done (the server now checks its write).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Check, EyeOff, Globe, Star, X } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminFacts, AdminField, AdminNotice, AdminRecord, StatusWord, adminLook } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import {
  listAdminReviews, approveReview, rejectReview, holdServiceReview,
  type AdminReview, type ReviewModerationStatus,
} from '../../../src/services/rentABuddyAdmin';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { RabAdminScaffold, RabAdminStale, adminListState } from '../../../src/components/rentabuddy/RabAdminScaffold'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

const TABS: ReadonlyArray<{ key: ReviewModerationStatus; label: string }> = [
  { key: 'pending_moderation', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
];

const REJECT_REASONS = ['Spam or fake', 'Abusive or hateful', 'Off-platform payment or contact details', 'Not about this booking'];

export default function AdminReviews() {
  useRequireAdmin();
  const [tab, setTab] = useState<ReviewModerationStatus>('pending_moderation');
  const [rows, setRows] = useState<AdminReview[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [holdReasons, setHoldReasons] = useState<Record<string,string>>({});
  const [acting, setActing] = useState<string | null>(null);
  const lock = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await listAdminReviews(tab);
    if (!silent) setLoading(false);
    const kept = silent && !res.ok && res.temporary === true; // the rows on screen stay
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(res.error); return; }
    setRows(res.data.reviews);
    setTotal(res.data.total);
  }, [tab]);

  useEffect(() => { void load(); }, [load]);

  const act = useCallback(async (id: string, call: () => Promise<{ ok: boolean; error?: string; conflict?: true }>, done: string) => {
    if (lock.current) return;
    lock.current = true;
    setActing(id);
    try {
      const r = await call();
      if (!r.ok) {
        if (noReply(r) || r.conflict) await load(true); // it may have been saved, or a colleague was first: the list shows what the server holds
        Alert.alert(...changeNotice(r, "That didn't save", 'Please try again.'));
        return;
      }
      Alert.alert(done);
      await load(true);
    } finally {
      lock.current = false;
      setActing(null);
    }
  }, [load]);

  const state = adminListState({
    loading, error, count: rows.length, onRetry: () => { void load(); },
    loadingLabel: 'Loading reviews…',
    emptyTitle: tab === 'pending_moderation' ? 'Nothing waiting for moderation' : 'No reviews here',
    emptySub: tab === 'pending_moderation' ? 'New buddy reviews appear here until an admin approves or rejects them.' : 'Reviews move here once moderated.',
  });

  return (
    <RabAdminScaffold
      title="Review moderation"
      subtitle={!loading && !error ? `${total} ${tab === 'pending_moderation' ? 'waiting' : 'in this list'}` : undefined}
      tabs={TABS}
      activeTab={tab}
      onTab={(k) => setTab(k as ReviewModerationStatus)}
    >
      <RabAdminStale inPage show={stale} onRetry={() => { void load(true); }} />
      {state ?? (
        <FlatList keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
          data={rows}
          keyExtractor={(r) => r.id}
          contentContainerStyle={adminLook.list}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }} />}
          renderItem={({ item }) => (
            <AdminRecord
              testID={`review-${item.id}`}
              title={<View style={look.title}>
                <Star size={20} color={brand.orange} fill={brand.orange} />
                <Text accessibilityRole="header" style={[adminLook.title, look.words]}>{item.rating} / 5 · {item.role === 'traveler' ? 'Traveler reviewing buddy' : 'Buddy reviewing traveler'}</Text>
              </View>}
              status={tab === 'pending_moderation' ? null : <StatusWord tone={item.is_public ? 'good' : 'off'} icon={item.is_public ? Globe : EyeOff} label={item.is_public ? 'Public' : 'Hidden'} />}
              meta={`Booking ${item.booking_id.slice(0, 8)} · ${dayTime(item.created_at)}`}
              side={<AdminFacts facts={([['Safety', item.safety_score], ['Communication', item.communication_score], ['Punctuality', item.punctuality_score]] as const).map(([name, score]) => [name, score ?? 'Not given'] as const)} />}
              actions={tab === 'pending_moderation' ? (
                <AdminActions>
                  <AdminButton tone="primary" icon={Check} label="Approve" busy={acting === item.id}
                    disabled={acting !== null}
                    testID={`review-approve-${item.id}`}
                    onPress={() => { void act(item.id, () => approveReview(item.id, item.moderation_status), 'Moderation approved. The disclosure policy controls publication.'); }} />
                  <AdminButton tone="danger" icon={X} label="Reject"
                    disabled={acting !== null}
                    testID={`review-reject-${item.id}`}
                    onPress={() => Alert.alert('Reject this review?', 'Pick the reason. It is kept in the admin log.', [
                      ...REJECT_REASONS.map((reason) => ({
                        text: reason,
                        onPress: () => { void act(item.id, () => rejectReview(item.id, reason, item.moderation_status), 'Rejected. The review stays hidden.'); },
                      })),
                      { text: 'Cancel', style: 'cancel' as const },
                    ])} />
                </AdminActions>
              ) : null}
            >
              {item.body ? <Text style={adminLook.body}>{item.body}</Text> : <Text style={adminLook.meta}>(No written review)</Text>}
              {(item.private_notes ?? []).map((n) => <AdminNotice key={n.created_at} tone="warn" icon={EyeOff}><Text style={adminLook.strong}>Private note, only for administrators: “{n.note}”</Text></AdminNotice>)}
              {item.about_you ? <Text style={adminLook.meta}>This review is about you. If it has a private note, only other administrators see it.</Text> : null}
              {item.releasePolicy?.version === 'rab-review-v1.0' && item.moderation_status !== 'rejected' && <>
                <AdminField label="Eligibility investigation" accessibilityLabel="Reason for eligibility investigation" placeholder="Evidence or case reference"
                  maxLength={2000} value={holdReasons[item.id] ?? ''} onChangeText={value => setHoldReasons(prev => ({...prev,[item.id]: value}))} />
                <AdminActions>
                  {(['attendance','delivered_segment','eligibility'] as const).map(basis => (
                    <AdminButton key={basis} label={'Investigate ' + basis.replace(/_/g, ' ')}
                      disabled={acting !== null || !holdReasons[item.id]?.trim()}
                      onPress={() => void act(item.id, () => holdServiceReview(item.id,basis,holdReasons[item.id]!.trim()), 'Eligibility hold recorded.')} />
                  ))}
                </AdminActions>
              </>}
            </AdminRecord>
          )}
        />
      )}
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  title: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  words: { flexShrink: 1 },
});
