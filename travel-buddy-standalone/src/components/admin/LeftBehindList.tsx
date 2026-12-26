/** Trips and events that nobody can change any more, because their organizer or host deleted the account. The team can ask
 * somebody who is part of one, and only that person can say yes. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View, type ScrollView } from 'react-native';
import { uuid } from 'expo-modules-core';
import { AdminButton, AdminEmpty, AdminError, AdminLoading, adminStyles as a } from './AdminConsoleParts.tsx';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { staffErrorCopy } from '../../lib/errorCopy.ts';
import { askNoLonger, askToTakeOver, listLeftBehind, type LeftBehind, type TakeoverKind, type TakeoverPerson } from '../../services/adminTakeover.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';

const TEXTS: Record<TakeoverKind, { about: string; todo: string; after: string; none: string; when: (row: LeftBehind) => string | null }> = {
  trip: {
    about: 'Nobody can invite, change or cancel these trips. Ask somebody who is on the trip to organize it. Only they can say yes.',
    todo: 'organize', after: '', none: 'No trip waits for a new organizer.', when: row => row.from && row.to ? `${row.from} to ${row.to}` : row.from,
  },
  event: {
    about: 'Nobody can invite, change or cancel these events. Ask somebody who is part of the event to host it. Only they can say yes.',
    todo: 'host', after: 'After a yes only the people who are part of it can see it, until the new host opens it to others. ', none: 'No event waits for a new host.', when: row => row.from ? dayTime(row.from) : 'No date yet',
  },
};

/** `command` belongs to the question: sending it again after a lost answer asks nobody twice. */
type Picked = { row: LeftBehind; person: TakeoverPerson; withdraw: boolean; command: string };

/** Mount it again for another account. */
export function LeftBehindList({ kind }: { kind: TakeoverKind }) {
  const [owner] = useState(captureMessagingOwnerRequest);
  return owner ? <List owner={owner} kind={kind} /> : <AdminEmpty message="Sign in again to see this list." />;
}

function List({ owner, kind }: { owner: MessagingOwnerRequest; kind: TakeoverKind }) {
  const say = TEXTS[kind];
  const alive = useRef(true), asked = useRef(0), busy = useRef(false), list = useRef<ScrollView>(null);
  const [rows, setRows] = useState<LeftBehind[]>([]), [next, setNext] = useState<string | null>(null), [deserted, setDeserted] = useState(0), [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [reason, setReason] = useState(''), [saving, setSaving] = useState(false);
  const session = { owner, isCurrent: () => alive.current };

  async function load(after: string | null = null) {
    const mine = ++asked.current; setLoading(true); setError(null);
    const result = await listLeftBehind(kind, after, session);
    if (!alive.current || mine !== asked.current) return;
    setLoading(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'The list could not be loaded.')); return; }
    setRows(before => after === null ? result.data.rows : [...new Map([...before, ...result.data.rows].map(row => [row.id, row])).values()]);
    setNext(result.data.next); setDeserted(result.data.deserted); setAvailable(result.data.available);
  }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);

  function pick(row: LeftBehind, person: TakeoverPerson, withdraw: boolean) {
    if (busy.current) return;
    setPicked({ row, person, withdraw, command: uuid.v4() }); setReason(''); setError(null); setNotice(null); list.current?.scrollTo({ y: 0, animated: true });
  }
  async function confirm() {
    if (!picked || busy.current || reason.trim().length < 3) return;
    busy.current = true; setSaving(true); setError(null); setNotice(null);
    const { row, person, withdraw, command } = picked;
    const result = withdraw ? await askNoLonger(kind, row.id, { offer: row.asked!.offer, successor: person.id }, reason.trim(), command, session) : await askToTakeOver(kind, row.id, person.id, reason.trim(), command, session);
    if (!alive.current) return;
    busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'This was not carried out.')); return; }
    setRows(before => before.map(one => one.id === row.id ? { ...one, asked: withdraw ? null : { offer: command, person } } : one));
    setNotice(withdraw ? `${nameOf(person)} is not asked any more.` : result.data !== true && !result.data.told
      ? `${nameOf(person)} is asked, but the notice could not be sent. They see the question when they open the ${kind}.` : `${nameOf(person)} is asked. Nothing changes until they say yes.`);
    setPicked(null); setReason('');
  }

  return <FormScrollView ref={list} contentContainerStyle={a.body} automaticallyAdjustKeyboardInsets>
    <Text style={a.meta}>{say.about}</Text>
    {!available ? <Text style={a.formError} testID="takeover-not-available">This is not available on the server yet. Nobody can be asked.</Text> : null}
    {notice ? <Text style={a.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setPicked(null); void load(); } }} /> : null}
    {picked ? <View style={a.card} testID="takeover-confirmation">
      <Text style={a.cardTitle}>{picked.withdraw ? `Stop asking ${nameOf(picked.person)}?` : `Ask ${nameOf(picked.person)} to ${say.todo} “${picked.row.title}”?`}</Text>
      <Text style={a.meta}>{picked.withdraw ? `They can no longer take the ${kind} over.` : `They get a notice and can say yes or no. ${say.after}Whoever was asked before is not asked any more.`} The reason is kept for the team and not shown to them.</Text>
      <TextInput accessibilityLabel="Reason" placeholder="Why" value={reason} onChangeText={setReason} multiline maxLength={500} editable={!saving} style={a.input} />
      <View style={a.row}>
        <AdminButton label={saving ? 'Saving…' : 'Confirm'} tone="primary" disabled={saving || reason.trim().length < 3} onPress={() => { void confirm(); }} />
        <AdminButton label="Cancel" disabled={saving} onPress={() => { setPicked(null); setReason(''); }} />
      </View>
    </View> : null}
    {rows.length || loading || error || !available ? null : <AdminEmpty message={say.none} />}
    {rows.map(row => { const now = row.asked?.person, people = now && !row.people.some(one => one.id === now.id) ? [now, ...row.people] : row.people; return <View key={row.id} style={a.card} testID={`${kind}-${row.id}`}>
      <Text style={a.cardTitle}>{row.title}</Text>
      <Text style={a.meta}>{[row.place, row.postponed ? 'Postponed' : say.when(row)].filter(Boolean).join(' · ')}</Text>
      {now ? <Text style={a.meta}>{nameOf(now)} was asked and has not answered yet.</Text> : null}
      <View style={a.row}>
        {people.map(person => person.id === now?.id
          ? <AdminButton key={person.id} label={`Stop asking ${nameOf(person)}`} disabled={saving} testID={`stop-${row.id}`} onPress={() => pick(row, person, true)} />
          : <AdminButton key={person.id} label={`Ask ${nameOf(person)}${person.role === 'co_host' ? ' (co-host)' : person.role === 'moderator' ? ' (moderator)' : ''}`} disabled={saving} testID={`ask-${row.id}-${person.id}`} onPress={() => pick(row, person, false)} />)}
      </View>
      {row.others > 0 ? <Text style={a.meta}>{row.others === 1 ? 'One more person is' : `${row.others} more people are`} going.</Text> : null}
    </View>; })}
    {loading ? <AdminLoading /> : next ? <AdminButton label="Load more" disabled={saving} onPress={() => { void load(next); }} /> : null}
    {deserted > 0 && !loading ? <Text style={a.meta} testID="takeover-deserted">{deserted === 1 ? `One more ${kind} has` : `${deserted} more ${kind}s have`} nobody left who could take over.</Text> : null}
  </FormScrollView>;
}
const nameOf = (person: TakeoverPerson) => person.name ?? (person.handle ? `@${person.handle}` : `${person.id.slice(0, 8)}…`);
