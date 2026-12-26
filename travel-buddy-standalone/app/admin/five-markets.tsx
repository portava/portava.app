/** The five planned countries for the team: what still has to be confirmed (NO-GO until nothing is), and what waits for somebody.
 * Nothing can be switched on from here, and nothing here sends a report to an authority. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import type { AdminApiResult } from '../../src/services/adminApi.ts';
import { answerReview, checkBuddy, copyHoldFiles, giveEndingNotice, legalHolds, lookAtReview, MARKET_NAMES, marketReadiness, openIncident, openIncidents, openRequests, openReviews, placeHold, preserveIncident, stepHold, stepIncident, stepRequest, withdrawEndingNotice, type Hold, type Incident, type PrivacyRequest, type Readiness, type SafetyReview } from '../../src/services/fiveMarkets.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';

const TABS = [{ value: 'missing', label: 'What is missing' }, { value: 'reviews', label: 'Objections' }, { value: 'requests', label: 'Data requests' }, { value: 'children', label: 'Child safety' }, { value: 'holds', label: 'Legal holds' }, { value: 'forms', label: 'Forms' }] as const;
type Tab = (typeof TABS)[number]['value'];
const FEATURE: Record<string, string> = { returning_review: 'Matches with earlier bans', safety_review: 'Restrictions and objections', retention: 'Taking out old records', account_deletion: 'Deleting accounts', privacy_requests: 'Data requests', child_safety: 'Child safety desk', payments: 'Payments' };
const BY: Record<string, string> = { legal: 'lawyer', provider: 'payment provider', registration: 'authority', operations: 'our team' };
const KIND: Record<string, string> = { appeal: 'Objection', urgent_check: 'Second look at an urgent restriction', contact: 'Number or email changed hands', danger: 'DANGER' };
type Loaded = { tab: 'missing'; data: Readiness } | { tab: 'reviews'; enabled: boolean; rows: SafetyReview[] } | { tab: 'requests'; enabled: boolean; rows: PrivacyRequest[] } | { tab: 'children'; enabled: boolean; rows: Incident[]; contacts: { market: keyof typeof MARKET_NAMES; authority: string; channel: string }[] } | { tab: 'holds'; rows: Hold[] } | { tab: 'forms' };
/** One thing to fill in. `options`: a choice instead of words. `least`: how many letters it needs, 0 when it can stay empty. */
interface Field { key: string; label: string; least: number; options?: readonly string[] }
type Values = Record<string, string>;
/** What is asked before something is carried out. `least`: how many letters the words need, 0 for none. */
interface Ask { title: string; what: string; least: number; label: string; fields?: readonly Field[]; danger?: boolean; run: (words: string, values: Values) => Promise<AdminApiResult<true>>; done: string }
const MARKET_CODES = Object.keys(MARKET_NAMES), PERSON: Field = { key: 'userId', label: 'Number of the account', least: 36 }, COUNTRY: Field = { key: 'market', label: 'Country', least: 2, options: MARKET_CODES };
const whole = (text: string | undefined) => (/^\d{1,3}$/.test((text ?? '').trim()) ? Number(text) : 0), list = (text: string | undefined) => (text ?? '').split(/[\s,]+/).filter(Boolean);
/** The words the server knows for them (routes/privacyRequests.ts). */
const HELD_IN = ['member_reports', 'older_reports', 'messages', 'posts', 'uploads', 'events', 'bookings', 'payments'] as const;

export default function FiveMarketsScreen() {
  const pending = useRequireAdmin(), { isAuthed, role } = useSession(), scope = usePrivateSurfaceKey(), insets = useSafeAreaInsets();
  return <View style={[a.screen, { paddingTop: insets.top }]}>
    <AdminHeader title="Five countries" subtitle={Object.values(MARKET_NAMES).join(', ')} />
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' ? <Desk key={scope} /> : null}
  </View>;
}
function Desk() { const [owner] = useState(captureMessagingOwnerRequest); return owner ? <Work owner={owner} /> : <AdminEmpty message="Sign in again to see this." />; }
const when = (at: string) => new Date(at).toLocaleString();

