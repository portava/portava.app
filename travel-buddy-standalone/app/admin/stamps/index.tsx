/**
 * Admin — Stamp Studio dashboard.
 * Shows status counts, recent activity, and links to queue + catalog.
 * Requires admin role.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Copy, History, Image as ImageIcon, ImageOff, MapPin, RefreshCw, TriangleAlert } from 'lucide-react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { AdminError, AdminFacts, AdminFigures, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRow, AdminScroll, AdminSection, StatusWord, StatusWords, inWords } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import {
  getAdminStampCatalog,
  getStampWorkerHealth,
  type WorkerHealthWarning,
  type StampWorkerHealth,
} from '../../../src/services/adminStamps';

type StatusCounts = {
  pending_artwork: number;
  review_required: number;
  approved: number;
  rejected: number;
  archived: number;
  retryable_failed: number;
};

export default function StampStudioIndex() {
  useRequireAdmin();

  const [statusCounts, setStatusCounts] = useState<StatusCounts>({
    pending_artwork: 0, review_required: 0, approved: 0, rejected: 0, archived: 0, retryable_failed: 0,
  });
  const [recentEntries, setRecentEntries] = useState<any[]>([]);
  const [catalogRead, setCatalogRead] = useState(false); // until then there are no numbers to show
  const [healthWarnings, setHealthWarnings] = useState<WorkerHealthWarning[]>([]);
  const [workerHealth, setWorkerHealth] = useState<StampWorkerHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const [res, healthRes] = await Promise.all([
      getAdminStampCatalog({ limit: 10 }),
      getStampWorkerHealth(),
    ]);
    if (res.ok) {
      setStatusCounts((res.data as any).statusCounts ?? {});
      setRecentEntries((res.data as any).entries ?? []);
      setCatalogRead(true);
    }
    if (healthRes.ok) {
      setHealthWarnings(healthRes.data.warnings ?? []);
      setWorkerHealth(healthRes.data.health ?? null);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Tick so the relative "X ago" text stays accurate while the screen is open.
  const [, setClockTick] = useState(0);

  // Lightweight re-fetch of worker health only (no spinners).
  const refreshHealth = useCallback(async () => {
    const healthRes = await getStampWorkerHealth();
    if (healthRes.ok) {
      setHealthWarnings(healthRes.data.warnings ?? []);
      setWorkerHealth(healthRes.data.health ?? null);
    }
  }, []);
  const refreshHealthRef = useRef(refreshHealth);
  refreshHealthRef.current = refreshHealth;

  // Lightweight re-fetch of catalog status counts + recent entries (no spinners).
  const refreshCatalog = useCallback(async () => {
    const res = await getAdminStampCatalog({ limit: 10 });
    if (res.ok) {
      setStatusCounts((res.data as any).statusCounts ?? {});
      setRecentEntries((res.data as any).entries ?? []);
      setCatalogRead(true);
    }
  }, []);
  const refreshCatalogRef = useRef(refreshCatalog);
  refreshCatalogRef.current = refreshCatalog;

  const firstFocusRef = useRef(true);

  // Poll worker health and catalog while the screen is focused; stop when unfocused.
  useFocusEffect(
    useCallback(() => {
      // Refresh right away when returning to the screen so stale data doesn't linger.
      if (!firstFocusRef.current) {
        refreshHealthRef.current();
        refreshCatalogRef.current();
      }
      firstFocusRef.current = false;
      const healthPollId  = setInterval(() => { refreshHealthRef.current(); },  45_000);
      const catalogPollId = setInterval(() => { refreshCatalogRef.current(); }, 60_000);
      const tickId        = setInterval(() => { setClockTick((n) => n + 1); },  30_000);
      return () => {
        clearInterval(healthPollId);
        clearInterval(catalogPollId);
        clearInterval(tickId);
      };
    }, []),
  );

  const onRefresh = useCallback(() => { setRefreshing(true); load(); }, [load]);

  const STATUS_TILES = [
    { label: 'Needs review',    key: 'review_required' },
    { label: 'Pending artwork', key: 'pending_artwork' },
    { label: 'Approved',        key: 'approved' },
    { label: 'Rejected',        key: 'rejected' },
  ] as const;
  const LINKS = [
    { label: 'Browse full catalog queue', to: '/admin/stamps/queue', icon: ImageIcon },
    { label: `Review pending artwork${catalogRead ? ` (${statusCounts.review_required ?? 0})` : ''}`, to: '/admin/stamps/queue?status=review_required', icon: TriangleAlert },
    { label: `Failed generation jobs${catalogRead ? ` (${statusCounts.retryable_failed ?? 0})` : ''}`, to: '/admin/stamps/failed', icon: ImageOff },
    { label: 'Reconciler run history', to: '/admin/stamps/reconciler-runs', icon: History },
    { label: 'Duplicate entries', to: '/admin/stamps/duplicates', icon: Copy },
    { label: 'Geocode cache', to: '/admin/geocode-cache', icon: MapPin },
  ];
  const running = workerHealth && workerHealth.worker_running && workerHealth.worker_enabled;

  return (
    <AdminPage title="Stamp studio" onBack={() => returnToPreviousScreen('/profile/edit/connected')}>
      {loading ? <AdminLoading label="Loading the stamp studio" /> : (
        <AdminScroll
          testID="stamp-studio-scroll"
          refreshControl={<RefreshControl testID="stamp-studio-refresh" refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
        >
          {/* Worker health warnings */}
          {healthWarnings.map((w) => (
            <AdminNotice key={w.key} tone="stop" icon={TriangleAlert} alert testID={`health-warning-${w.key}`} title={w.key === 'stuck_jobs' ? 'Stuck generation jobs' : 'Backlog growing'}>{warningSummary(w)}</AdminNotice>
          ))}

          {/* Status tiles */}
          <AdminSection title="Catalog status" style={{ marginTop: 0 }}>
            {catalogRead ? null : <AdminError message="The catalog could not be loaded, so its numbers are missing." onRetry={() => { void load(); }} />}
            <AdminFigures figures={STATUS_TILES.map(({ label, key }) => ({
              label, value: catalogRead ? statusCounts[key] ?? 0 : '?', note: catalogRead ? undefined : 'Not known',
              onPress: () => router.push(`/admin/stamps/queue?status=${key}` as any),
            }))} />
          </AdminSection>

          {/* Worker health strip */}
          {workerHealth && (
            <AdminPanel>
              <AdminFacts columns facts={[
                ['Worker', <StatusWord key="worker" tone={running ? 'good' : 'bad'} label={running ? 'Worker running' : workerHealth.worker_enabled ? 'Worker stopped' : 'Worker disabled'} />],
                ['Last artwork', workerHealth.last_success_at ? timeAgo(workerHealth.last_success_at) : 'No artwork generated yet'],
                ['Queued', workerHealth.queue_depth?.queued ?? 0],
              ]} />
            </AdminPanel>
          )}

          {/* Quick links */}
          <AdminSection title="Go to" style={{ gap: 4 }}>
            {LINKS.map(({ label, to, icon: Icon }) => (
              <AdminRow key={to} title={label} lead={<Icon size={23} color={brand.ink} strokeWidth={2.1} />} onPress={() => router.push(to as any)} />
            ))}
          </AdminSection>

          {/* Recent entries */}
          <AdminSection title="Recent catalog entries" style={{ gap: 4 }}>
            {recentEntries.map((entry) => (
              <AdminRow
                key={entry.id}
                title={entry.display_name} sub={`${inWords(String(entry.stamp_type))} · ${entry.country_code}`}
                onPress={() => router.push(`/admin/stamps/${entry.id}` as any)}
                status={<StatusWords>
                  {(entry.queue_status === 'queued' || entry.queue_status === 'processing') && (
                    <StatusWord tone="on" icon={RefreshCw} label={entry.queue_status === 'processing' ? 'Regenerating' : 'Queued'} testID={`recent-regen-badge-${entry.id}`} />
                  )}
                  <StatusWord state={entry.status} />
                </StatusWords>}
              />
            ))}
          </AdminSection>
        </AdminScroll>
      )}
    </AdminPage>
  );
}

function warningSummary(w: WorkerHealthWarning): string {
  if (w.key === 'stuck_jobs') {
    const n = Number((w.details as any)?.stuck_count ?? 0);
    return `${n} job${n === 1 ? '' : 's'} stuck in 'generating' past lock expiry. The worker may have crashed.`;
  }
  const queued = (w.details as any)?.queued;
  const prev = (w.details as any)?.previous_queued;
  return `Queued backlog grew from ${prev ?? '?'} to ${queued ?? '?'} while the worker is enabled. It may be stalled.`;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'just now';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
