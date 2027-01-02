/**
 * Admin — Stamp Studio reconciler run history.
 * Lists recent catalog-reconciler runs newest-first with per-run counts
 * (resolved / flagged / skipped / enqueued / combos). Runs that ended with a
 * fatal error carry a red badge and show the error message, so "did it run
 * and did it succeed?" is answerable without hitting the API by hand.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { History, Play } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminLoading, AdminPage, AdminRow, AdminRowHead, StatusWord, adminLook } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getReconcilerRuns,
  triggerReconcilerRun,
  type ReconcilerRun,
} from '../../../src/services/adminStamps'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

const COUNT_FIELDS: Array<{ key: keyof ReconcilerRun; label: string }> = [
  { key: 'resolved', label: 'Resolved' },
  { key: 'flagged',  label: 'Flagged' },
  { key: 'skipped',  label: 'Skipped' },
  { key: 'enqueued', label: 'Enqueued' },
  { key: 'combos',   label: 'Combos' },
];

const COLUMNS = COUNT_FIELDS.map(({ label }) => ({ label, share: 0.6, end: true }));

export default function ReconcilerRunsScreen() {
  useRequireAdmin();

  const [runs, setRuns]             = useState<ReconcilerRun[]>([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError]   = useState<string | null>(null);
  const [running, setRunning]       = useState(false);

  const load = useCallback(async () => {
    const res = await getReconcilerRuns(50);
    if (res.ok) {
      setRuns(res.data.runs ?? []);
      setLoadError(null);
    } else {
      setLoadError(staffErrorCopy((res as any).error, 'Failed to load run history'));
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const startRun = useCallback(async () => {
    setRunning(true);
    const res = await triggerReconcilerRun();
    if (!res.ok) {
      Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to run reconciler'));
    }
    // Refresh the history either way — a failed run may still have logged a row.
    await load();
    setRunning(false);
  }, [load]);

  const onRunNow = useCallback(() => {
    if (running) return;
    Alert.alert(
      'Run reconciler now?',
      'This resolves all unlinked stamps against the catalog. It is idempotent and safe to re-run, but may take a moment.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Run now', onPress: () => { startRun(); } },
      ],
    );
  }, [running, startRun]);

  const renderRun = ({ item }: { item: ReconcilerRun }) => {
    const failed = !!item.fatalError;
    return (
      <AdminRow testID={`run-row-${item.id ?? 'unknown'}`}
        title={item.ranAt ? dayTime(item.ranAt) : 'Unknown time'}
        status={failed ? <StatusWord tone="bad" label="Fatal error" testID="run-fatal-badge" /> : item.parseError ? <StatusWord tone="wait" label="Unparsed summary" /> : <StatusWord tone="good" label="Finished" />}
        sub={failed && item.parseError ? <StatusWord tone="wait" label="Unparsed summary" /> : undefined}
        cells={COUNT_FIELDS.map(({ key }, i) => ({ ...COLUMNS[i]!, value: Number(item[key] ?? 0) }))}
      >
        {item.fatalError ? (
          <Text style={adminLook.error} numberOfLines={3}>{item.fatalError}</Text>
        ) : null}
      </AdminRow>
    );
  };

  return (
    <AdminPage title="Reconciler runs" subtitle={loading || (loadError && !runs.length) ? undefined : runs.length === 1 ? '1 run' : `${runs.length} runs`} onBack={() => returnToPreviousScreen('/admin/stamps')}
      top={<AdminActions>
        <AdminButton large tone="main" icon={Play} label={running ? 'Running…' : 'Run now'} busy={running} testID="run-now-btn" onPress={onRunNow} disabled={running} />
      </AdminActions>}
    >
      {loading ? <AdminLoading label="Loading the runs" /> : (
        <FlatList
          testID="reconciler-runs-list"
          data={runs}
          keyExtractor={(item, index) => item.id ?? `run-${index}`}
          renderItem={renderRun}
          contentContainerStyle={adminLook.table}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          ListHeaderComponent={runs.length > 0 ? <AdminRowHead title="Run" cells={COLUMNS} status="Result" /> : null}
          ListEmptyComponent={loadError
            ? <AdminError inList message={loadError} onRetry={() => { void load(); }} />
            : <AdminEmpty inList icon={History} message="No reconciler runs recorded yet" />}
        />
      )}
    </AdminPage>
  );
}
