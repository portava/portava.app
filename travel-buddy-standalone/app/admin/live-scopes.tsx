/**
 * Admin — Live-label scopes (testing-mode WP-21, SEN-F06).
 *
 * A place shows a LIVE crowd label only inside a promoted scope
 * (intel_live_promoted_scopes). This screen is the in-app form of the runbook
 * docs/architecture/intel-live-scope-promotion-runbook.md:
 *   - list the scopes the serve path honours right now (or every row, the audit trail);
 *   - promote a (zone, claim type) with a review horizon and the provenance the
 *     server requires — what was assessed and why the promoter signs for it;
 *   - withdraw a scope with a reason (the row is kept; serving stops at once).
 *
 * Admin-only on the server (requireAdmin in routes/admin.ts), which also gates
 * on `intel_live_scope_admin_surface_enabled` and, for writes, the 2430 writer
 * flag. When either is off the server says so and the message is shown as it is
 * — a closed surface is never rendered as "no scopes".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy';
import {
  buildPromoteBody,
  listLiveScopes,
  promoteLiveScope,
  withdrawLiveScope,
  type LiveScope,
} from '../../src/services/adminConsole';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminRecord, AdminScroll, AdminSection, StatusWord, adminLook,
} from '../../src/components/admin/AdminKit'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: LiveScope[] };

export default function AdminLiveScopesScreen() {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) router.replace('/(auth)/sign-in' as any);
  }, [isAuthed, sessionLoading]);

  const [includeInactive, setIncludeInactive] = useState(false);
  const [data, setData] = useState<Load>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const [zoneId, setZoneId] = useState('');
  const [claimType, setClaimType] = useState('');
  const [horizon, setHorizon] = useState('14');
  const [reasoning, setReasoning] = useState('');
  const [assessment, setAssessment] = useState('{}');
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [withdrawReason, setWithdrawReason] = useState<Record<string, string>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData({ state: 'loading' });
    const r = await listLiveScopes(includeInactive);
    setData(r.ok ? { state: 'ready', rows: r.data } : { state: 'error', message: staffErrorCopy(r.error, 'The scopes could not be loaded.') });
  }, [includeInactive]);

  useEffect(() => {
    if (!sessionLoading && isAuthed) void load();
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const promote = useCallback(async () => {
    setFormError(null);
    setNotice(null);
    const built = buildPromoteBody({ zoneId, claimType, horizonDays: Number(horizon), reasoning, assessmentJson: assessment });
    if (!built.ok) { setFormError(built.error); return; }
    setSubmitting(true);
    const r = await promoteLiveScope(built.body);
    setSubmitting(false);
    if (!r.ok) { setFormError(staffErrorCopy(r.error, 'The scope was not saved.')); return; }
    setNotice(`${r.data.scopeKey}: ${r.data.action.replace(/_/g, ' ')} until ${dayOnly(r.data.expiresAt)}.`);
    void load();
  }, [zoneId, claimType, horizon, reasoning, assessment, load]);

  const withdraw = useCallback(async (scope: LiveScope) => {
    const reason = (withdrawReason[scope.scope_key] ?? '').trim();
    if (!reason) { setRowError((e) => ({ ...e, [scope.scope_key]: 'Give a reason to withdraw.' })); return; }
    setBusyKey(scope.scope_key);
    setRowError((e) => ({ ...e, [scope.scope_key]: '' }));
    const r = await withdrawLiveScope(scope.zone_id, scope.claim_type, reason);
    setBusyKey(null);
    if (!r.ok) { setRowError((e) => ({ ...e, [scope.scope_key]: staffErrorCopy(r.error, 'The scope was not withdrawn.') })); return; }
    setNotice(`${r.data.scopeKey}: ${r.data.action.replace(/_/g, ' ')}.`);
    void load();
  }, [withdrawReason, load]);

  return (
    <ConsolePage
      title="Live-label scopes" subtitle="Where places may show LIVE crowd labels"
      top={<AdminFilters value={includeInactive ? 'all' : 'active'} onChange={(which) => setIncludeInactive(which === 'all')} choices={[
        { key: 'active', label: 'In force', testID: 'scopes-active' },
        { key: 'all', label: 'All, with withdrawn and expired', testID: 'scopes-all' },
      ]} />}
    >
      <AdminScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {!!notice && <AdminNotice tone="good" polite testID="scopes-notice">{notice}</AdminNotice>}

        {data.state === 'loading' && <AdminLoading testID="scopes-loading" />}
        {data.state === 'error' && (
          <AdminError message={`Couldn't load live scopes: ${data.message}`} onRetry={() => void load()} testID="scopes-error" />
        )}
        {data.state === 'ready' && data.rows.length === 0 && (
          <AdminEmpty message={includeInactive ? 'No scope has ever been promoted.' : 'No scope is promoted right now, so no place shows a LIVE label.'} testID="scopes-empty" />
        )}
        {data.state === 'ready' && data.rows.map((sc) => (
          <AdminRecord
            key={sc.scope_key} testID={`scope-${sc.scope_key}`} title={sc.claim_type} meta={sc.zone_id ?? 'all zones'}
            status={<StatusWord state={sc.state} tone={sc.state === 'active' ? undefined : 'off'} />}
            side={<AdminFacts facts={[
              ['Promoted', dayOnly(sc.promoted_at)],
              sc.expires_at && ['Review by', dayOnly(sc.expires_at)],
            ]} />}
            decision={<>
            {sc.state === 'active' && (
              <>
                <AdminField
                  label="Reason to withdraw"
                  value={withdrawReason[sc.scope_key] ?? ''}
                  onChangeText={(v) => setWithdrawReason((w) => ({ ...w, [sc.scope_key]: v }))}
                  maxLength={1000}
                  accessibilityLabel={`Reason to withdraw ${sc.scope_key}`}
                />
                <AdminActions>
                  <AdminButton label="Withdraw" tone="danger" disabled={busyKey === sc.scope_key}
                    onPress={() => void withdraw(sc)} testID={`scope-withdraw-${sc.scope_key}`} />
                </AdminActions>
              </>
            )}
            {!!rowError[sc.scope_key] && <Text style={adminLook.error} accessibilityRole="alert">{rowError[sc.scope_key]}</Text>}
            </>}
          >
            {!!sc.withdrawn_reason && <Text style={adminLook.body}>Withdrawn: {sc.withdrawn_reason}</Text>}
          </AdminRecord>
        ))}

        <AdminSection title="Promote a scope">
          <View style={adminLook.fields}>
            <AdminField box={adminLook.fieldHalf} label="Claim type" value={claimType} onChangeText={setClaimType} autoCapitalize="none" placeholder="e.g. crowd_level" testID="promote-claim" />
            <AdminField box={adminLook.fieldHalf} label="Zone id" hint="Leave empty for the zone-less scope" value={zoneId} onChangeText={setZoneId} autoCapitalize="none" testID="promote-zone" />
            <AdminField box={adminLook.fieldHalf} label="Review horizon" hint="In days, 1 to 90" value={horizon} onChangeText={setHorizon} keyboardType="number-pad" accessibilityLabel="Review horizon in days" testID="promote-horizon" />
          </View>
          <AdminField label="Why you are promoting it" value={reasoning} onChangeText={setReasoning} multiline maxLength={4000} accessibilityLabel="Reasoning" testID="promote-reasoning" />
          <AdminField label="Density-gate assessment" hint="JSON, from report:intel-funnel" value={assessment} onChangeText={setAssessment} multiline autoCapitalize="none" accessibilityLabel="Assessment JSON" testID="promote-assessment" />
          {!!formError && <Text style={adminLook.error} accessibilityRole="alert" testID="promote-error">{formError}</Text>}
          <AdminActions>
            <AdminButton label={submitting ? 'Promoting…' : 'Promote'} tone="main" large busy={submitting} disabled={submitting} onPress={() => void promote()} testID="promote-submit" />
          </AdminActions>
        </AdminSection>
      </AdminScroll>
    </ConsolePage>
  );
}
