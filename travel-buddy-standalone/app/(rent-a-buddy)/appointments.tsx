import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appointmentCivilTime } from '../../src/lib/rentBuddyAppointmentTime';
import { color, space, radius, type as typography } from '../../src/theme/tokens';
import {
  changeSlotAlert, openSlotAlert, listSlotAlerts, type SlotWatch,
  appointmentCriteria,
  findExactBuddies,
  getLaterBuddyTimes,
  type LaterBuddyTime,
  getPublishedAppointments,
  type PublishedAppointment,
  type ExactBuddyMatch,
  type AppointmentSort,
} from '../../src/services/rentABuddy';

import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';

const factorLabels = {
  expertise: 'Expertise fit',
  language: 'Language fit',
  other: 'Other preference fit',
  arrival: 'Arrival margin',
  reliability: 'Service reliability estimate',
} as const;

function MatchExplanation({ match }: { match: ExactBuddyMatch }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={styles.button}
      >
        <Text style={styles.label}>{expanded ? 'Hide match details' : 'Why this match?'}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.card}>
          {Object.entries(factorLabels).map(([key, label]) => {
            const points = match.features[key];
            if (points === undefined) return null;
            if (key === 'arrival' && !match.arrivalKnown)
              return <Text key={key}>Arrival margin unknown · scored at {(points / 100).toFixed(2)}%.</Text>;
            return (
              <Text key={key}>
                {label} · {(points / 100).toFixed(2)}%
              </Text>
            );
          })}
          <Text>Price does not affect the match score.</Text>
        </View>
      )}
    </View>
  );
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.button}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}
function reviewOffer(request: PublishedAppointment, match: ExactBuddyMatch, tripId?: string) {
  const appointment = request.appointment;
  const civil = appointmentCivilTime(appointment.start, match.timeZone);
  router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: {
    buddyId: match.buddyId, marketCity: appointment.market, tripId, exactDigest: request.termsDigest,
    exactPriceMinor: String(match.quoteMinor), exactSourceVersion: String(request.sourceVersion),
    publicPlace: match.meetingPlace, timezone: match.timeZone, exactDate: civil.date, exactTime: civil.time,
    exactFold: civil.fold === undefined ? undefined : String(civil.fold),
    exactDuration: String(appointment.end - appointment.start), exactParty: String(appointment.party), exactService: appointment.service,
  } });
}

