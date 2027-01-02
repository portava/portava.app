/** Admin recovery and explicit permanent deletion, using the existing request. */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, RefreshControl, Text, View } from 'react-native';
import { Check, X } from 'lucide-react-native';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { readDeletionReport, type ReportResult } from '../../src/services/adminDeletionReport.ts';
import { DeletionReceipts } from '../../src/components/admin/DeletionReceipts';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import {
  executeDeletionRequest,
  recoverDeletionRequest,
  reconcileDeletionRequest,
  leftOpenText,
  listDeletionRequests,
  type DeletionOutcome,
  type DeletionRequest,
} from '../../src/services/adminConsole';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import {
  AdminActions, AdminButton, AdminChecking, AdminEmpty, AdminError, AdminField, AdminLoading, AdminNotice, AdminPanel, AdminRecord, AdminScroll, StatusWord, adminLook as a, adminTone, type AdminTone,
} from '../../src/components/admin/AdminKit'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: DeletionRequest[]; switchedOff?: boolean };

function day(iso: string | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : dayOnly(d);
}

export default function AdminDeletionRequestsScreen() {
  'use no memo'; const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <AdminChecking />;
  if (!isAuthed || role !== 'admin') return null;
  const operator = captureMessagingOwnerRequest();
  if (!operator || operator.ownerId !== userId) return <ConsolePage title="Reopen the deletion queue">{null}</ConsolePage>;
  return <DeletionQueue key={scope} operator={operator} />;
}

