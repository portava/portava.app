/**
 * Admin — Schema Drift screen.
 * Shows the result of GET /api/admin/health/schema-drift: whether the live
 * database matches the migrations directory, and, when drifted, the missing
 * table.column / SQL functions plus the migration file to apply.
 * "Re-check now" calls the endpoint with ?refresh=true to re-probe the
 * live schema (e.g. to confirm a migration landed).
 * Requires admin role (enforced server-side by requireAdmin middleware).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Database, RefreshCw } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminLoading, AdminNotice, AdminPage, AdminRecord, AdminScroll, AdminSection, StatusWord, adminLook } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { adminGet } from '../../src/services/adminApi'; import { PROVIDER_ANSWER_MS } from '../../src/lib/answerWithin';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import {
  applyDriftLoadResult,
  driftCount,
  type SchemaDriftReport,
} from '../../src/screens/admin/schemaDrift.machine';

function formatDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// ── Pieces ────────────────────────────────────────────────────────────────────

function StatusCard({ report }: { report: SchemaDriftReport }) {
  const ok = report.status === 'ok';
  const n = driftCount(report);
  return (
    <AdminNotice tone={ok ? 'good' : 'stop'} icon={ok ? undefined : Database} title={ok ? 'Schema OK' : `Schema drift detected`}>
      {`${ok
        ? 'All critical columns and functions exist on the live database.'
        : `${n} missing object${n === 1 ? '' : 's'}. Apply the listed migration${n === 1 ? '' : 's'}.`}${report.checkedAt ? `\nChecked ${formatDateTime(report.checkedAt)}${report.cached ? ' (cached)' : ''}` : ''}`}
    </AdminNotice>
  );
}

function DriftItem({ name, migration, impact }: { name: string; migration: string; impact: string }) {
  return (
    <AdminRecord title={name} status={<StatusWord tone="bad" label="Missing" />}>
      <Text style={adminLook.body}>{impact}</Text>
      <Text style={adminLook.code} selectable>{migration}</Text>
    </AdminRecord>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function SchemaDriftScreen() {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) { router.replace('/(auth)/sign-in' as any); }
  }, [isAuthed, sessionLoading]);

  const [report, setReport]         = useState<SchemaDriftReport | null>(null);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reprobing, setReprobing]   = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const load = useCallback(async (opts?: { refresh?: boolean; silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    const path = opts?.refresh
      ? '/api/admin/health/schema-drift?refresh=true'
      : '/api/admin/health/schema-drift';
    const res = await adminGet<SchemaDriftReport>(path, opts?.refresh ? { limitMs: PROVIDER_ANSWER_MS } : undefined);
    const { report: loaded, error: loadError } = applyDriftLoadResult(res);
    if (loaded) setReport(loaded);
    setError(loadError);
    setLoading(false);
    setRefreshing(false);
    setReprobing(false);
  }, []);

  useEffect(() => {
    if (!sessionLoading && isAuthed) load();
  }, [load, isAuthed, sessionLoading]);

  const onPullRefresh = useCallback(() => {
    setRefreshing(true);
    load({ refresh: true, silent: true });
  }, [load]);

  const onReprobe = useCallback(() => {
    setReprobing(true);
    load({ refresh: true, silent: true });
  }, [load]);

  return (
    <AdminPage title="Schema drift" onBack={() => returnToPreviousScreen('/profile/edit/connected')}>
      {loading ? <AdminLoading label="Loading the last check" /> : (
        <AdminScroll
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={brand.orange} />
          }
          showsVerticalScrollIndicator={false}
        >
          {!!error && <AdminNotice tone="bad" alert testID="schema-drift-error">{error}</AdminNotice>}

          {report && <StatusCard report={report} />}

          {/* Refresh (re-probe) button */}
          <AdminActions>
            <AdminButton large tone="primary" icon={RefreshCw} label="Re-check now" accessibilityLabel="Re-check the live schema now" busy={reprobing} onPress={onReprobe} disabled={reprobing || refreshing} />
          </AdminActions>

          {report && report.missingColumns.length > 0 && (
            <AdminSection title="Missing columns" count={report.missingColumns.length}>
              {report.missingColumns.map((c) => (
                <DriftItem
                  key={`${c.table}.${c.column}`}
                  name={`${c.table}.${c.column}`}
                  migration={c.migration}
                  impact={c.impact}
                />
              ))}
            </AdminSection>
          )}

          {report && report.missingFunctions.length > 0 && (
            <AdminSection title="Missing functions" count={report.missingFunctions.length}>
              {report.missingFunctions.map((f) => (
                <DriftItem
                  key={f.fn}
                  name={`${f.fn}()`}
                  migration={f.migration}
                  impact={f.impact}
                />
              ))}
            </AdminSection>
          )}
        </AdminScroll>
      )}
    </AdminPage>
  );
}
