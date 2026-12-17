/**
 * Admin — Account deletions.
 *
 * Settings lets a person schedule their account for deletion and shows the
 * date, but in production nothing ran on that date: the scheduled worker is
 * behind `account_deletion_worker_enabled`, which is OFF, and the manual admin
 * route (POST /admin/deletion-requests/:id/execute) had no screen.
 *
 * PRODUCT CALL (2026-11-04): deletions must actually happen (the privacy
 * policy promises it, and the App Store requires it), so the worker gets
 * switched on. Migration 2073 asks for one real request to be run through the
 * admin route first, with every step coming back ok. This screen is that step:
 * it lists pending requests, runs one by hand, and shows every step of the
 * cascade. The worker shares the cascade (AccountDeletionService), so a clean
 * run here is what makes switching the flag safe.
 *
 * Admin-only on the server (requireAdmin); useRequireAdmin only keeps a
 * non-admin from landing here.
 */
import React, { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useSession } from '../../src/context/SessionContext';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import {
  executeDeletionRequest,
  listDeletionRequests,
  type DeletionOutcome,
  type DeletionRequest,
} from '../../src/services/adminConsole';
import {
  AdminButton,
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminLoading,
  adminStyles as a,
} from '../../src/components/admin/AdminConsoleParts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: DeletionRequest[] };

function day(iso: string | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleDateString();
}

export default function AdminDeletionRequestsScreen() {
  const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <ActivityIndicator accessibilityLabel="Checking admin access" />;
  if (!isAuthed || role !== 'admin') return null;
  const operator = captureMessagingOwnerRequest();
  if (!operator || operator.ownerId !== userId) return <AdminHeader title="Reopen the deletion queue" />;
  return <DeletionQueue key={scope} operator={operator} />;
}

function DeletionQueue({ operator }: { operator: MessagingOwnerRequest }) {
  const insets = useSafeAreaInsets();
  const workerOn = useFeatureFlags().isEnabled('account_deletion_worker_enabled');
  const owner = useRef(operator).current;
  const active = useRef(false);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [data, setData] = useState<Load>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<DeletionOutcome | null>(null);

  React.useLayoutEffect(() => () => { active.current = false; revision.current++; }, []);
  const current = useCallback((version: number) =>
    active.current && owner.isCurrent() && revision.current === version, [owner]);

  const load = useCallback(async (message = '', refresh = false) => {
    if (!active.current || !owner.isCurrent() || submitting.current) return;
    const version = ++revision.current;
    setNotice(message);
    setResult(null);
    setRefreshing(refresh);
    setData({ state: 'loading' });
    const r = await listDeletionRequests({ owner, isCurrent: () => current(version) });
    if (!current(version)) return;
    setRefreshing(false);
    setData(r.ok ? { state: 'ready', rows: r.data } : { state: 'error', message: r.error });
  }, [owner, current]);

  usePrivateFocusEffect(useCallback(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
      revision.current++;
      setData({ state: 'loading' });
      setResult(null);
      setNotice('');
    };
  }, [load]));

  async function run(row: DeletionRequest, reviewed: number) {
    if (!current(reviewed) || submitting.current) return;
    const version = ++revision.current;
    submitting.current = true;
    setBusy(true);
    setNotice('');
    setResult(null);
    const r = await executeDeletionRequest(row, { owner, isCurrent: () => current(version) });
    submitting.current = false;
    setBusy(false);
    if (!current(version)) {
      if (active.current && owner.isCurrent()) void load('Deletion unconfirmed. Review the refreshed queue.');
      return;
    }
    if (!r.ok) {
      if (r.denied) {
        setData({ state: 'error', message: 'Admin access could not be verified.' });
        return;
      }
      // Reconcile the pending list without replaying an irreversible POST.
      void load(`Deletion unconfirmed. ${r.error}`);
      return;
    }
    setResult(r.data);
    setData(d => d.state === 'ready' ? { state: 'ready', rows: d.rows.filter(x => x !== row) } : d);
  }

  // The native prompt can outlive a refresh, role change or sign-in.
  const reviewed = revision.current;
  function confirmRun(row: DeletionRequest) {
    if (!current(reviewed) || submitting.current) return;
    Alert.alert(
      'Delete this account now?',
      `Request from ${day(row.requested_at)}, due ${day(row.scheduled_at)}. This permanently deletes the account, its posts and media, and the sign-in. It cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete now', style: 'destructive', onPress: () => void run(row, reviewed) },
      ],
    );
  }

  const now = Date.now();

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Account deletions" subtitle="Pending requests; run one by hand and see every step" />
      <ScrollView testID="deletions-list" contentContainerStyle={a.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load('', true)} />}>
        <View style={a.card} testID="deletion-worker-state">
          <Text style={a.meta}>
            {workerOn
              ? 'Automatic deletion is ON: the worker runs due requests on its own (it polls every 15 minutes while the server is up).'
              : 'Automatic deletion is OFF: nothing runs on a scheduled date until account_deletion_worker_enabled is switched on.'}
          </Text>
          {!workerOn && (
            <Text style={a.meta}>
              Run one request here first. When every step comes back ok, turn the flag on in Feature flags.
            </Text>
          )}
          <View style={a.row}>
            <AdminButton label="Open feature flags" onPress={() => router.push('/admin/feature-flags' as any)} testID="deletion-open-flags" />
          </View>
        </View>

        {busy && <Text style={a.meta} accessibilityLiveRegion="polite">Waiting for deletion confirmation…</Text>}
        {!!notice && <Text style={a.formError} accessibilityRole="alert">{notice}</Text>}
        {result && (
          <View style={a.card} testID="deletion-result">
            <Text style={a.notice} accessibilityLiveRegion="polite">
              {!result.warnings.length && result.steps.every(s => s.ok && !s.error) ? 'Deleted. Every step finished.' : 'Finished with problems. Check the steps below.'}
            </Text>
            {result.steps.map((s, index) => (
              <Text key={`${index}:${s.step}`} style={s.ok ? a.meta : a.formError} testID={`deletion-step-${s.step}`}>
                {s.ok ? '✓' : '✗'} {s.step}{typeof s.count === 'number' ? ` (${s.count})` : ''}{s.error ? `: ${s.error}` : ''}
              </Text>
            ))}
            {result.warnings.map((w, index) => <Text key={index} style={a.formError}>Warning: {w}</Text>)}
          </View>
        )}

        {data.state === 'loading' && <AdminLoading testID="deletions-loading" />}
        {data.state === 'error' && (
          <AdminError message={`Couldn't load deletion requests: ${data.message}`} onRetry={() => void load()} testID="deletions-error" />
        )}
        {data.state === 'ready' && data.rows.length === 0 && (
          <AdminEmpty message="No accounts are waiting to be deleted." testID="deletions-empty" />
        )}
        {data.state === 'ready' && data.rows.map((r) => {
          const due = !!r.scheduled_at && new Date(r.scheduled_at).getTime() <= now;
          return (
            <View key={r.deletion_request_id} style={a.card} testID={`deletion-${r.user_id}`}>
              <Text style={a.mono} selectable>{r.user_id}</Text>
              <Text style={a.meta}>Requested {day(r.requested_at)} · {due ? 'Due now' : `Due ${day(r.scheduled_at)}`}</Text>
              <View style={a.row}>
                <AdminButton label="Delete now" tone="danger" disabled={busy} testID={`deletion-run-${r.user_id}`}
                  onPress={() => confirmRun(r)} />
              </View>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}
