/** Trips whose organizer deleted the account. Nobody can invite, change or cancel them until somebody on them takes over.
 * The team can ask one of them, and only that person can say yes. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View, type ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { uuid } from 'expo-modules-core';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';
import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import { askNoLonger, askToOrganize, listLeftTrips, type LeftTrip } from '../../src/services/adminTripTakeover.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';

type Person = LeftTrip['people'][number];
/** `command` belongs to the question: sending it again after a lost answer asks nobody twice. */
type Picked = { trip: LeftTrip; person: Person; withdraw: boolean; command: string };

export default function TripsWithoutOrganizerScreen() {
  const pending = useRequireAdmin(), { isAuthed, role } = useSession(), scope = usePrivateSurfaceKey(), insets = useSafeAreaInsets();
  return <View style={[a.screen, { paddingTop: insets.top }]}>
    <AdminHeader title="Trips without an organizer" subtitle="Their organizer deleted the account" />
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' ? <Trips key={scope} /> : null}
  </View>;
}

function Trips() {
  const [owner] = useState(captureMessagingOwnerRequest);
  return owner ? <List owner={owner} /> : <AdminEmpty message="Sign in again to see this list." />;
}

function List({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), asked = useRef(0), busy = useRef(false), list = useRef<ScrollView>(null);
  const [rows, setRows] = useState<LeftTrip[]>([]), [next, setNext] = useState<string | null>(null), [deserted, setDeserted] = useState(0), [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [reason, setReason] = useState(''), [saving, setSaving] = useState(false);
  const session = { owner, isCurrent: () => alive.current };

  async function load(after: string | null = null) {
    const mine = ++asked.current; setLoading(true); setError(null);
    const result = await listLeftTrips(after, session);
    if (!alive.current || mine !== asked.current) return;
    setLoading(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'The list could not be loaded.')); return; }
    setRows(before => after === null ? result.data.trips : [...new Map([...before, ...result.data.trips].map(row => [row.id, row])).values()]);
    setNext(result.data.next); setDeserted(result.data.deserted); setAvailable(result.data.available);
  }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);

  function pick(trip: LeftTrip, person: Person, withdraw: boolean) {
    if (busy.current) return;
    setPicked({ trip, person, withdraw, command: uuid.v4() }); setReason(''); setError(null); setNotice(null); list.current?.scrollTo({ y: 0, animated: true });
  }
  async function confirm() {
    if (!picked || busy.current || reason.trim().length < 3) return;
    busy.current = true; setSaving(true); setError(null); setNotice(null);
    const { trip, person, withdraw, command } = picked;
    const result = withdraw ? await askNoLonger(trip.id, trip.asked!, reason.trim(), command, session) : await askToOrganize(trip.id, person.id, reason.trim(), command, session);
    if (!alive.current) return;
    busy.current = false; setSaving(false);
    if (!result.ok) { setError(staffErrorCopy(result.error, 'This was not carried out.')); return; }
    setRows(before => before.map(row => row.id === trip.id ? { ...row, asked: withdraw ? null : { offer: command, successor: person.id } } : row));
    setNotice(withdraw ? `${nameOf(person)} is not asked any more.` : result.data !== true && !result.data.told
      ? `${nameOf(person)} is asked, but the notice could not be sent. They see the question when they open the trip.` : `${nameOf(person)} is asked. Nothing changes until they say yes.`);
    setPicked(null); setReason('');
  }

  return <FormScrollView ref={list} contentContainerStyle={a.body} automaticallyAdjustKeyboardInsets>
    <Text style={a.meta}>Nobody can invite, change or cancel these trips. Ask somebody who is on the trip to organize it. Only they can say yes.</Text>
    {!available ? <Text style={a.formError} testID="takeover-not-available">This is not available on the server yet. Nobody can be asked.</Text> : null}
    {notice ? <Text style={a.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {error ? <AdminError message={error} onRetry={() => { if (!busy.current) { setPicked(null); void load(); } }} /> : null}
    {picked ? <View style={a.card} testID="takeover-confirmation">
      <Text style={a.cardTitle}>{picked.withdraw ? `Stop asking ${nameOf(picked.person)}?` : `Ask ${nameOf(picked.person)} to organize “${picked.trip.title}”?`}</Text>
      <Text style={a.meta}>{picked.withdraw ? 'They can no longer take the trip over.' : 'They get a notice and can say yes or no. Whoever was asked before is not asked any more.'} The reason is kept for the team and not shown to them.</Text>
      <TextInput accessibilityLabel="Reason" placeholder="Why" value={reason} onChangeText={setReason} multiline maxLength={500} editable={!saving} style={a.input} />
      <View style={a.row}>
        <AdminButton label={saving ? 'Saving…' : 'Confirm'} tone="primary" disabled={saving || reason.trim().length < 3} onPress={() => { void confirm(); }} />
        <AdminButton label="Cancel" disabled={saving} onPress={() => { setPicked(null); setReason(''); }} />
      </View>
    </View> : null}
    {rows.length || loading || error || !available ? null : <AdminEmpty message="No trip waits for a new organizer." />}
    {rows.map(trip => { const now = trip.people.find(person => person.id === trip.asked?.successor); return <View key={trip.id} style={a.card} testID={`trip-${trip.id}`}>
      <Text style={a.cardTitle}>{trip.title}</Text>
      <Text style={a.meta}>{[trip.destination_city, trip.start_date && trip.end_date ? `${trip.start_date} to ${trip.end_date}` : trip.start_date].filter(Boolean).join(' · ')}</Text>
      {now ? <Text style={a.meta}>{nameOf(now)} was asked and has not answered yet.</Text> : null}
      <View style={a.row}>
        {trip.people.map(person => person.id === now?.id
          ? <AdminButton key={person.id} label={`Stop asking ${nameOf(person)}`} disabled={saving} testID={`stop-${trip.id}`} onPress={() => pick(trip, person, true)} />
          : <AdminButton key={person.id} label={`Ask ${nameOf(person)}${person.role === 'co_host' ? ' (co-host)' : ''}`} disabled={saving} testID={`ask-${trip.id}-${person.id}`} onPress={() => pick(trip, person, false)} />)}
      </View>
    </View>; })}
    {loading ? <AdminLoading /> : next ? <AdminButton label="Load more" disabled={saving} onPress={() => { void load(next); }} /> : null}
    {deserted > 0 && !loading ? <Text style={a.meta} testID="takeover-deserted">{deserted === 1 ? 'One more trip has' : `${deserted} more trips have`} nobody left who could take over.</Text> : null}
  </FormScrollView>;
}
const nameOf = (person: Person) => person.name ?? (person.handle ? `@${person.handle}` : `${person.id.slice(0, 8)}…`);
