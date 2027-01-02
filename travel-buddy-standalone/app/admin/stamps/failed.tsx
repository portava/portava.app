/**
 * Admin — Stamp Studio failed generation jobs.
 * Lists queue jobs stuck in retryable_failed or permanently_failed (jobs that
 * exhausted their auto-requeue rounds) and lets an admin re-queue them
 * (resets status → queued, attempts → 0, auto-requeue counter → 0).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Eraser, ImageOff, RefreshCw } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminLoading, AdminNotice, AdminPage, AdminRecord, StatusWord, adminLook, inWords } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { ListNotRefreshed } from '../../../src/components/ui/ListNotRefreshed';
import { staffErrorCopy } from '../../../src/lib/errorCopy';
import {
  getAdminStampQueue,
  requeueFailedJob,
  clearCleanupError,
  type GenerationQueueJob,
} from '../../../src/services/adminStamps'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

export default function FailedJobsScreen() {
  useRequireAdmin();

  const [jobs, setJobs]             = useState<GenerationQueueJob[]>([]);
  const [loading, setLoading]       = useState(true);
  const [failed, setFailed]         = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId]         = useState<string | null>(null);
  const [clearingId, setClearingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await getAdminStampQueue({ status: 'retryable_failed,permanently_failed', limit: 100 });
    if (res.ok) setJobs(res.data.jobs ?? []);
    setFailed(!res.ok);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const onMarkCleaned = useCallback((job: GenerationQueueJob) => {
    const name = job.universal_stamp_catalog?.display_name ?? job.catalog_id;
    Alert.alert(
      'Mark files as cleaned?',
      `Confirm you have manually removed the orphaned files for "${name}" from the stamp-artwork bucket. The warning badge will be dismissed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark cleaned',
          onPress: async () => {
            setClearingId(job.id);
            const res = await clearCleanupError(job.id);
            setClearingId(null);
            if (res.ok) {
              setJobs((prev) =>
                prev.map((j) =>
                  j.id === job.id
                    ? { ...j, cleanup_error: null, cleanup_error_paths: null }
                    : j
                )
              );
            } else {
              Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to clear cleanup error'));
            }
          },
        },
      ],
    );
  }, []);

  const onRequeue = useCallback((job: GenerationQueueJob) => {
    const name = job.universal_stamp_catalog?.display_name ?? job.catalog_id;
    Alert.alert(
      'Re-queue job?',
      `Artwork generation for "${name}" will be retried from scratch (attempts reset to 0).`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Re-queue',
          onPress: async () => {
            setBusyId(job.id);
            const res = await requeueFailedJob(job.id);
            setBusyId(null);
            if (res.ok) {
              setJobs((prev) => prev.filter((j) => j.id !== job.id));
            } else {
              Alert.alert('There was a problem', staffErrorCopy((res as any).error, 'Failed to re-queue job'));
            }
          },
        },
      ],
    );
  }, []);

  const renderJob = ({ item }: { item: GenerationQueueJob }) => {
    const cat = item.universal_stamp_catalog;
    const isPermanent = item.status === 'permanently_failed';
    return (
      <AdminRecord
        title={cat?.display_name ?? item.catalog_id}
        status={isPermanent ? <StatusWord tone="bad" icon={ImageOff} label="Permanently failed" /> : <StatusWord tone="wait" label="Can be tried again" />}
        meta={cat ? `${inWords(String(cat.stamp_type))} · ${cat.country_code}` : undefined}
        side={<AdminFacts facts={[
          ['Attempts', `${item.attempts} of ${item.max_attempts}`],
          ['Failed', dayTime(item.updated_at)],
        ]} />}
        actions={<AdminActions>
          <AdminButton tone="primary" icon={RefreshCw} label={busyId === item.id ? 'Re-queueing…' : 'Re-queue'} accessibilityLabel="Re-queue" busy={busyId === item.id} onPress={() => onRequeue(item)} disabled={busyId === item.id} />
          {item.cleanup_error ? (
            <AdminButton icon={Eraser} label={clearingId === item.id ? 'Saving…' : 'Mark cleaned'} accessibilityLabel="Mark cleaned" busy={clearingId === item.id} onPress={() => onMarkCleaned(item)} disabled={clearingId === item.id} />
          ) : null}
        </AdminActions>}
      >
        {item.last_error ? (
          <Text style={adminLook.error} numberOfLines={2}>{item.last_error}</Text>
        ) : null}
        {item.cleanup_error ? (
          <AdminNotice tone="warn" alert testID="row-cleanup-badge" title={item.cleanup_error_paths && item.cleanup_error_paths.length > 0
            ? `${item.cleanup_error_paths.length} orphaned ${item.cleanup_error_paths.length !== 1 ? 'files need' : 'file needs'} manual removal`
            : 'Orphaned storage files need manual removal'}
          >
            {item.cleanup_error_paths && item.cleanup_error_paths.length > 0 ? (
              <Text style={adminLook.code} numberOfLines={3} selectable>
                {item.cleanup_error_paths.join('\n')}
              </Text>
            ) : null}
            <Text style={adminLook.meta} numberOfLines={2}>{item.cleanup_error}</Text>
          </AdminNotice>
        ) : null}
      </AdminRecord>
    );
  };

  return (
    <AdminPage title="Failed generation jobs" subtitle={loading || (failed && !jobs.length) ? undefined : `${jobs.length} in this list`} onBack={() => returnToPreviousScreen('/admin/stamps')}>
      {loading ? <AdminLoading label="Loading the failed jobs" /> : (
        <FlatList
          testID="failed-jobs-list"
          data={jobs}
          keyExtractor={(item) => item.id}
          renderItem={renderJob}
          contentContainerStyle={adminLook.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          ListHeaderComponent={failed && jobs.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
          ListEmptyComponent={failed
            ? <AdminError inList message="The failed jobs could not be loaded." onRetry={() => { void load(); }} retryLabel="Retry" />
            : <AdminEmpty inList message="No failed generation jobs" />}
        />
      )}
    </AdminPage>
  );
}
