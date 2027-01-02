/**
 * The shared renderer behind the four §24 / Table-32 intel dashboards
 * (Truth health, Calibration, Decision, Economy).
 *
 * All four read ONE admin endpoint — GET /api/v1/internal/intel/observability —
 * and each screen renders one section of it. They share this component so the
 * rule that matters cannot be implemented four times and drift three ways:
 *
 *   A METRIC THE SERVER DID NOT MEASURE RENDERS AS "Not instrumented",
 *   NEVER AS A ZERO.
 *
 * Formatting is delegated wholly to src/screens/admin/intelObservability.machine
 * (pure, unit-tested); this file adds no numeric branch of its own. A metric's
 * status badge is always drawn next to its figure, so an UPPER_BOUND figure —
 * real, but larger than the truth — can never be mistaken for a measurement.
 *
 * ADMIN ONLY. The server gates the endpoint with requireAdmin; useRequireAdmin
 * additionally keeps a non-admin from ever landing on the screen.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from './ui/RouteBackButton.tsx';
import { CircleHelp, Gauge } from 'lucide-react-native';
import { AdminBars, AdminLine, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminScroll, StatusWord, adminLook, useAdminWide } from './admin/AdminKit.tsx';
import { brand, voice } from '../theme/brand.ts';
import { adminGet } from '../services/adminApi.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useRequireAdmin } from '../hooks/useRequireAdmin.ts';
import { space } from '../theme/tokens.ts';
import {
  applyObservabilityLoadResult,
  densityGateSummary,
  formatMetricValue,
  metricShareLabel,
  sectionOf,
  statusLabel,
  uninstrumentedCount,
  type ObservabilityDistribution,
  type ObservabilityMetric,
  type ObservabilityReport,
  type ObservabilitySectionKey,
} from '../screens/admin/intelObservability.machine.ts';

const WINDOW_DAYS = 7;

function formatDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

// ── Pieces ────────────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: ObservabilityMetric['status'] }) {
  const measured = status === 'MEASURED', absent = status === 'UNINSTRUMENTED';
  return <StatusWord tone={measured ? 'good' : absent ? 'off' : 'wait'} icon={measured ? undefined : absent ? CircleHelp : Gauge} label={statusLabel(status)} />;
}

function MetricRow({ metric }: { metric: ObservabilityMetric }) {
  const absent = metric.status === 'UNINSTRUMENTED', wide = useAdminWide();
  const share = metricShareLabel(metric);
  return (
    <AdminPanel style={wide ? look.metric : look.metricPhone} testID={`intel-metric-${metric.key}`}>
      <Text style={adminLook.bodyStrong}>{metric.label}</Text>
      <Text style={absent ? look.absent : look.value} testID={`intel-metric-value-${metric.key}`}>
        {formatMetricValue(metric)}
      </Text>
      <StatusBadge status={metric.status} />
      {!!share && <Text style={adminLook.meta}>{share}</Text>}
      {!!metric.note && <Text style={adminLook.meta}>{metric.note}</Text>}
    </AdminPanel>
  );
}

function DistributionCard({ distribution }: { distribution: ObservabilityDistribution }) {
  const absent = distribution.status === 'UNINSTRUMENTED';
  const buckets = distribution.buckets ?? [];
  return (
    <AdminPanel testID={`intel-distribution-${distribution.key}`}>
      <View style={look.head}>
        <Text style={adminLook.title}>{distribution.label}</Text>
        <StatusBadge status={distribution.status} />
      </View>
      {absent ? <Text style={look.absent}>{statusLabel(distribution.status)}</Text> : <AdminBars rows={buckets.map((b) => ({ label: b.key, value: b.count }))} />}
      {distribution.unknownValues.length > 0 && (
        <AdminLine>
          Unrecognised value{distribution.unknownValues.length === 1 ? '' : 's'}: {distribution.unknownValues.join(', ')}. The writer emits something this build does not know.
        </AdminLine>
      )}
      {!!distribution.note && <Text style={adminLook.meta}>{distribution.note}</Text>}
    </AdminPanel>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export interface IntelObservabilityDashboardProps {
  /** Which Table-32 section this screen renders. */
  section: ObservabilitySectionKey;
  /** Screen title (matches the PORTAVA_ROUTES entry). */
  title: string;
}

export default function IntelObservabilityDashboard({ section, title }: IntelObservabilityDashboardProps) {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) { router.replace('/(auth)/sign-in' as any); }
  }, [isAuthed, sessionLoading]);

  const [report, setReport]         = useState<ObservabilityReport | null>(null);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    const res = await adminGet<unknown>(`/api/v1/internal/intel/observability?windowDays=${WINDOW_DAYS}`);
    const { report: loaded, error: loadError } = applyObservabilityLoadResult(res);
    setReport(loaded);
    setError(loadError);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (!sessionLoading && isAuthed) void load();
  }, [load, isAuthed, sessionLoading]);

  const onPullRefresh = useCallback(() => {
    setRefreshing(true);
    void load({ silent: true });
  }, [load]);

  const current = sectionOf(report, section);
  const absentCount = uninstrumentedCount(current);

  return (
    <AdminPage title={title} subtitle={current ? `${report?.windowDays ?? 0}-day window · generated ${formatDateTime(report?.generatedAt ?? '')}` : undefined} onBack={() => returnToPreviousScreen('/profile/edit/connected')}>
      {loading ? <AdminLoading label="Loading the figures" /> : (
        <AdminScroll
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={brand.orange} />}
          showsVerticalScrollIndicator={false}
        >
          {!!error && <AdminNotice tone="bad" alert testID="intel-observability-error">{error}</AdminNotice>}

          {!!report && !current && !error && (
            <AdminNotice tone="bad" testID="intel-observability-missing-section">This dashboard&apos;s section was not present in the report.</AdminNotice>
          )}

          {!!current && (
            <>
              <View style={look.about}>
                <Text style={adminLook.strong}>Table 32: {current.requiredMetrics}</Text>
                {!!report && (
                  <Text style={report.densityGate.certifiable ? adminLook.meta : adminLook.error} testID="intel-density-gate">
                    {densityGateSummary(report.densityGate)}
                  </Text>
                )}
              </View>

              {absentCount > 0 && (
                <AdminNotice icon={CircleHelp} testID="intel-absent-banner">
                  {`${absentCount} figure${absentCount === 1 ? '' : 's'} on this dashboard ${absentCount === 1 ? 'is' : 'are'} not instrumented. They are shown as “${statusLabel('UNINSTRUMENTED')}” rather than as zero, because no measurement exists, not because the value is zero.`}
                </AdminNotice>
              )}

              <View style={look.metrics}>{current.metrics.map((m) => <MetricRow key={m.key} metric={m} />)}</View>
              {current.distributions.map((d) => <DistributionCard key={d.key} distribution={d} />)}
            </>
          )}
        </AdminScroll>
      )}
    </AdminPage>
  );
}

const look = StyleSheet.create({
  about: { gap: 2 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  metricPhone: { width: '100%' },
  metric: { flexGrow: 1, flexShrink: 1, flexBasis: 300 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md, rowGap: 2 },
  value: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  /** No figure in large print where nothing was measured. */
  absent: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.secondary },
});