function DeletionQueue({ operator }: { operator: MessagingOwnerRequest }) {
  const owner = useRef(operator).current;
  const active = useRef(false);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [data, setData] = useState<Load>({ state: 'loading' });
  const [report, setReport] = useState<({ id: string } & (ReportResult | { state: 'loading' })) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string; uncertain: boolean; warnings: string[] } | null>(null);
  const [result, setResult] = useState<DeletionOutcome | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [recoveredNotice, setRecoveredNotice] = useState<string | null>(null), [openEnd, setOpenEnd] = useState(false);
  const [finished, setFinished] = useState(0);

  React.useLayoutEffect(() => () => { active.current = false; revision.current++; }, []);
  const current = useCallback((version: number) =>
    active.current && owner.isCurrent() && revision.current === version, [owner]);

  const load = useCallback(async (refresh = false) => {
    if (!active.current || !owner.isCurrent()) return;
    const version = ++revision.current;
    if (!submitting.current) setBusyId(null);
    setReport(null);
    setRefreshing(refresh);
    setFinished(old => old + 1);
    setData({ state: 'loading' });
    setReasons({});
    setActionError(null);
    setRecoveredNotice(null);
    setResult(null);
    const r = await listDeletionRequests({ owner, isCurrent: () => current(version) });
    if (!current(version)) return;
    setRefreshing(false);
    setData(r.ok ? { state: 'ready', rows: r.data, switchedOff: r.switchedOff } : { state: 'error', message: staffErrorCopy(r.error, 'The requests could not be loaded.') });
  }, [owner, current]);

  usePrivateFocusEffect(useCallback(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
      revision.current++;
      setReport(null);
      setData({ state: 'loading' });
      setResult(null);
      setReasons({});
      setActionError(null);
      setRecoveredNotice(null);
    };
  }, [load]));

  const reviewed = revision.current;
  async function inspect(row: DeletionRequest) {
    if (!current(reviewed) || submitting.current || !row.deletion_request_id || !row.recovery_generation) return;
    const version = ++revision.current;
    if (report?.id === row.id && report.state !== 'unavailable') {
      setReport(null);
      return;
    }
    setReport({ id: row.id, state: 'loading' });
    const response = await readDeletionReport(row.deletion_request_id, row.recovery_generation,
      { owner, isCurrent: () => current(version) });
    if (!current(version)) return;
    if (response.state === 'denied' || response.state === 'stale') {
      revision.current++;
      setReport(null);
      setReasons({});
      setResult(null);
      setRecoveredNotice(null);
      setActionError(null);
      setData({ state: 'error', message: response.state === 'denied'
        ? 'Admin access could not be verified.' : 'The request changed. Reload the queue before acting.' });
      return;
    }
    setReport({ id: row.id, ...response });
  }

  type Action = 'execute' | 'recover' | 'reconcile';
  async function submit(action: Action, row: DeletionRequest) {
    const reason = reasons[row.id]?.trim() ?? '';
    if (!current(reviewed) || submitting.current || reason.length < 3 || !row.recovery_generation) return;
    if (action === 'reconcile' ? !row.deletion_request_id || !(row.can_reconcile || row.can_release) : !row.user_id) return;
    if (action === 'recover' && (row.status !== 'pending' || !row.recovery_verified || row.execution_started_at)) return;
    if (action === 'execute' && row.status === 'executing') return;
    const version = ++revision.current;
    const session = { owner, isCurrent: () => current(version), reviewedRequestId: row.id };
    setReport(null);
    submitting.current = true;
    setBusyId(row.id);
    setActionError(null);
    setRecoveredNotice(null);
    setResult(null);
    try {
      const r = action === 'execute'
        ? await executeDeletionRequest(row.user_id!, row.recovery_generation, reason, session)
        : action === 'recover'
          ? await recoverDeletionRequest(row.user_id!, row.recovery_generation, reason, session)
          : await reconcileDeletionRequest(row.deletion_request_id!, row.recovery_generation, reason, session);
      if (!current(version)) return;
      if (!r.ok) {
        if (r.denied) {
          setReasons({});
          setData({ state: 'error', message: 'Admin access could not be verified.' });
          return;
        }
        if (action === 'execute' || r.uncertain) {
          await load();
          if (!current(version + 1)) return;
        }
        setActionError({ id: row.id, message: staffErrorCopy(r.error, 'This was not done.'), uncertain: !!r.uncertain, warnings: [...new Set(r.warnings)] });
        return;
      }
      if ('released' in r.data) { // The request is still there, and waits for a new review.
        await load();
        if (current(version + 1)) { setOpenEnd(true); setRecoveredNotice('The interrupted attempt was released. The release deleted nothing, but the attempt may already have removed part of the account. Recovery stays closed. Permanent deletion needs a new review.'); }
        return;
      }
      if (action !== 'recover') setFinished(old => old + 1);
      setOpenEnd('completed' in r.data && !r.data.clean);
      if ('steps' in r.data) setResult(r.data);
      else if ('completed' in r.data) setRecoveredNotice(r.data.clean ? 'Permanent deletion was verified.' : leftOpenText(r.data.marks));
      else setRecoveredNotice(r.data.accountStatus === 'active' ? 'Profile recovered. Existing moderation restrictions still apply.' : 'Profile recovered to its previous deactivated state.');
      setData(d => d.state === 'ready' ? { ...d, rows: d.rows.filter(x => x !== row) } : d);
      setReasons(old => ({ ...old, [row.id]: '' }));
    } finally {
      submitting.current = false;
      if (active.current && owner.isCurrent()) setBusyId(null);
    }
  }

  function confirmRun(row: DeletionRequest) {
    if (!current(reviewed) || submitting.current) return;
    Alert.alert(
      'Delete this account now?',
      `Account ${row.user_id}. This permanently deletes the account, its posts and media, and the sign-in. It cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete now', style: 'destructive', onPress: () => void submit('execute', row) },
      ],
    );
  }

  const failureWarnings = actionError?.warnings.map((w) => <Text key={w} style={a.error}>Warning: {w}</Text>);

  return (
    <ConsolePage title="Account deletions" subtitle="Recover profiles or explicitly permanently delete them">
      <AdminScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { if (!submitting.current) void load(true); }} />}>
        <AdminNotice testID="deletion-retention-policy">
          <Text style={a.body}>Users can recover their own profiles for 90 days. Admin recovery remains available until an admin permanently deletes the profile.</Text>
          <Text style={a.bodyStrong}>Permanent deletion cannot be undone. Recovery does not lift bans or suspensions.</Text>
          {data.state === 'ready' && data.switchedOff && <Text style={[a.bodyStrong, { color: adminTone('bad') }]} testID="deletion-switched-off">Permanent deletion is switched off on this server. You can still recover a profile, read the evidence and check a result.</Text>}
        </AdminNotice>
        {recoveredNotice && <AdminNotice polite tone={openEnd ? 'warn' : 'good'} testID="deletion-recovered">{recoveredNotice}</AdminNotice>}

        {data.state === 'ready' && actionError?.uncertain && (
          <AdminNotice tone="bad">
            <Text style={a.error} accessibilityRole="alert">Outcome unconfirmed. {actionError.message}</Text>
            {failureWarnings}
          </AdminNotice>
        )}
        {result && (
          <AdminPanel testID="deletion-result">
            <Text style={a.title} accessibilityLiveRegion="polite">
              {!result.ok ? 'Finished with problems. Check the steps below.' : result.clean ? 'Permanent deletion verified.' : leftOpenText(result.marks)}
            </Text>
            {result.steps.map((s) => (
              <View key={s.step} style={step}>
                {s.ok ? <Check size={17} color={adminTone('good')} strokeWidth={2.8} style={stepMark} /> : <X size={17} color={adminTone('bad')} strokeWidth={2.8} style={stepMark} />}
                <Text style={[s.ok ? a.body : a.error, stepWords]} testID={`deletion-step-${s.step}`}>
                  {s.ok ? 'Done: ' : 'Failed: '}{s.step}{typeof s.count === 'number' ? ` (${s.count})` : ''}{s.error ? `: ${s.error}` : ''}
                </Text>
              </View>
            ))}
            {result.warnings.map((w) => <Text key={w} style={a.error}>Warning: {w}</Text>)}
          </AdminPanel>
        )}

        {data.state === 'loading' && <AdminLoading testID="deletions-loading" />}
        {data.state === 'error' && (
          <AdminError message={`Couldn't load deletion requests: ${data.message}`} onRetry={() => void load()} testID="deletions-error" />
        )}
        {data.state === 'ready' && data.rows.length === 0 && (
          <AdminEmpty message="No accounts are waiting to be deleted." testID="deletions-empty" />
        )}
        {data.state === 'ready' && data.rows.map((r) => {
          const canRecover = !!r.user_id && r.status === 'pending' && r.recovery_verified === true && !r.execution_started_at;
          const selected = report?.id === r.id ? report : null;
          const reading = report?.state === 'loading';
          const disabled = reading || busyId !== null || !r.recovery_generation || (reasons[r.id]?.trim().length ?? 0) < 3;
          const [tone, word]: [AdminTone, string] = canRecover ? ['good', 'Recoverable'] : r.status === 'executing' || r.can_release ? ['wait', 'In progress'] : r.status === 'failed' ? ['bad', 'Incomplete'] : ['wait', 'Needs a review'];
          return (
            <AdminRecord key={r.id} testID={`deletion-${r.id}`} title={<Text style={[a.bodyStrong, stepWords]} selectable>{r.user_id ?? `Deletion receipt ${r.id}`}</Text>} status={<StatusWord tone={tone} label={word} />}>
              <Text style={a.meta}>Deleted {day(r.requested_at)} · {canRecover ? 'Recoverable by an admin' : r.can_release ? 'Permanent deletion in progress; an attempt that never reported back can be released after 15 minutes' : r.status === 'executing' ? 'Permanent deletion in progress; reconcile an interrupted attempt before retrying' : r.status === 'failed' ? 'Permanent deletion incomplete; recovery is unavailable' : 'Recovery requires an integrity review'}</Text>
              {r.deletion_request_id && r.recovery_generation && (
                <AdminActions><AdminButton label={!selected ? 'View deletion evidence' : selected.state === 'unavailable'
                  ? 'Retry evidence' : 'Close evidence'} disabled={busyId !== null}
                  testID={`deletion-report-${r.id}`} onPress={() => void inspect(r)} /></AdminActions>
              )}
              {selected?.state === 'loading' && <ActivityIndicator accessible accessibilityLabel="Reading deletion evidence" color={adminTone('on')} />}
              {selected?.state === 'unavailable' && <Text style={a.error} accessibilityRole="alert">Deletion evidence unavailable. Try again.</Text>}
              {selected?.state === 'ready' && (
                <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
                  <Text style={a.bodyStrong} accessibilityRole="header">Deletion evidence · Read only</Text>
                  {selected.lines.map((line, i) => <Text key={i} style={a.meta}>{line}</Text>)}
                </View>
              )}
              <AdminField label="Reason" accessibilityLabel="Reason for profile recovery or permanent deletion" placeholder="Reason for this action" value={reasons[r.id] ?? ''} editable={!reading && busyId === null} onChangeText={value => {
                if (reading || !current(reviewed) || submitting.current) return;
                revision.current++;
                setReasons(old => ({ ...old, [r.id]: value }));
              }} testID={`deletion-reason-${r.id}`} />
              <AdminActions>
                <AdminButton label="Recover profile" tone="primary" disabled={disabled || !canRecover} testID={`deletion-recover-${r.id}`} onPress={() => void submit('recover', r)} />
                <AdminButton label="Permanently delete" tone="danger" disabled={disabled || data.switchedOff || !r.user_id || r.status === 'executing'} testID={`deletion-run-${r.id}`}
                  onPress={() => confirmRun(r)} />
                {r.can_reconcile && <AdminButton label="Check deletion result" disabled={disabled || !r.deletion_request_id} testID={`deletion-reconcile-${r.id}`} onPress={() => void submit('reconcile', r)} />}
                {r.can_release && <AdminButton label="Release interrupted attempt" disabled={disabled} testID={`deletion-release-${r.id}`} onPress={() => void submit('reconcile', r)} />}
              </AdminActions>
              {actionError?.id === r.id && !actionError.uncertain && (
                <>
                  <Text style={a.error} accessibilityRole="alert">Action not completed: {actionError.message}</Text>
                  {failureWarnings}
                </>
              )}
            </AdminRecord>
          );
        })}
        {/* The first read of the queue makes it 1, so opening the screen asks once. */}
        {finished > 0 && <DeletionReceipts owner={owner} version={finished} />}
      </AdminScroll>
    </ConsolePage>
  );
}
const step = { flexDirection: 'row', gap: 8 } as const, stepMark = { marginTop: 3 } as const, stepWords = { flexShrink: 1 } as const;
