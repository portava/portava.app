import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Text } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { useSession } from '../../src/context/SessionContext.tsx';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { Check, RefreshCw, X } from 'lucide-react-native';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts.tsx';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminField, AdminLoading, AdminNotice, AdminPanel, AdminRecord, StatusWord, adminLook,
} from '../../src/components/admin/AdminKit.tsx';
import { decidePendingTrailReview, getPendingTrailReviews, type PendingTrailReview, type TrailReviewCursor } from '../../src/services/trailReviewsAdmin.ts'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

export default function TrailReviewsScreen() {
  const pending = useRequireAdmin();
  const { isAuthed, role } = useSession();
  const epoch = useInputAccountEpoch();
  const focused = useIsFocused();
  return <ConsolePage title="Trail review" subtitle="Review new Trails before they appear in Discovery">
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' && focused ? <ReviewQueue key={epoch} /> : null}
  </ConsolePage>;
}

function ReviewQueue() {
  const [rows, setRows] = useState<PendingTrailReview[]>([]);
  const [next, setNext] = useState<TrailReviewCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ trail: PendingTrailReview; decision: 'approve' | 'reject' } | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const list = useRef<FlatList<PendingTrailReview>>(null);
  function select(trail: PendingTrailReview, decision: 'approve' | 'reject') {
    if (busy.current) return;
    setSelected({ trail, decision }); setReason(''); setError(null);
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }

  async function load(after: TrailReviewCursor | null = null) {
    if (busy.current) return;
    read.current?.abort();
    const controller = new AbortController(); read.current = controller;
    setLoading(true); setError(null);
    try {
      const result = await getPendingTrailReviews(controller.signal, after);
      if (!alive.current || read.current !== controller || controller.signal.aborted) return;
      setRows(previous => after ? [...new Map([...previous, ...result.trails].map(row => [row.id, row])).values()] : result.trails);
      setNext(result.next);
    } catch (err) {
      if (alive.current && read.current === controller && !controller.signal.aborted) setError(staffErrorCopy(err, 'The queue could not be loaded.'));
    } finally { if (alive.current && read.current === controller) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true; void load();
    return () => { alive.current = false; read.current?.abort(); write.current?.abort(); };
  }, []);

  async function confirm() {
    if (!selected || busy.current) return;
    const intent = selected;
    if (intent.decision === 'reject' && !reason.trim()) { setError('Enter a reason to explain the rejection to its creator.'); return; }
    busy.current = true; setSaving(true); setError(null); setNotice(null);
    read.current?.abort(); read.current = null; setLoading(false);
    const controller = new AbortController(); write.current = controller;
    try {
      await decidePendingTrailReview(intent.trail.id, intent.decision, reason, controller.signal);
      if (!alive.current || controller.signal.aborted) return;
      setRows(previous => previous.filter(row => row.id !== intent.trail.id));
      setSelected(null); setReason('');
      setNotice(intent.decision === 'approve' ? 'Trail approved.' : 'Trail rejected. Its creator can see your reason.');
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setError(staffErrorCopy(err, 'The decision could not be confirmed.'));
    } finally { if (alive.current) { busy.current = false; setSaving(false); } }
  }

  return <FlatList ref={list} data={rows} keyExtractor={item => item.id} contentContainerStyle={adminLook.list} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    ListHeaderComponentStyle={{ gap: 12 }}
    ListHeaderComponent={<>
      <AdminActions><AdminButton label="Refresh queue" icon={RefreshCw} disabled={saving || loading} onPress={() => { setSelected(null); setReason(''); void load(); }} /></AdminActions>
      {notice ? <AdminNotice tone="good" polite>{notice}</AdminNotice> : null}
      {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setSelected(null); void load(); } }} /> : null}
      {selected ? <AdminPanel testID="trail-review-confirmation">
        <Text style={adminLook.title}>{selected.decision === 'approve' ? 'Approve' : 'Reject'} “{selected.trail.title}”?</Text>
        <Text style={adminLook.body}>{selected.decision === 'approve' ? 'This Trail will become eligible to appear in Discovery.' : 'The Trail stays private to its creator. Explain what needs to change.'}</Text>
        <AdminField label={selected.decision === 'reject' ? 'Rejection reason' : 'Review note (optional)'}
          placeholder={selected.decision === 'reject' ? 'Reason for rejection' : 'Review note (optional)'} value={reason} onChangeText={setReason}
          multiline maxLength={500} editable={!saving} />
        <AdminActions>
          <AdminButton label={saving ? 'Saving decision…' : 'Confirm decision'} busy={saving} onPress={() => { void confirm(); }} disabled={saving || (selected.decision === 'reject' && !reason.trim())} tone={selected.decision === 'reject' ? 'destroy' : 'primary'} />
          <AdminButton label="Cancel" onPress={() => { setSelected(null); setReason(''); }} disabled={saving} />
        </AdminActions>
      </AdminPanel> : null}
    </>}
    ListEmptyComponent={loading ? null : error ? null : <AdminEmpty inList message="No pending Trails in this page." />}
    ListFooterComponent={loading ? <AdminLoading /> : next ? <AdminActions><AdminButton label="Load more Trails" disabled={saving} onPress={() => { void load(next); }} /></AdminActions> : null}
    renderItem={({ item }) => <AdminRecord title={item.title} status={<StatusWord state={item.lifecycle} />}
      side={<AdminFacts facts={[['Destination', item.destination ?? 'No destination'], ['Sent in', dayOnly(item.createdAt)]]} />}
      decision={<AdminActions>
        <AdminButton label="Approve" accessibilityLabel={`Approve ${item.title}`} icon={Check} disabled={saving} onPress={() => select(item, 'approve')} tone="primary" />
        <AdminButton label="Reject" accessibilityLabel={`Reject ${item.title}`} icon={X} disabled={saving} onPress={() => select(item, 'reject')} tone="danger" />
      </AdminActions>}>
      {item.description ? <Text style={adminLook.body}>{item.description}</Text> : null}
    </AdminRecord>} />;
}