function Work({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), turn = useRef(0), busy = useRef(false), session = { owner, isCurrent: () => alive.current };
  const [tab, setTab] = useState<Tab>('missing'), [loaded, setLoaded] = useState<Loaded | null>(null), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [ask, setAsk] = useState<Ask | null>(null), [words, setWords] = useState(''), [values, setValues] = useState<Values>({}), [saving, setSaving] = useState(false);
  async function load(of: Tab) {
    const mine = ++turn.current; setLoaded(null); setError(null);
    const read = async (): Promise<AdminApiResult<Loaded>> => {
      if (of === 'missing') { const r = await marketReadiness(session); return r.ok ? { ok: true, data: { tab: of, data: r.data } } : r; }
      if (of === 'reviews') { const r = await openReviews(session); return r.ok ? { ok: true, data: { tab: of, enabled: r.data.enabled, rows: r.data.reviews } } : r; }
      if (of === 'requests') { const r = await openRequests(session); return r.ok ? { ok: true, data: { tab: of, enabled: r.data.enabled, rows: r.data.requests } } : r; }
      if (of === 'forms') return { ok: true, data: { tab: of } };
      if (of === 'holds') { const r = await legalHolds(session); return r.ok ? { ok: true, data: { tab: of, rows: r.data.holds } } : r; }
      const r = await openIncidents(session); return r.ok ? { ok: true, data: { tab: of, enabled: r.data.enabled, rows: r.data.incidents, contacts: r.data.contacts } } : r;
    };
    const result = await read(); if (!alive.current || mine !== turn.current) return;
    if (result.ok) setLoaded(result.data); else setError(staffErrorCopy(result.error, 'This could not be loaded.'));
  }
  useEffect(() => { alive.current = true; void load('missing'); return () => { alive.current = false; }; }, []);
  const show = (of: Tab) => { if (busy.current) return; setTab(of); setAsk(null); setNotice(null); void load(of); };
  const start = (next: Ask) => { if (busy.current) return; setAsk(next); setWords(''); setValues({}); setError(null); setNotice(null); };
  const filled = ask !== null && words.trim().length >= ask.least && (ask.fields ?? []).every(({ key, least }) => (values[key] ?? '').trim().length >= least);
  async function confirm() {
    if (!ask || busy.current || !filled) return; busy.current = true; setSaving(true); setError(null);
    const result = await ask.run(words.trim(), values); if (!alive.current) return; busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'It was not carried out.')); return; }
    setNotice(ask.done); setAsk(null); setWords(''); void load(tab);
  }
  const act = (label: string, next: Ask, testID?: string) => <AdminButton key={label} label={label} tone={next.danger ? 'danger' : 'neutral'} disabled={saving} testID={testID} onPress={() => start(next)} />;
  const off = <Text style={a.formError} testID="desk-off">This is switched off. Nothing new comes in until all five countries are confirmed.</Text>;

  return <FormScrollView contentContainerStyle={a.body} automaticallyAdjustKeyboardInsets>
    <View style={a.row}>{TABS.map(({ value, label }) => <AdminButton key={value} label={label} tone={tab === value ? 'primary' : 'neutral'} disabled={saving} onPress={() => show(value)} />)}</View>
    {notice ? <Text style={a.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setAsk(null); void load(tab); } }} /> : null}
    {ask ? <View style={a.card} testID="desk-confirmation">
      <Text style={a.cardTitle}>{ask.title}</Text><Text style={a.meta}>{ask.what}</Text>
      {(ask.fields ?? []).map(({ key, label, options }) => (options ? <View key={key}><Text style={a.label}>{label}</Text><View style={a.row}>{options.map(option => <AdminButton key={option} label={option} tone={values[key] === option ? 'primary' : 'neutral'} disabled={saving} onPress={() => setValues(was => ({ ...was, [key]: option }))} />)}</View></View>
        : <TextInput key={key} accessibilityLabel={label} placeholder={label} value={values[key] ?? ''} onChangeText={text => setValues(was => ({ ...was, [key]: text }))} multiline autoCapitalize="none" maxLength={2000} editable={!saving} style={a.input} />))}
      {ask.least > 0 ? <TextInput accessibilityLabel={ask.label} placeholder={ask.label} value={words} onChangeText={setWords} multiline maxLength={1000} editable={!saving} style={a.input} /> : null}
      <View style={a.row}><AdminButton label={saving ? 'Saving…' : 'Confirm'} tone={ask.danger ? 'danger' : 'primary'} disabled={saving || !filled} onPress={() => { void confirm(); }} /><AdminButton label="Cancel" disabled={saving} onPress={() => setAsk(null)} /></View>
    </View> : null}
    {!loaded && !error ? <AdminLoading /> : null}

    {loaded?.tab === 'missing' ? <>
      <Text style={a.sectionTitle} testID="desk-status">{loaded.data.status === 'ACTIVE' ? 'Everything is confirmed and switched on.' : 'NO-GO. Nothing of this may be switched on yet.'}</Text>
      {loaded.data.features.map(({ feature, state, missing }) => <View key={feature} style={a.card} testID={`missing-${feature}`}>
        <Text style={a.cardTitle}>{FEATURE[feature] ?? feature}: {state === 'on' ? 'on' : state === 'unknown' ? 'could not be read' : 'off'}</Text>
        <Text style={a.meta}>{missing.length === 0 ? 'Nothing is missing. The owner has to command it.' : `${missing.length} confirmations are missing.`}</Text>
        {[...new Set(missing.map(each => each.id))].map(id => { const of = missing.filter(each => each.id === id); return <Text key={id} style={a.meta}>• {of[0]!.what ?? id} ({BY[of[0]!.by]}: {of.map(each => each.market).join(', ')})</Text>; })}
      </View>)}
    </> : null}

    {loaded?.tab === 'reviews' ? <>
      {loaded.enabled ? null : off}{loaded.rows.length === 0 ? <AdminEmpty message="Nobody waits for an answer." /> : null}
      {loaded.rows.map(row => <View key={row.id} style={a.card} testID={`review-${row.id}`}>
        <Text style={row.overdue ? a.formError : a.cardTitle}>{row.overdue ? 'LATE. ' : ''}{KIND[row.kind]} · {row.reference}</Text>
        <Text style={a.meta}>{row.statement}</Text>
        {row.contact ? <Text style={a.meta}>Answer to: {row.contact}. Do not say whether an account exists.</Text> : null}
        {row.restriction ? <Text style={a.meta}>{row.restriction.case_number}: {row.restriction.features.join(', ')} until {when(row.restriction.ends_at)}. Why: {row.restriction.reasons} Facts: {row.restriction.facts}</Text> : null}
        <Text style={a.meta}>Look by {when(row.look_due_at)}, decide by {when(row.decide_due_at)}.</Text>
        <View style={a.row}>
          {row.first_look_at ? null : act('I am on it', { title: row.reference, what: 'The person was promised that somebody looks in time.', least: 0, label: '', run: () => lookAtReview(row.id, session), done: 'Noted.' })}
          {row.i_imposed_it ? <Text style={a.meta}>You decided this restriction. Somebody else has to answer.</Text> : row.restriction ? <>
            {act('Lift it', { title: `Lift the restriction ${row.restriction?.case_number ?? ''}?`, what: 'It ends at once. The person reads your reasons.', least: 20, label: 'Reasons', run: text => answerReview(row.id, 'lifted', text, false, session), done: 'Lifted.' }, `lift-${row.id}`)}
            {act('It was somebody else', { title: 'The match was about somebody else?', what: 'The restriction ends at once and the match does not come back. The person reads your reasons.', least: 20, label: 'Reasons', run: text => answerReview(row.id, 'lifted', text, true, session), done: 'Lifted. The match is gone.' }, `mistaken-${row.id}`)}
            {act('Keep it', { title: 'Keep the restriction?', what: 'It still ends by itself. The person reads your reasons.', least: 20, label: 'Reasons', danger: true, run: text => answerReview(row.id, 'kept', text, false, session), done: 'Kept.' }, `keep-${row.id}`)}
          </> : act('Answered', { title: `${row.reference} is answered?`, what: 'Answer the person first. Then write down what you did.', least: 20, label: 'What was done', run: text => answerReview(row.id, 'answered', text, false, session), done: 'Noted.' }, `answered-${row.id}`)}
        </View>
      </View>)}
    </> : null}

    {loaded?.tab === 'requests' ? <>
      {loaded.enabled ? null : off}{loaded.rows.length === 0 ? <AdminEmpty message="No request is open." /> : null}
      {loaded.rows.map(row => <View key={row.id} style={a.card} testID={`request-${row.id}`}>
        <Text style={row.overdue ? a.formError : a.cardTitle}>{row.overdue ? 'LATE. ' : ''}{row.kind} · {MARKET_NAMES[row.market]} · {row.reference}</Text>
        {row.statement ? <Text style={a.meta}>{row.statement}</Text> : null}
        <Text style={a.meta}>{row.answered_at ? 'Answered.' : `First answer by ${when(row.answer_due_at)}.`} Done by {when(row.done_due_at)}. An open report does not stop this.</Text>
        <View style={a.row}>
          {row.answered_at ? null : act('Tell them it arrived', { title: row.reference, what: 'They hear that we are working on it.', least: 0, label: '', run: () => stepRequest(row.id, { step: 'answer' }, session), done: 'They were told.' })}
          {row.extended_at || row.longest_extension_days === 0 ? null : act('Needs longer', { title: `${row.reference} needs longer?`, what: `Once only, and at most ${row.longest_extension_days} days. The person reads why.`, least: 20, label: 'Why', fields: [{ key: 'days', label: 'How many days', least: 1 }], run: (text, given) => stepRequest(row.id, { step: 'extend', days: whole(given.days), reason: text }, session), done: 'The new day was told.' }, `extend-${row.id}`)}
          {act('Done in part', { title: `${row.reference} is done in part?`, what: 'Say what stays, why, and until when. The person reads all of it.', least: 20, label: 'What was done', fields: [{ key: 'what', label: 'What stays', least: 3 }, { key: 'why', label: 'Why it stays', least: 5 }, { key: 'until', label: 'Until when', least: 4 }], run: (text, given) => stepRequest(row.id, { step: 'close', outcome: 'partly', reasons: text, kept: [{ what: given.what!.trim(), why: given.why!.trim(), until: given.until!.trim() }] }, session), done: 'Closed, and they know what stays.' }, `partly-${row.id}`)}
          {act('Done', { title: `${row.reference} is done?`, what: 'Carry it out first. The person reads what you write.', least: 20, label: 'What was done', run: text => stepRequest(row.id, { step: 'close', outcome: 'done', reasons: text }, session), done: 'Closed.' }, `done-${row.id}`)}
          {act('Refuse', { title: `Refuse ${row.reference}?`, what: 'Only for a reason that the law of the country knows. The person reads it.', least: 20, label: 'Reasons', danger: true, run: text => stepRequest(row.id, { step: 'close', outcome: 'refused', reasons: text }, session), done: 'Refused with reasons.' }, `refuse-${row.id}`)}
        </View>
      </View>)}
    </> : null}

    {loaded?.tab === 'children' ? <>
      {loaded.enabled ? null : off}<Text style={a.formError}>If a child is in danger now, call the emergency services first. Never copy, send or describe a file.</Text>
      {loaded.contacts.length === 0 ? <Text style={a.formError}>No contact of an authority is confirmed yet.</Text> : loaded.contacts.map(each => <Text key={`${each.market}-${each.authority}`} style={a.meta}>{MARKET_NAMES[each.market]}: {each.authority}, {each.channel}</Text>)}
      {loaded.rows.length === 0 ? <AdminEmpty message="No incident is open." /> : null}
      {loaded.rows.map(row => <View key={row.id} style={a.card} testID={`incident-${row.id}`}>
        <Text style={row.danger_now ? a.formError : a.cardTitle}>{row.danger_now ? 'DANGER NOW. ' : ''}{row.reference} · {row.state === 'triage' ? 'waits for a decision' : 'is known'}</Text>
        <Text style={a.meta}>{row.blocked_at ? 'Blocked.' : 'NOT BLOCKED YET.'} {row.files} files, {row.held ? 'held' : 'not held'}{row.preserved_at ? ', preserved' : ''}. {row.markets.map(market => MARKET_NAMES[market]).join(', ')}</Text>
        {row.open_ends.length > 0 ? <Text style={a.formError}>Not known yet: {row.open_ends.map(end => (end === 'account' ? 'whose account it is' : 'which files belong to it')).join(', ')}. Nothing is protected from being deleted with an account that nobody knows.</Text> : null}
        {row.duties.map(duty => <View key={duty.duty_id}><Text style={duty.overdue ? a.formError : a.meta}>{duty.done_at ? '✓ ' : duty.overdue ? 'LATE. ' : ''}{duty.kind === 'keep' ? `Keep until ${when(duty.due_at)}. ` : `By ${when(duty.due_at)}${duty.ours ? ' (our own target)' : ''}. `}{duty.what ?? duty.duty_id}</Text>
          {duty.kind === 'do' && !duty.done_at && row.state === 'known' ? act('Done', { title: 'It is done?', what: 'Make the report in the channel of the authority first. Then enter the number it gave.', least: 3, label: 'Number or note', run: text => stepIncident(row.id, { step: 'done', duty: duty.duty_id, reference: text }, session), done: 'Noted.' }, `done-${duty.duty_id}`) : null}</View>)}
        <View style={a.row}>
          {row.state === 'triage' ? <>
            {act('It is real', { title: 'It looks like the abuse of a child?', what: 'The duties to report begin now. Say why, without describing anything.', least: 10, label: 'Why', danger: true, run: text => stepIncident(row.id, { step: 'decide', known: true, note: text }, session), done: 'The duties have begun.' }, `known-${row.id}`)}
            {act('It is not', { title: 'It is something else?', what: 'The files are not held any more. Say why, without describing anything.', least: 10, label: 'Why', run: text => stepIncident(row.id, { step: 'decide', known: false, note: text }, session), done: 'Decided.' }, `not-${row.id}`)}
          </> : null}
          {row.open_ends.length > 0 ? <>
            {act('I found the account', { title: 'Whose account is it?', what: 'The account is held until the check is finished. The files are looked for again.', least: 0, label: '', fields: [PERSON], run: (_text, given) => stepIncident(row.id, { step: 'complete', account_id: given.userId!.trim() }, session), done: 'Noted.' }, `account-${row.id}`)}
            {act('There is no account', { title: 'Nobody can be found?', what: 'Only after you have looked for it. The files are looked for again.', least: 0, label: '', run: () => stepIncident(row.id, { step: 'complete', nobody: true }, session), done: 'Noted.' })}
          </> : null}
          {act('An authority ordered it', { title: 'An authority ordered to keep it?', what: 'It is held for one more year from today.', least: 0, label: '', run: () => stepIncident(row.id, { step: 'order' }, session), done: 'Held for a year.' })}
          {row.blocked_at ? null : act('I have blocked it', { title: 'It is blocked?', what: 'Nobody else can see it any more.', least: 0, label: '', run: () => stepIncident(row.id, { step: 'blocked' }, session), done: 'Noted.' })}
          {row.state === 'known' && !row.preserved_at ? act('Preserve the evidence', { title: 'Move the files out of the account?', what: 'They go to a place that nobody can open in the app. When there is no file, write down where the evidence is, without describing it.', least: 0, label: '', fields: [{ key: 'evidence', label: 'Only without a file: where the evidence is', least: 0 }], run: (_text, given) => preserveIncident(row.id, (given.evidence ?? '').trim(), session), done: 'Preserved.' }, `preserve-${row.id}`) : null}
          {row.state === 'known' && !row.held ? act('Close', { title: 'Close the incident?', what: 'Every duty is done and every period is over.', least: 0, label: '', run: () => stepIncident(row.id, { step: 'close' }, session), done: 'Closed.' }) : null}
        </View>
      </View>)}
    </> : null}

    {loaded?.tab === 'holds' ? <>
      <Text style={a.meta}>A hold keeps single records for a named reason and never a whole account. A new one is under Forms.</Text>{loaded.rows.length === 0 ? <AdminEmpty message="Nothing is held." /> : null}
      {loaded.rows.map(row => <View key={row.id} style={a.card} testID={`hold-${row.id}`}>
        <Text style={row.review_overdue ? a.formError : a.cardTitle}>{row.review_overdue ? 'LATE. ' : ''}{row.reference} · {row.record_ids.length} from {row.table_name}</Text>
        <Text style={a.meta}>{row.legal_reason} Responsible: {row.owner_name}. Until {when(row.expires_at)}, next look by {when(row.review_due_at)}.</Text>
        {row.files_missing === 0 ? null : <Text style={a.formError}>{row.files_missing === null ? 'Its files were not copied yet.' : `${row.files_missing} files could not be copied.`} Do it before something is deleted. A file that a child safety check holds is kept by that check.</Text>}
        {row.release_asked ? <Text style={a.meta}>Somebody wants to let it go: {row.release_reason}</Text> : null}
        <View style={a.row}>
          {row.files_missing === 0 ? null : act('Copy the files again', { title: 'Copy what is missing?', what: 'What was copied already is left alone.', least: 0, label: '', run: () => copyHoldFiles(row.id, session), done: 'Tried again. Look whether something is still missing.' }, `copy-hold-${row.id}`)}
          {act('Keep it', { title: 'It is still needed?', what: 'The next look is in 90 days at the latest.', least: 20, label: 'Why', run: text => stepHold(row.id, 'keep', text, null, session), done: 'Kept.' }, `keep-hold-${row.id}`)}
          {act('Needs longer', { title: 'Hold it longer?', what: 'The request of an authority holds for 90 days, and once more for 90.', least: 20, label: 'Why', fields: [{ key: 'days', label: 'How many days', least: 1 }], run: (text, given) => stepHold(row.id, 'renew', text, whole(given.days), session), done: 'Held longer.' }, `renew-hold-${row.id}`)}
          {row.release_asked_by_me ? <Text style={a.meta}>You asked for it. Somebody else has to agree.</Text> : act(row.release_asked ? 'Agree to let it go' : 'Let it go', { title: 'Let it go?', what: row.release_asked ? 'You are the second person. The copies are removed.' : 'Somebody else has to agree.', least: 20, label: 'Why', danger: true, run: text => stepHold(row.id, 'release', text, null, session), done: row.release_asked ? 'It is not held any more.' : 'Asked. Somebody else has to agree.' }, `release-hold-${row.id}`)}
        </View>
      </View>)}
    </> : null}

    {loaded?.tab === 'forms' ? <View style={a.card}>
      <Text style={a.meta}>The server refuses each of them while its part is switched off.</Text>
      {act('Child safety incident', { title: 'Open an incident?', what: 'If a child is in danger now, call the emergency services first. Give the number of what it is about, and do not describe it. The upload is hidden at once.', least: 0, label: '', danger: true, fields: [{ key: 'kind', label: 'What it is about', least: 1, options: ['post', 'media_asset', 'message', 'user', 'event', 'other'] }, { key: 'subjectId', label: 'Its number', least: 36 }, { key: 'now', label: 'Is a child in danger now?', least: 2, options: ['no', 'yes'] }], run: (_text, given) => openIncident({ subjectType: given.kind!, subjectId: given.subjectId!.trim(), dangerNow: given.now === 'yes' }, session), done: 'Opened. A trained person has to look now.' }, 'form-incident')}
      {act('Legal hold', { title: 'Hold records?', what: 'Only for a reason that the law knows. They are copied, so the account can go on.', least: 20, label: 'The legal reason', fields: [{ key: 'table', label: 'Where they are', least: 1, options: HELD_IN }, { key: 'ids', label: 'Their numbers, one per line', least: 36 }, { key: 'kind', label: 'What asks for it', least: 1, options: ['preservation_request', 'order', 'claim', 'duty'] }, COUNTRY, { key: 'reference', label: 'File number', least: 3 }, { key: 'owner', label: 'Who is responsible', least: 2 }, { key: 'days', label: 'How many days', least: 1 }],
        run: (text, given) => placeHold({ table: given.table, recordIds: list(given.ids), kind: given.kind, market: given.market, legalReason: text, reference: given.reference!.trim(), ownerName: given.owner!.trim(), days: whole(given.days) }, session), done: 'Held.' }, 'form-hold')}
      {act('Permission of a Buddy', { title: 'You have checked a Buddy?', what: 'Look at the document elsewhere, and do not enter its number. In Thailand and Vietnam every service counts as guiding until an adviser has said otherwise.', least: 20, label: 'What you checked', fields: [PERSON, COUNTRY, { key: 'decision', label: 'Result', least: 1, options: ['eligible', 'not_eligible', 'withdrawn'] }, { key: 'services', label: 'Services, with commas', least: 1 }, { key: 'basis', label: 'On what ground', least: 1, options: ['work_permission', 'thai_national_licence', 'vn_guide_card'] }, { key: 'until', label: 'Valid until, as 2027-12-31', least: 10 }],
        run: (text, given) => checkBuddy({ userId: given.userId!.trim(), market: given.market, decision: given.decision, services: list(given.services), basis: given.basis, validUntil: given.until!.trim(), reason: text }, session), done: 'Noted.' }, 'form-buddy')}
      {act('Notice before an account ends', { title: 'Tell somebody that their account ends?', what: 'In Thailand it is 30 days before, unless a named exception applies. The person reads the reasons.', least: 20, label: 'Reasons', danger: true, fields: [PERSON, { key: 'days', label: 'In how many days', least: 1 }, { key: 'exception', label: 'The exception, only if there is one', least: 0 }],
        run: (text, given) => giveEndingNotice({ userId: given.userId!.trim(), days: whole(given.days), reasons: text, ...(given.exception?.trim() && { exception: given.exception.trim() }) }, session), done: 'They were told.' }, 'form-ending')}
      {act('Take that notice back', { title: 'Take the notice back?', what: 'The person hears that the account will not end.', least: 0, label: '', fields: [PERSON], run: (_text, given) => withdrawEndingNotice(given.userId!.trim(), session), done: 'They were told.' }, 'form-withdraw')}
    </View> : null}
  </FormScrollView>;
}
