import React, { useCallback, useRef, useState } from 'react';
import { Text } from 'react-native';
import { Ban, Flag, RefreshCw } from 'lucide-react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { useSession } from '../../src/context/SessionContext';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { AdminActions, AdminButton, AdminFacts, AdminField, AdminFilters, AdminLine, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminScroll, AdminSection, StatusWord, adminLook, inWords } from '../../src/components/admin/AdminKit';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { onDiscoveryScopeChange } from '../../src/services/discoveryViewerScope'; import { staffErrorCopy } from '../../src/lib/errorCopy';
import { placeTarget, getPlaceGovernanceContext, pendingPlaceGovernance, confirmPlaceGovernance, submitPlaceGovernance,
  type PlaceGovernanceContext, type PlaceGovernanceRequest, type PlaceGovernanceIntent } from '../../src/services/placeGovernance';

export default function ReportedPlaceScreen() {
  const adminLoading = useRequireAdmin();
  const { userId, role, isAuthed } = useSession();
  const params = useLocalSearchParams<{ placeId: string; reportId: string }>();
  const [action,setAction]=useState<'withhold'|'restore'|'merge'|'unmerge'>('withhold');
  const [intoId,setIntoId]=useState('');
  const request = useRef<PlaceGovernanceRequest | null>(null);
  const busyRef = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [context, setContext] = useState<PlaceGovernanceContext | null>(null);
  const [intent, setIntent] = useState<PlaceGovernanceIntent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [prompt, setPrompt] = useState(false);

  useFocusEffect(useCallback(() => {
    setContext(null); setError(null); setDone(false); setPrompt(false); setIntent(null);
    if (adminLoading || !isAuthed || role !== 'admin') return;
    const parsed = placeTarget.safeParse({placeId:params.placeId,reportId:params.reportId,action,intoId:action==='merge'?intoId:undefined});
    const owner = captureMessagingOwnerRequest();
    if (!parsed.success || !owner || owner.ownerId !== userId) {
      owner?.invalidate(); setError('A valid report and current admin session are required.'); return;
    }
    const controller = new AbortController();
    const current: PlaceGovernanceRequest = { owner, target: parsed.data, signal: controller.signal,
      isCurrent: () => request.current === current && !controller.signal.aborted && owner.isCurrent() };
    request.current = current;
    const prior = pendingPlaceGovernance(current);
    if (prior) current.target = {placeId:prior.placeId,reportId:prior.reportId,action:prior.action,intoId:prior.intoId};
    setIntent(prior);
    if (prior) { setError('Recover the pending place action using its original confirmation.'); setBusy(false); }
    else {
      setBusy(true);
      void getPlaceGovernanceContext(current).then(value => { if (current.isCurrent()) setContext(value); })
        .catch(cause => { if (current.isCurrent()) setError(staffErrorCopy(cause, 'Context unavailable.')); })
        .finally(() => { if (current.isCurrent()) setBusy(false); });
    }
    const clear = () => { controller.abort(); owner.invalidate(); request.current = null; busyRef.current = false; };
    const unsubscribe = onDiscoveryScopeChange(() => { if (!owner.isCurrent()) { clear(); setContext(null); setIntent(null); setPrompt(false); setError('Your session changed.'); } });
    return () => { unsubscribe(); clear(); };
  }, [params.placeId, params.reportId, action, intoId, userId, role, isAuthed, adminLoading, attempt]));

  async function submit(current: PlaceGovernanceRequest, pending: PlaceGovernanceIntent) {
    if (!current.isCurrent() || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null); setIntent(pending);
    try {
      await submitPlaceGovernance(current, pending);
      if (current.isCurrent()) { setDone(true); setIntent(null); setContext(null); }
    } catch (cause) {
      if (current.isCurrent()) { setError(staffErrorCopy(cause, 'Result unavailable.')); setIntent(pendingPlaceGovernance(current)); setContext(null); }
    } finally { if (current.isCurrent()) { busyRef.current = false; setBusy(false); } }
  }
  const chosenAction=intent?.action??action;
  const label=chosenAction==='withhold'?'Withhold place':chosenAction==='restore'?'Restore place':chosenAction==='merge'?'Merge place':'Unmerge place';
  return <AdminPage title="Review canonical place" onBack={() => returnToPreviousScreen('/admin/console')}>
    <AdminScroll>
      {!intent && !busy ? <AdminSection title="Choose action" style={{ marginTop: 0 }}>
        <AdminFilters wrap choices={(['withhold','restore','merge','unmerge'] as const).map(value=>({ key: value, label: inWords(value) }))} value={action} onChange={setAction} />
        {action==='merge'?<AdminField label="Surviving canonical place ID" placeholder="Surviving canonical place UUID" value={intoId} onChangeText={setIntoId} autoCapitalize="none" />:null}
      </AdminSection> : null}
      <AdminNotice tone="warn" title="Review before acting">Withholding removes this canonical place and its merged aliases from public place results. Its business opening status and retained reports are separate.</AdminNotice>
      <Text style={adminLook.body}>The report stays open. No person receives an account sanction or Trust penalty.</Text>
      {intent ? <AdminPanel>
        <Text style={adminLook.title}>{inWords(intent.action)}</Text>
        <AdminFacts selectable facts={[['Place', intent.placeId], intent.intoId && ['Goes into', intent.intoId], ['Reason', intent.reason]]} />
      </AdminPanel> : null}
      {context ? <AdminPanel>
        <Text selectable style={adminLook.title}>{context.name}</Text>
        <AdminFacts selectable facts={[
          ['Status', <StatusWord key="status" state={context.status} />], ['Moderation', <StatusWord key="moderation" state={context.moderationStatus} />],
          context.destinationName && ['Goes into', context.destinationName], action==='unmerge' && ['Restored lifecycle', String(context.restoreStatus)],
        ]} />
      </AdminPanel> : null}
      {busy || adminLoading ? <AdminLoading label="Loading" rows={1} /> : null}
      {error ? <AdminLine tone="bad" alert>{error}</AdminLine> : null}
      {done ? <AdminNotice tone="good">Action recorded. Return to the queue to review the report’s outcome.</AdminNotice> : null}
      <AdminActions>
        {done ? <AdminButton large tone="primary" icon={Flag} label="Return to reports" onPress={() => router.replace('/admin/moderation-reports')} /> : null}
        {context && !busy && !done ? <AdminButton large tone={chosenAction === 'restore' || chosenAction === 'unmerge' ? 'primary' : 'destroy'} icon={chosenAction === 'withhold' ? Ban : undefined} label={`${label}…`} onPress={() => setPrompt(true)} /> : null}
        {intent && !busy ? <AdminButton large tone="primary" icon={RefreshCw} label="Retry same place action" onPress={() => { if (request.current) void submit(request.current, intent); }} /> : null}
        {!intent && error && !busy ? <AdminButton large tone="primary" icon={RefreshCw} label="Reload context" onPress={() => setAttempt(value => value + 1)} /> : null}
      </AdminActions>
    </AdminScroll>
    <ReasonPromptModal visible={prompt} title={label} about={context?.name} destructive
      message="Enter the reason for the linked moderation record." confirmLabel={label}
      onCancel={() => setPrompt(false)} onSubmit={reason => {
        setPrompt(false);
        const current = request.current;
        if (!current?.isCurrent() || !context) return;
        try { void submit(current, confirmPlaceGovernance(current, context, reason)); }
        catch (cause) { setError(staffErrorCopy(cause, 'Confirmation unavailable.')); }
      }} />
  </AdminPage>;
}