function LaterBuddyTimes({ original, buddyId, tripId }: { original: PublishedAppointment; buddyId: string; tripId?: string }) {
  const [page, setPage] = useState<{ options: LaterBuddyTime[]; next: string | null }>();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    if (!page?.options.length) return;
    const expires = Math.min(...page.options.map(option => option.validUntil));
    const timer = setTimeout(() => {
      setPage(undefined);
      setNotice('These times need a fresh availability check.');
    }, Math.min(2147483647, Math.max(0, expires * 1000 - Date.now())));
    return () => clearTimeout(timer);
  }, [page]);

  async function load(after?: string) {
    const current = ++generation.current;
    setLoading(true);
    setPage(undefined);
    setNotice('');
    try {
      const result = await getLaterBuddyTimes(buddyId, original, after);
      if (generation.current !== current) return;
      if (!result.ok) throw new Error();
      setPage(result.data);
    } catch {
      if (generation.current === current) setNotice('Later times could not be verified. Refresh the original appointment if it changed.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }
  return <View style={styles.card}>
    <Button label="Find later times for this Buddy" onPress={() => void load()} />
    {loading && <Text>Checking later times…</Text>}
    {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
    {page && !page.options.length && <Text>No verified later time for this Buddy in these requests.</Text>}
    {page?.options.map(({ request, match, validUntil }) => {
      const civil = appointmentCivilTime(request.appointment.start, match.timeZone);
      return <View key={request.termsDigest}>
        <Text>{match.displayName ?? 'Buddy'} · {civil.date} {civil.time} ({match.timeZone}) · {match.meetingPlace}</Text>
        <Text>{match.quoteMinor === null ? 'Price unavailable' : match.currency === 'USD' ? 'USD ' + (match.quoteMinor / 100).toFixed(2) : match.quoteMinor + ' minor units (' + match.currency + ')'}</Text>
        {match.currency === 'USD' && match.quoteMinor !== null && <Button label="Review later offer" onPress={() => {
          if (Date.now() < validUntil * 1000) reviewOffer(request, match, tripId);
          else void load();
        }} />}
      </View>;
    })}
    {page?.next && <Button label="Check more published times" onPress={() => void load(page.next!)} />}
  </View>;
}

export default function BuddyAppointments() {
  const epoch = useInputAccountEpoch();
  return <AppointmentSearch key={epoch} />;
}
function AppointmentSearch() {
  const {
    market = '',
    requested, occurrences, alertId,
    buddyId,
    tripId,
    bookingDate,
    service,
    party,
  } = useLocalSearchParams<{
    market?: string;
    requested?: string; occurrences?: string; alertId?:string;
    buddyId?: string;
    tripId?: string;
    bookingDate?: string;
    service?: string;
    party?: string;
  }>();
  const insets = useSafeAreaInsets();
  const [alertNotice,setAlertNotice]=useState('');
  const [watchPage,setWatchPage]=useState<{watches:SlotWatch[];next:string|null}>();
  const alertSeq=useRef(0);
  useEffect(()=>()=>{alertSeq.current++;},[]);
  async function loadAlerts(after?:string) {
    const seq=++alertSeq.current;
    const r=await listSlotAlerts(after);
    if(seq!==alertSeq.current) return false;
    if(r.ok){setWatchPage(r.data);setAlertNotice('');}
    else {if(!isTemporaryFailure(r))setWatchPage(undefined);setAlertNotice('Slot alerts could not be loaded.');}
    return r.ok;
  }
  async function resolveAlert(id:string) {
    const seq=++alertSeq.current;
    const r=await openSlotAlert(id);
    if(seq!==alertSeq.current) return;
    if(r.ok && r.data.validUntil*1000>Date.now()){
      if(r.data.request.appointment.currency==='USD' && r.data.match.currency==='USD' && r.data.match.quoteMinor!==null)
        reviewOffer(r.data.request,r.data.match,tripId);
      else setAlertNotice('A verified price in USD is needed to open checkout.');
    }
    else if(isTemporaryFailure(r)) setAlertNotice('This slot could not be checked. Please try again.');
    else setAlertNotice('This slot is no longer verified. Check the current appointments.');
  }
  const [requests, setRequests] = useState<PublishedAppointment[]>([]);
  const [current, setCurrent] = useState<PublishedAppointment | null>(null);
  const [matches, setMatches] = useState<ExactBuddyMatch[]>([]);
  const [total, setTotal] = useState(0);
  const [order, setOrder] = useState<AppointmentSort>('compatibility');
  const [priority, setPriority] = useState<string>();
  const [snapshot, setSnapshot] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const [criterionLabels, setCriterionLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    let mounted = true;
    void appointmentCriteria()
      .then((r) => {
        if (mounted && r.ok)
          setCriterionLabels(Object.fromEntries(r.data.criteria.map((c) => [c.key, c.label])));
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
  const loadRequests = useCallback(async () => {
    const seq = ++sequence.current;
    setCurrent(null);
    setLoading(true);
    setError('');
    const rows: PublishedAppointment[] = [];
    let after: string | null = '';
    do {
      const r = await getPublishedAppointments(market, after);
      if (sequence.current !== seq) return;
      if (!r.ok) {
        setLoading(false);
        if (!isTemporaryFailure(r)) setRequests([]); // without an answer the last list stays, under the notice
        setError('Your appointment requests could not be loaded.');
        return;
      }
      rows.push(...r.data.appointments);
      after = r.data.next;
    } while (after);
    const selected = occurrences ? new Set(occurrences.split(',')) : null;
    setRequests(rows.filter(row => !selected || selected.has(row.termsDigest)).sort((a, b) => a.appointment.start - b.appointment.start));
    setLoading(false);
  }, [market, occurrences]);
  useEffect(() => {
    setRequests([]); // another market or another set of starts
    void loadRequests();
    return () => {
      sequence.current++;
    };
  }, [loadRequests]);
  async function rank(request: PublishedAppointment, sort: AppointmentSort, key?: string, more = false) {
    const seq = ++sequence.current;
    setCurrent(request);
    setOrder(sort);
    setPriority(key);
    setError('');
    setLoading(true);
    if (!more) {
      setMatches([]);
      setTotal(0);
    }
    const r = await findExactBuddies(
      request,
      sort,
      key,
      more ? matches.length : 0,
      more ? snapshot : undefined,
    );
    if (sequence.current !== seq) return;
    setLoading(false);
    if (!r.ok && more && isTemporaryFailure(r)) { setError('More offers could not be loaded. Please try again.'); return; }
    if (!r.ok) {
      setMatches([]);
      setTotal(0);
      setError('Availability changed or could not be read. Refresh the appointments.');
      return;
    }
    setSnapshot(r.data.snapshot);
    setTotal(r.data.total);
    setMatches((prev) => (more ? [...prev, ...r.data.results] : r.data.results));
  }
  return (
    <ScrollView
      style={{ backgroundColor: color.paper }}
      contentContainerStyle={{ padding: space.lg, paddingTop: insets.top + space.md, gap: space.sm }}
    >
      <Button label="Back" onPress={() => (current ? void loadRequests() : router.back())} />
      <Text style={styles.heading}>Fixed appointments</Text>
      {!!alertNotice && <Text accessibilityRole="alert">{alertNotice}</Text>}
      {alertId && <Button label="Review the alerted appointment" onPress={()=>void resolveAlert(alertId)} />}
      {!current && <Button label="My exact-slot alerts" onPress={()=>void loadAlerts()} />}
      {!current && watchPage && <View>
        {!watchPage.watches.length && <Text>No active slot alerts.</Text>}
        {watchPage.watches.map(w=><View key={w.id}>
          <Text>{dayTime(w.starts_at)} · {w.notified_at?'Alert issued':'Watching'}</Text>
          <Button label="Check exact slot" onPress={()=>void resolveAlert(w.id)}/>
          <Button label="Cancel alert" onPress={async()=>{
            const seq=++alertSeq.current;
            const r=await changeSlotAlert('cancel',w.buddy_id,w.digest);
            if(seq!==alertSeq.current)return;
            if(r.ok) await loadAlerts();
            else if(noReply(r)) {if(await loadAlerts())setAlertNotice('Portava did not answer. The alerts below were read again just now.');else setAlertNotice(REPEAT_IS_SAFE);}
            else setAlertNotice('Cancellation could not be confirmed.');
          }}/>
        </View>)}
        {watchPage.next && <Button label="More alerts" onPress={()=>void loadAlerts(watchPage.next!)} />}
      </View>}
      {!current && (
        <Button
          label="Request matching offers"
          onPress={() =>
            router.push({
              pathname: '/(rent-a-buddy)/request-appointment' as any,
              params: { market, tripId, bookingDate, service, party },
            })
          }
        />
      )}
      {requested === '1' && !current && (
        <Text>{occurrences ? `Published results for ${requests.length} of ${occurrences.split(',').length} requested starts. Refresh to check the others.` : 'Request recorded. Verified offers will appear here when available.'}</Text>
      )}
      {error ? (
        <>
          <Text accessibilityRole="alert">{error}</Text>
          <Button label="Refresh appointments" onPress={loadRequests} />
        </>
      ) : null}
      {loading && <Text>Checking availability…</Text>}
      {!current && !loading && <Button label="Refresh offers" onPress={loadRequests} />}
      {!current &&
        requests.map((r) => (
          <Button
            key={r.termsDigest}
            label={`${r.appointment.market} · ${r.appointment.service} · ${new Date(r.appointment.start * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC · Party of ${r.appointment.party}`}
            onPress={() => void rank(r, 'compatibility')}
          />
        ))}
      {!current && !loading && !error && !requests.length && (
        <Text>No verified appointment requests are available for this market.</Text>
      )}
      {current && (
        <>
          <Text style={styles.label}>
            {current.appointment.market} · {current.appointment.service} · Party of{' '}
            {current.appointment.party}
          </Text>
          {buddyId && <>
            <Button label="Alert me about this Buddy at the original time" onPress={async()=>{
              const seq=++alertSeq.current;
              const r=await changeSlotAlert('watch',buddyId,current.termsDigest,current.sourceVersion);
              if(seq===alertSeq.current) setAlertNotice(r.ok && r.data.watchId?'Slot alert saved. You will still need to review and request the offer.':noReply(r)?REPEAT_IS_SAFE:'The alert could not be saved. Refresh this appointment.');
            }}/>
            <LaterBuddyTimes key={buddyId + current.termsDigest + current.sourceVersion} original={current} buddyId={buddyId} tripId={tripId} />
            <Text style={styles.label}>All eligible Buddies at the original time</Text>
          </>}
          <View style={styles.sorts}>
            {(['compatibility', 'price_asc', 'price_desc'] as const).map((s, i) => (
              <Button
                key={s}
                label={['Best match', 'Price low to high', 'Price high to low'][i]}
                onPress={() => void rank(current, s)}
              />
            ))}
            {Object.entries(current.appointment.preferred)
              .filter(
                ([k, v]) =>
                  v > (current.appointment.required[k] ?? 0) &&
                  !(k.startsWith('transport:') && current.appointment.required[k]),
              )
              .map(([k]) => (
                <Button
                  key={k}
                  label={`Prioritize ${criterionLabels[k] ?? k}`}
                  onPress={() => void rank(current, 'priority', k)}
                />
              ))}
          </View>
          {!loading && !error && !matches.length && <Text>No eligible Buddies at this time.</Text>}
          {matches.map((m) => {
            const a = current.appointment;
            const civil = appointmentCivilTime(a.start, m.timeZone);
            return (
              <View key={m.buddyId} style={styles.card}>
                <Text style={styles.label}>
                  {m.displayName ?? 'Buddy'} · {(m.scoreBp / 100).toFixed(2)}% match
                </Text>
                <Text>
                  {m.meetingPlace} · {civil.date} {civil.time} ({m.timeZone})
                </Text>
                <Text>{m.arrivalKnown ? 'Arrival estimate verified' : 'Arrival estimate unavailable'}</Text>
                <Text>
                  {m.quoteMinor === null
                    ? 'Price unavailable'
                    : m.currency === 'USD'
                      ? `USD ${(m.quoteMinor / 100).toFixed(2)}`
                      : `${m.quoteMinor} minor units (${m.currency ?? 'currency unknown'})`}
                </Text>
                <MatchExplanation match={m} />
                {a.currency === 'USD' && m.currency === a.currency && m.quoteMinor !== null && (
                  <Button
                    label="Review offer"
                    onPress={() => reviewOffer(current, m, tripId)}
                  />
                )}
              </View>
            );
          })}
          {!loading && !error && matches.length < total && (
            <Button label="More Buddies" onPress={() => void rank(current, order, priority, true)} />
          )}
        </>
      )}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  heading: { ...typography.heading, color: color.ink },
  label: { ...typography.bodyStrong, color: color.ink },
  button: {
    padding: space.sm,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    alignSelf: 'flex-start',
  },
  sorts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  card: { gap: space.xs, paddingVertical: space.md },
});
