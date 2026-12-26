/** New accounts whose contact details fit an earlier ban. A match changes nothing for the person: somebody of the team looks at the
 * earlier ruling, decides that it is somebody else, that nothing has to happen, or restricts single features for a short time. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import { decideReturningAccount, listReturningAccounts, offenceLabel, type ReturningAccount, type ReturningDecision } from '../../src/services/adminReturningAccounts.ts';
import { restrictFromMatch } from '../../src/services/fiveMarkets.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';

const STATE: Record<ReturningAccount['state'], string> = { review: 'Waits for a look', not_them: 'Was somebody else', no_action: 'Nothing had to happen', restricted: 'Restricted for a time' };
const ASK: Record<ReturningDecision, { label: string; what: string; done: string }> = {
  not_them: { label: 'Somebody else', what: 'The match ends, and it does not come back.', done: 'Noted: somebody else.' },
  no_action: { label: 'Nothing needed', what: 'It is the same person, and nothing has to happen.', done: 'Noted: nothing needed.' },
};
const FEATURES = [{ value: 'hosting', label: 'Hosting' }, { value: 'messaging', label: 'Messages' }, { value: 'private_plan_access', label: 'Private plans' }, { value: 'location_plan_join', label: 'Nearby plans' }] as const;
const SHORTEST = 20;

export default function ReturningAccountsScreen() {
  const pending = useRequireAdmin(), { isAuthed, role } = useSession(), scope = usePrivateSurfaceKey(), insets = useSafeAreaInsets();
  return <View style={[a.screen, { paddingTop: insets.top }]}>
    <AdminHeader title="Back after a ban" subtitle="Contact details that fit an earlier ban" />
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' ? <Accounts key={scope} /> : null}
  </View>;
}
function Accounts() {
  const [owner] = useState(captureMessagingOwnerRequest);
  return owner ? <List owner={owner} /> : <AdminEmpty message="Sign in again to see this list." />;
}
type Picked = { row: ReturningAccount; decision: ReturningDecision | 'restrict' };
const EMPTY = { reason: '', facts: '', corroboration: '', features: [] as string[], days: '3', read: false, heard: false, urgent: false };

function List({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), asked = useRef(0), busy = useRef(false);
  const [state, setState] = useState<'open' | 'decided'>('open'), [rows, setRows] = useState<ReturningAccount[]>([]), [page, setPage] = useState(1), [more, setMore] = useState(false);
  const [works, setWorks] = useState<'yes' | 'off' | 'no_key'>('yes'), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [form, setForm] = useState(EMPTY), [saving, setSaving] = useState(false);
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
  const pick = (next: Picked | null) => { if (busy.current) return; setPicked(next); setForm(EMPTY); setError(null); setNotice(null); };

  const days = /^\d{1,2}$/.test(form.days) ? Number(form.days) : 0, long = (text: string) => text.trim().length >= SHORTEST;
  const complete = picked !== null && long(form.reason) && (picked.decision !== 'restrict' || long(form.facts) && long(form.corroboration) && form.features.length > 0 && days >= 1 && days <= 14 && form.read && (form.heard || form.urgent));
  async function confirm() {
    if (!picked || !complete || busy.current) return;
    busy.current = true; setSaving(true); setError(null); setNotice(null); const { row, decision } = picked;
    const result = decision === 'restrict'
      ? await restrictFromMatch({ userId: row.user_id, matchId: row.id, features: form.features, hours: days * 24, reasons: form.reason.trim(), facts: form.facts.trim(), corroboration: form.corroboration.trim(), earlierRulingRead: form.read, personHeard: form.heard, urgent: form.urgent }, session)
      : await decideReturningAccount(row.id, decision, form.reason.trim(), session);
    if (!alive.current) return;
    busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'It was not carried out.')); return; }
    setRows(before => before.filter(each => each.id !== row.id)); setNotice(decision === 'restrict' ? 'Restricted. The person was told why and how to object.' : ASK[decision].done); setPicked(null); setForm(EMPTY);
  }
  const box = (label: string, on: boolean, flip: () => void) => <Pressable key={label} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: on, disabled: saving }} disabled={saving} onPress={flip} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={a.label}>{on ? '☑' : '☐'} {label}</Text></Pressable>;
  const field = (label: string, value: string, change: (text: string) => void, lines = true) => <TextInput accessibilityLabel={label} placeholder={label} value={value} onChangeText={change} multiline={lines} keyboardType={lines ? 'default' : 'number-pad'} maxLength={lines ? 2000 : 2} editable={!saving} style={a.input} />;

  return <FormScrollView contentContainerStyle={a.body} automaticallyAdjustKeyboardInsets>
    <View style={a.row}>
      <AdminButton label="Waiting" tone={state === 'open' ? 'primary' : 'neutral'} disabled={saving} onPress={() => show('open')} />
      <AdminButton label="Decided" tone={state === 'decided' ? 'primary' : 'neutral'} disabled={saving} onPress={() => show('decided')} />
    </View>
    {works !== 'yes' ? <Text style={a.formError} testID="returning-not-working">{works === 'off' ? 'This is switched off. Nobody is compared.' : 'The key is missing on the server. Nobody new is compared.'}</Text> : null}
    {notice ? <Text style={a.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setPicked(null); void load(state); } }} /> : null}
    {picked ? <View style={a.card} testID="returning-confirmation">
      <Text style={a.cardTitle}>{picked.decision === 'restrict' ? 'Restrict' : ASK[picked.decision].label}: {nameOf(picked.row)}?</Text>
      <Text style={a.meta}>{picked.decision === 'restrict' ? 'The match alone is not enough. The person reads the reason and the facts, so name nobody else.' : ASK[picked.decision].what}</Text>
      {field('Reason', form.reason, reason => setForm(was => ({ ...was, reason })))}
      {picked.decision === 'restrict' ? <>
        {field('Facts the person may read', form.facts, facts => setForm(was => ({ ...was, facts })))}
        {field('What supports the match (team only)', form.corroboration, corroboration => setForm(was => ({ ...was, corroboration })))}
        {FEATURES.map(({ value, label }) => box(label, form.features.includes(value), () => setForm(was => ({ ...was, features: was.features.includes(value) ? was.features.filter(each => each !== value) : [...was.features, value] }))))}
        {field('Days, 14 at most', form.days, days => setForm(was => ({ ...was, days })), false)}
        {box('I have read the earlier ruling', form.read, () => setForm(was => ({ ...was, read: !was.read })))}
        {box('The person has explained it', form.heard, () => setForm(was => ({ ...was, heard: !was.heard })))}
        {box('It is urgent, there was no time to ask', form.urgent, () => setForm(was => ({ ...was, urgent: !was.urgent })))}
      </> : null}
      <View style={a.row}>
        <AdminButton label={saving ? 'Saving…' : 'Confirm'} tone={picked.decision === 'restrict' ? 'danger' : 'primary'} disabled={saving || !complete} onPress={() => { void confirm(); }} />
        <AdminButton label="Cancel" disabled={saving} onPress={() => pick(null)} />
      </View>
    </View> : null}
    {rows.length || loading || error || works === 'off' ? null : <AdminEmpty message={state === 'open' ? 'Nobody waits for a look.' : 'Nothing was decided yet.'} />}
    {rows.map(item => <View key={item.id} style={a.card} testID={`returning-${item.id}`}>
      <Text style={a.cardTitle}>{nameOf(item)}</Text>
      <Text style={a.meta}>{item.matched_on === 'email' ? 'The same email address.' : 'The same phone number. Numbers are passed on, so it can be somebody else.'}</Text>
      {item.case ? <Text style={a.meta}>Earlier ruling: {offenceLabel(item.case.offence)}, {day(item.case.decided_at)}. {item.case.finding ?? ''} Evidence: {item.case.evidence_ref ?? 'none kept'}</Text> : null}
      <Text style={item.overdue ? a.formError : a.meta}>{state === 'open' ? `${item.overdue ? 'LATE. ' : ''}Look by ${day(item.look_due_at)}. Nothing has changed for them.` : `${STATE[item.state]} · ${day(item.decided_at ?? item.created_at)}`}</Text>
      {state === 'open' ? <View style={a.row}>
        {(['not_them', 'no_action'] as const).map(decision => <AdminButton key={decision} label={ASK[decision].label} disabled={saving} testID={`${decision}-${item.id}`} onPress={() => pick({ row: item, decision })} />)}
        <AdminButton label="Restrict" tone="danger" disabled={saving} testID={`restrict-${item.id}`} onPress={() => pick({ row: item, decision: 'restrict' })} />
      </View> : null}
    </View>)}
    {loading ? <AdminLoading /> : more ? <AdminButton label="Load more" disabled={saving} onPress={() => { void load(state, page + 1); }} /> : null}
  </FormScrollView>;
}
const day = (at: string) => new Date(at).toLocaleDateString();
const nameOf = (row: ReturningAccount) => row.display_name ?? (row.handle ? `@${row.handle}` : `${row.user_id.slice(0, 8)}…`);
