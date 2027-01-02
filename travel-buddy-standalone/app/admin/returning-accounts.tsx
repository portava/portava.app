/** New accounts of somebody who was banned before. The worst offences, and a phone number that fits, wait here for the
 * team. Which account it was before is not said: that one is deleted, or somebody else's. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, type ScrollView } from 'react-native';
import { Ban, Check, UserRound } from 'lucide-react-native';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts.tsx';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminPanel, AdminRecord, AdminScroll, StatusWord, adminLook, type AdminTone,
} from '../../src/components/admin/AdminKit.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import { decideReturningAccount, listReturningAccounts, offenceOf, type ReturningAccount, type ReturningDecision } from '../../src/services/adminReturningAccounts.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const HOLD: Record<ReturningAccount['hold'], string> = {
  none: 'Can use everything meanwhile.', limited: 'Cannot host, send messages, or join private or nearby plans meanwhile.', account: 'Cannot use the app meanwhile.',
};
const STATE: Record<ReturningAccount['state'], string> = { open: 'Waits for a decision', started: 'Began with a low score', let_in: 'Let in with a low score', not_them: 'Was somebody else', kept_out: 'Banned again' };
const STATE_TONE: Record<ReturningAccount['state'], AdminTone> = { open: 'wait', started: 'on', let_in: 'good', not_them: 'good', kept_out: 'bad' };
const ASK: Record<ReturningDecision, { label: string; what: (start: number) => string; done: string }> = {
  let_in: { label: 'Let in', what: start => `The account opens and begins with a trust score of ${start}. The person is told.`, done: 'Let in with a low score.' },
  not_them: { label: 'Somebody else', what: () => 'The account opens like every new one, without a low score.', done: 'The account is open like every new one.' },
  keep_out: { label: 'Ban again', what: () => 'The new account is banned for the same offence.', done: 'The new account is banned.' },
};

export default function ReturningAccountsScreen() {
  const pending = useRequireAdmin(), { isAuthed, role } = useSession(), scope = usePrivateSurfaceKey();
  return <ConsolePage title="Back after a ban" subtitle="New accounts of people who were banned before">
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' ? <Accounts key={scope} /> : null}
  </ConsolePage>;
}

function Accounts() {
  const [owner] = useState(captureMessagingOwnerRequest);
  return owner ? <List owner={owner} /> : <AdminEmpty message="Sign in again to see this list." />;
}

function List({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), asked = useRef(0), busy = useRef(false), list = useRef<ScrollView>(null);
  const [state, setState] = useState<'open' | 'decided'>('open'), [rows, setRows] = useState<ReturningAccount[]>([]), [page, setPage] = useState(1), [more, setMore] = useState(false);
  const [works, setWorks] = useState<'yes' | 'off' | 'no_key'>('yes'), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ row: ReturningAccount; decision: ReturningDecision } | null>(null), [reason, setReason] = useState(''), [saving, setSaving] = useState(false);
  const session = { owner, isCurrent: () => alive.current };

  async function load(of: 'open' | 'decided', at = 1) {
    const mine = ++asked.current; setLoading(true); setError(null);
    const result = await listReturningAccounts(of, at, session);
    if (!alive.current || mine !== asked.current) return;
    setLoading(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'The list could not be loaded.')); return; }
    setRows(before => at === 1 ? result.data.accounts : [...new Map([...before, ...result.data.accounts].map(row => [row.id, row])).values()]);
    setPage(at); setMore(result.data.more); setWorks(!result.data.enabled ? 'off' : result.data.ready ? 'yes' : 'no_key');
  }
  useEffect(() => { alive.current = true; void load('open'); return () => { alive.current = false; }; }, []);
  const show = (of: 'open' | 'decided') => { if (busy.current) return; setState(of); setRows([]); setPicked(null); setNotice(null); void load(of); };

  async function confirm() {
    if (!picked || busy.current || reason.trim().length < 3) return;
    busy.current = true; setSaving(true); setError(null); setNotice(null);
    const result = await decideReturningAccount(picked.row.id, picked.decision, reason.trim(), session);
    if (!alive.current) return;
    busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'The decision was not carried out.')); return; }
    setRows(before => before.filter(row => row.id !== picked.row.id)); setNotice(ASK[picked.decision].done); setPicked(null); setReason('');
  }

  return <AdminScroll ref={list}>
    <AdminFilters value={state} onChange={show} disabled={saving} choices={[{ key: 'open', label: 'Waiting' }, { key: 'decided', label: 'Decided' }]} />
    {works !== 'yes' ? <AdminNotice tone="warn" testID="returning-not-working">{works === 'off' ? 'This is switched off. Nobody is recognised.' : 'The key is missing on the server. Nobody new is recognised.'}</AdminNotice> : null}
    {notice ? <AdminNotice tone="good" polite>{notice}</AdminNotice> : null}
    {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setPicked(null); void load(state); } }} /> : null}
    {picked ? <AdminPanel testID="returning-confirmation">
      <Text style={adminLook.title}>{ASK[picked.decision].label}: {nameOf(picked.row)}?</Text>
      <Text style={adminLook.body}>{ASK[picked.decision].what(offenceOf(picked.row.offence).start)}</Text>
      <AdminField label="Reason" placeholder="Why" value={reason} onChangeText={setReason} multiline maxLength={1000} editable={!saving} />
      <AdminActions>
        <AdminButton label={saving ? 'Saving…' : 'Confirm'} busy={saving} tone={picked.decision === 'keep_out' ? 'destroy' : 'primary'} disabled={saving || reason.trim().length < 3} onPress={() => { void confirm(); }} />
        <AdminButton label="Cancel" disabled={saving} onPress={() => { setPicked(null); setReason(''); }} />
      </AdminActions>
    </AdminPanel> : null}
    {rows.length || loading || error || works === 'off' ? null : <AdminEmpty message={state === 'open' ? 'Nobody waits for a decision.' : 'Nothing was decided yet.'} />}
    {rows.map(item => <AdminRecord key={item.id} testID={`returning-${item.id}`} title={nameOf(item)}
      status={<StatusWord tone={STATE_TONE[item.state]} label={state === 'open' ? STATE.open : `${STATE[item.state]}${item.start_score === null ? '' : ` (${item.start_score})`}`} />}
      side={<AdminFacts facts={[['New account from', dayOnly(item.created_at)]]} />}
      decision={state === 'open' ? <AdminActions>
        {(['let_in', 'not_them', 'keep_out'] as const).map(decision => <AdminButton key={decision} label={ASK[decision].label} icon={ICON[decision]} tone={decision === 'keep_out' ? 'danger' : 'neutral'} disabled={saving} testID={`${decision}-${item.id}`}
          onPress={() => { if (busy.current) return; setPicked({ row: item, decision }); setReason(''); setError(null); setNotice(null); list.current?.scrollTo({ y: 0, animated: true }); }} />)}
      </AdminActions> : null}>
      <Text style={adminLook.bodyStrong}>Banned before for: {offenceOf(item.offence).label}</Text>
      <Text style={adminLook.body}>{item.matched_on === 'email' ? 'The same email address.' : 'The same phone number. Numbers are passed on, so it can be somebody else.'}</Text>
      {state === 'open' ? <Text style={adminLook.meta}>{HOLD[item.hold]}</Text> : null}
    </AdminRecord>)}
    {loading ? <AdminLoading /> : more ? <AdminActions><AdminButton label="Load more" disabled={saving} onPress={() => { void load(state, page + 1); }} /></AdminActions> : null}
  </AdminScroll>;
}
const ICON = { let_in: Check, not_them: UserRound, keep_out: Ban };
const nameOf = (row: ReturningAccount) => row.display_name ?? (row.handle ? `@${row.handle}` : `${row.user_id.slice(0, 8)}…`);
