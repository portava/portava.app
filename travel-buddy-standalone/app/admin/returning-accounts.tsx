/** New accounts whose contact details fit an earlier ban. A match changes nothing for the person: somebody of the team looks at the
 * earlier ruling, asks the person, and decides that it is somebody else, that nothing has to happen, or restricts single features
 * for a short time. Under Cases: which bans may be matched at all. Two people decide that for each one. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import { askReturningAccount, BAN_OFFENCES, banStillRight, confirmSafetyCase, decideReturningAccount, endSafetyCase, listBansToReview, listReturningAccounts, listSafetyCases, offenceLabel, proposeSafetyCase, type OldBan, type ReturningAccount, type ReturningDecision, type SafetyCase } from '../../src/services/adminReturningAccounts.ts';
import { MARKET_NAMES, restrictFromMatch } from '../../src/services/fiveMarkets.ts';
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
const EMPTY = { reason: '', facts: '', corroboration: '', features: [] as string[], days: '3', read: false, urgent: false };

function List({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), asked = useRef(0), busy = useRef(false);
  const [cases, setCases] = useState(false), [loadedAt, setLoadedAt] = useState(0), [state, setState] = useState<'open' | 'decided'>('open'), [rows, setRows] = useState<ReturningAccount[]>([]), [page, setPage] = useState(1), [more, setMore] = useState(false);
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
    setLoadedAt(Date.now()); setPage(at); setMore(result.data.more); setWorks(!result.data.enabled ? 'off' : result.data.ready ? 'yes' : 'no_key');
  }
  useEffect(() => { alive.current = true; void load('open'); return () => { alive.current = false; }; }, []);
  const show = (of: 'open' | 'decided') => { if (busy.current) return; setCases(false); setState(of); setRows([]); setPicked(null); setNotice(null); void load(of); };
  const pick = (next: Picked | null) => { if (busy.current) return; setPicked(next); setForm(EMPTY); setError(null); setNotice(null); };

  const days = /^\d{1,2}$/.test(form.days) ? Number(form.days) : 0, long = (text: string) => text.trim().length >= SHORTEST;
  const complete = picked !== null && long(form.reason) && (picked.decision !== 'restrict' || long(form.facts) && long(form.corroboration) && form.features.length > 0 && days >= 1 && days <= 14 && form.read && (form.urgent || picked.row.explained_at !== null || askedLongAgo(picked.row, loadedAt)));
  async function confirm() {
    if (!picked || !complete || busy.current) return;
    busy.current = true; setSaving(true); setError(null); setNotice(null); const { row, decision } = picked;
    const result = decision === 'restrict'
      ? await restrictFromMatch({ userId: row.user_id, matchId: row.id, features: form.features, hours: days * 24, reasons: form.reason.trim(), facts: form.facts.trim(), corroboration: form.corroboration.trim(), earlierRulingRead: form.read, urgent: form.urgent }, session)
      : await decideReturningAccount(row.id, decision, form.reason.trim(), session);
    if (!alive.current) return;
    busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'It was not carried out.')); return; }
    setRows(before => before.filter(each => each.id !== row.id)); setNotice(decision === 'restrict' ? 'Restricted. The person was told why and how to object.' : ASK[decision].done); setPicked(null); setForm(EMPTY);
  }
  async function ask(row: ReturningAccount) {
    if (busy.current) return; busy.current = true; setSaving(true); setError(null); setNotice(null); const result = await askReturningAccount(row.id, session); if (!alive.current) return; busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'The person was not asked.')); return; }
    setRows(before => before.map(each => (each.id === row.id ? { ...each, asked_at: new Date().toISOString() } : each))); setNotice('The person was asked. They have 72 hours, and nothing changes for them.');
  }
  const box = (label: string, on: boolean, flip: () => void) => <Pressable key={label} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: on, disabled: saving }} disabled={saving} onPress={flip} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={a.label}>{on ? '☑' : '☐'} {label}</Text></Pressable>;
  const field = (label: string, value: string, change: (text: string) => void, lines = true) => <TextInput accessibilityLabel={label} placeholder={label} value={value} onChangeText={change} multiline={lines} keyboardType={lines ? 'default' : 'number-pad'} maxLength={lines ? 2000 : 2} editable={!saving} style={a.input} />;

  return <FormScrollView contentContainerStyle={a.body} automaticallyAdjustKeyboardInsets>
    <View style={a.row}>
      <AdminButton label="Waiting" tone={!cases && state === 'open' ? 'primary' : 'neutral'} disabled={saving} onPress={() => show('open')} />
      <AdminButton label="Decided" tone={!cases && state === 'decided' ? 'primary' : 'neutral'} disabled={saving} onPress={() => show('decided')} />
      <AdminButton label="Cases" tone={cases ? 'primary' : 'neutral'} disabled={saving} onPress={() => { if (!busy.current) { setPicked(null); setNotice(null); setCases(true); } }} />
    </View>
    {cases ? <Cases owner={owner} /> : <>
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
        <Text style={a.meta}>{picked.row.explanation ? `The person says: ${picked.row.explanation}` : askedLongAgo(picked.row, loadedAt) ? 'The person was asked and did not answer within 72 hours.' : 'The person has not answered. Ask first, unless it is urgent.'}</Text>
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
      {state === 'open' && item.asked_at ? <Text style={a.meta}>{item.explanation ? `They say: ${item.explanation}` : `Asked on ${day(item.asked_at)}. No answer yet.`}</Text> : null}
      {state === 'open' ? <View style={a.row}>
        {item.asked_at ? null : <AdminButton label="Ask the person" disabled={saving} testID={`ask-${item.id}`} onPress={() => { void ask(item); }} />}
        {(['not_them', 'no_action'] as const).map(decision => <AdminButton key={decision} label={ASK[decision].label} disabled={saving} testID={`${decision}-${item.id}`} onPress={() => pick({ row: item, decision })} />)}
        <AdminButton label="Restrict" tone="danger" disabled={saving} testID={`restrict-${item.id}`} onPress={() => pick({ row: item, decision: 'restrict' })} />
      </View> : null}
    </View>)}
    {loading ? <AdminLoading /> : more ? <AdminButton label="Load more" disabled={saving} onPress={() => { void load(state, page + 1); }} /> : null}
    </>}
  </FormScrollView>;
}
const NEW = { userId: '', market: '', offence: '', finding: '', authority: '', evidenceRef: '', noticeGivenAt: '' };
type Step = { row: SafetyCase; what: 'confirm' | 'overturned' | 'mistaken_identity' } | { ban: OldBan };
function Cases({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), busy = useRef(false), session = { owner, isCurrent: () => alive.current };
  const [rows, setRows] = useState<SafetyCase[] | null>(null), [loadedAt, setLoadedAt] = useState(0), [bans, setBans] = useState<OldBan[]>([]), [enabled, setEnabled] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [step, setStep] = useState<Step | null>(null), [note, setNote] = useState(''), [making, setMaking] = useState(false), [form, setForm] = useState(NEW), [saving, setSaving] = useState(false);
  async function load() {
    const [proposed, active, old] = await Promise.all([listSafetyCases('proposed', session), listSafetyCases('active', session), listBansToReview(session)]); if (!alive.current) return;
    if (!proposed.ok || !active.ok || !old.ok) { setError('The cases could not be loaded.'); return; } setError(null); setEnabled(proposed.data.enabled); setRows([...proposed.data.cases, ...active.data.cases]); setBans(old.data.bans); setLoadedAt(Date.now());
  }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  async function run(act: () => ReturnType<typeof confirmSafetyCase>, done: string) {
    if (busy.current) return; busy.current = true; setSaving(true); setError(null); setNotice(null); const result = await act(); if (!alive.current) return; busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'It was not carried out.')); return; } setNotice(done); setStep(null); setNote(''); setMaking(false); setForm(NEW); void load();
  }
  const day_ = /^\d{4}-\d{2}-\d{2}$/.test(form.noticeGivenAt.trim()) && !Number.isNaN(Date.parse(`${form.noticeGivenAt.trim()}T00:00:00Z`)), complete = form.userId.trim().length === 36 && form.market && form.offence && form.finding.trim().length >= SHORTEST && form.authority.trim().length >= 5 && form.evidenceRef.trim().length >= 3 && day_;
  const field = (key: keyof typeof NEW, label: string) => <TextInput key={key} accessibilityLabel={label} placeholder={label} value={form[key]} onChangeText={text => setForm(was => ({ ...was, [key]: text }))} multiline autoCapitalize="none" maxLength={2000} editable={!saving} style={a.input} />;
  const choice = (key: 'market' | 'offence', options: readonly { value: string; label: string }[]) => <View style={a.row}>{options.map(({ value, label }) => <AdminButton key={value} label={label} tone={form[key] === value ? 'primary' : 'neutral'} disabled={saving} onPress={() => setForm(was => ({ ...was, [key]: value }))} />)}</View>;
  return <>
    <Text style={a.meta}>Only a ban with a confirmed case is matched: 90 days for spam, one year for repeated harm, two years for severe harm, counted from the decision.</Text>
    {enabled ? null : <Text style={a.formError} testID="cases-off">This is switched off. No case can be made.</Text>}{notice ? <Text style={a.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}{error ? <AdminError message={error} onRetry={() => { void load(); }} /> : null}
    {making ? <View style={a.card} testID="new-case"><Text style={a.cardTitle}>A case for a ban that is in force</Text>{field('userId', 'Number of the banned account')}{choice('market', Object.entries(MARKET_NAMES).map(([value, label]) => ({ value, label })))}{choice('offence', BAN_OFFENCES.filter(({ value }) => value !== 'other'))}{field('finding', 'What was found')}{field('authority', 'By which rule')}{field('evidenceRef', 'Where the evidence is')}{field('noticeGivenAt', 'When the person was told, as 2026-12-31')}
      <View style={a.row}><AdminButton label={saving ? 'Saving…' : 'Propose'} tone="primary" disabled={saving || !complete} onPress={() => { void run(() => proposeSafetyCase({ ...form, userId: form.userId.trim(), noticeGivenAt: `${form.noticeGivenAt.trim()}T00:00:00Z` }, session), 'Proposed. Somebody else has to confirm it.'); }} /><AdminButton label="Cancel" disabled={saving} onPress={() => setMaking(false)} /></View></View> : <AdminButton label="New case" disabled={saving || !enabled} onPress={() => { setMaking(true); setStep(null); }} />}
    {step ? <View style={a.card} testID="case-confirmation"><Text style={a.cardTitle}>{'ban' in step ? `This ban is still right: ${nameOfBan(step.ban)}?` : <>{step.what === 'confirm' ? 'Confirm' : step.what === 'overturned' ? 'The ruling was wrong' : 'It was somebody else'}: {step.row.case_ref}?</>}</Text><Text style={a.meta}>{'ban' in step ? 'Read the reason and the evidence again. If it is not right any more, lift the ban under User moderation.' : step.what === 'confirm' ? 'Read the ruling and the evidence, and write down what you saw.' : 'Everything that came from it ends at once, and this ban is not matched again.'}</Text>
      {'ban' in step || step.what === 'confirm' ? <TextInput accessibilityLabel="What you looked at" placeholder="What you looked at" value={note} onChangeText={setNote} multiline maxLength={1000} editable={!saving} style={a.input} /> : null}
      <View style={a.row}><AdminButton label={saving ? 'Saving…' : 'Confirm'} tone="primary" disabled={saving || (('ban' in step || step.what === 'confirm') && note.trim().length < SHORTEST)} onPress={() => { if ('ban' in step) { const { ban } = step; void run(() => banStillRight(ban.user_id, note.trim(), session), 'Noted. The next look is in six months.'); return; } const { row, what } = step; void run(() => (what === 'confirm' ? confirmSafetyCase(row.case_ref, note.trim(), session) : endSafetyCase(row.case_ref, what, session)), what === 'confirm' ? 'Confirmed.' : 'Ended.'); }} /><AdminButton label="Cancel" disabled={saving} onPress={() => setStep(null)} /></View></View> : null}
    {bans.length > 0 ? <Text style={a.sectionTitle}>Bans nobody has looked at for six months</Text> : null}
    {bans.map(ban => <View key={ban.user_id} style={a.card} testID={`ban-${ban.user_id}`}><Text style={a.cardTitle}>{nameOfBan(ban)}, since {day(ban.banned_at)}</Text><Text style={a.meta}>{ban.reason ?? 'No reason was written down.'}{ban.last_look ? ` Last look on ${day(ban.last_look)}: ${ban.last_note ?? ''}` : ''}</Text>
      <AdminButton label="Look at it" disabled={saving} testID={`look-${ban.user_id}`} onPress={() => { setStep({ ban }); setNote(''); setMaking(false); }} /></View>)}
    {rows === null && !error ? <AdminLoading /> : null}{rows?.length === 0 ? <AdminEmpty message="There is no case." /> : null}
    {rows?.map(row => <View key={row.case_ref} style={a.card} testID={`case-${row.case_ref}`}>
      <Text style={a.cardTitle}>{row.case_ref} · {offenceLabel(row.offence)} · {row.state === 'proposed' ? 'waits for a second person' : `matched until ${day(row.expires_at)}`}</Text><Text style={a.meta}>{row.finding} By: {row.authority}. Evidence: {row.evidence_ref}. Decided on {day(row.decided_at)}.</Text>
      {row.state === 'active' && row.review_due_at ? <Text style={Date.parse(row.review_due_at) - loadedAt < 14 * 86_400_000 ? a.formError : a.meta}>Somebody has to look again by {day(row.review_due_at)}. Otherwise it ends.</Text> : null}
      <View style={a.row}>{row.proposed_by_me ? <Text style={a.meta}>You proposed it. Somebody else has to look.</Text> : <AdminButton label={row.state === 'proposed' ? 'Confirm' : 'Looked at again'} disabled={saving} testID={`confirm-${row.case_ref}`} onPress={() => { setStep({ row, what: 'confirm' }); setNote(''); setMaking(false); }} />}
        <AdminButton label="The ruling was wrong" disabled={saving} testID={`overturned-${row.case_ref}`} onPress={() => setStep({ row, what: 'overturned' })} /><AdminButton label="It was somebody else" disabled={saving} testID={`mistaken-${row.case_ref}`} onPress={() => setStep({ row, what: 'mistaken_identity' })} /></View>
    </View>)}
  </>;
}
/** `now`: when the list was loaded. The server counts for itself. */
const askedLongAgo = (row: ReturningAccount, now: number) => row.asked_at !== null && now - Date.parse(row.asked_at) >= 72 * 3_600_000;
const day = (at: string) => new Date(at).toLocaleDateString();
const nameOfBan = (ban: OldBan) => (ban.handle ? `@${ban.handle}` : `${ban.user_id.slice(0, 8)}…`);
const nameOf = (row: ReturningAccount) => row.display_name ?? (row.handle ? `@${row.handle}` : `${row.user_id.slice(0, 8)}…`);
