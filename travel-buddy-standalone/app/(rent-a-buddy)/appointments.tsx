import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, BadgeCheck, CalendarClock, CircleHelp, MapPin } from 'lucide-react-native';
import { appointmentCivilTime, appointmentWords } from '../../src/lib/rentBuddyAppointmentTime';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { SettingsButton } from '../../src/components/settings/SettingsUI.tsx';
import { Big, DayBlock, Heading, Line, PAD, Words, column } from '../../src/components/rentabuddy/BookingKit.tsx';
import {
  changeSlotAlert, openSlotAlert, listSlotAlerts, type SlotWatch,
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
import { useCriterionNames } from '../../src/hooks/useCriterionNames.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { currencyDigits } from '../../src/lib/currencyDigits.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

/** A price of an offer. Without a currency it is no price. */
const quoteWords = (minor: number, currency: string | null | undefined) =>
  currency ? `${currency} ${(minor / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency))}` : 'Price unavailable';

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
    <View style={styles.why}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }} {...webState({ expanded })}
        onPress={() => setExpanded(!expanded)}
        style={({ pressed }) => [styles.whyButton, pressed && styles.pressed]}
      >
        <Text style={styles.whyText}>{expanded ? 'Hide match details' : 'Why this match?'}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.whyList}>
          {Object.entries(factorLabels).map(([key, label]) => {
            const points = match.features[key];
            if (points === undefined) return null;
            if (key === 'arrival' && !match.arrivalKnown)
              return <Words key={key}>Arrival margin unknown · scored at {(points / 100).toFixed(2)}%.</Words>;
            return (
              <Words key={key}>
                {label} · {(points / 100).toFixed(2)}%
              </Words>
            );
          })}
          <Words as="strong">Price does not affect the match score.</Words>
        </View>
      )}
    </View>
  );
}

/** The order of the offers: the one in force is ink. */
function Sort({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={onPress} style={({ pressed }) => [styles.sort, on && styles.sortOn, pressed && styles.pressed]}>
      <Text style={[styles.sortText, on && styles.sortTextOn]}>{label}</Text>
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
  return <View style={styles.later}>
    <SettingsButton tone="paper" label="Find later times for this Buddy" onPress={() => void load()} />
    {loading && <Words as="quiet">Checking later times…</Words>}
    {!!notice && <Words as="strong" accessibilityRole="alert">{notice}</Words>}
    {page && !page.options.length && <Words>No verified later time for this Buddy in these requests.</Words>}
    {page?.options.map(({ request, match, validUntil }) => {
      const civil = appointmentCivilTime(request.appointment.start, match.timeZone);
      return <View key={request.termsDigest} style={styles.laterRow}>
        <DayBlock date={civil.date} />
        <View style={styles.words}>
          <Words as="strong">{match.displayName ?? 'Buddy'} · {appointmentWords(civil, match.timeZone)} · {match.meetingPlace}</Words>
          <Text style={styles.laterPrice}>{match.quoteMinor === null ? 'Price unavailable' : quoteWords(match.quoteMinor, match.currency)}</Text>
          {match.currency === 'USD' && match.quoteMinor !== null && <SettingsButton small tone="ink" label="Review later offer" onPress={() => {
            if (Date.now() < validUntil * 1000) reviewOffer(request, match, tripId);
            else void load();
          }} />}
        </View>
      </View>;
    })}
    {page?.next && <SettingsButton tone="paper" label="Check more published times" onPress={() => void load(page.next!)} />}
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
  const criterion = useCriterionNames();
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
    <View style={styles.page}>
    <BuddyPageHeader inColumn title="Fixed appointments" onBack={current ? () => void loadRequests() : undefined} />
    <ScrollView contentContainerStyle={[column, styles.body, { paddingBottom: insets.bottom + 40 }]} showsVerticalScrollIndicator={false}>
      {!!alertNotice && <View style={styles.notice}><Words as="strong" accessibilityRole="alert">{alertNotice}</Words></View>}
      {alertId && <SettingsButton tone="ink" label="Review the alerted appointment" onPress={()=>void resolveAlert(alertId)} />}
      {!current && !!market && <Big most={44} inset={2 * PAD} style={styles.city}>{market}</Big>}
      {requested === '1' && !current && (
        <Words as="lead">{occurrences ? `Published results for ${requests.length} of ${occurrences.split(',').length} requested starts. Refresh to check the others.` : 'Request recorded. Verified offers will appear here when available.'}</Words>
      )}
      {error ? (
        <View style={styles.notice}>
          <Words as="strong" accessibilityRole="alert">{error}</Words>
          <SettingsButton tone="ink" label="Refresh appointments" onPress={loadRequests} />
        </View>
      ) : null}
      {current && (
        <View style={styles.pass}>
          <Big most={40} inset={4 * PAD} style={styles.passCity}>{current.appointment.market}</Big>
          <Text style={styles.passFacts}>{buddyServiceName(current.appointment.service)} · Party of {current.appointment.party}</Text>
        </View>
      )}
      {loading && <View style={styles.loading}>
        <Words as="quiet">Checking availability…</Words>
        {current ? <ShimmerBox width="100%" height={240} borderRadius={corner.card} /> : [0, 1, 2].map((i) => (
          <View key={i} style={styles.row}>
            <ShimmerBox width={66} height={82} borderRadius={20} />
            <View style={styles.words}><ShimmerBox width="52%" height={18} borderRadius={9} /><ShimmerBox width="78%" height={13} borderRadius={7} /></View>
          </View>
        ))}
      </View>}
      {!current && requests.length > 0 && <View>
        {requests.map((r) => {
          const at = new Date(r.appointment.start * 1000).toISOString().replace('T', ' ').slice(0, 16);
          return (
            <Pressable
              key={r.termsDigest}
              accessibilityRole="button"
              accessibilityLabel={`${r.appointment.market} · ${r.appointment.service} · ${at} UTC · Party of ${r.appointment.party}`}
              onPress={() => void rank(r, 'compatibility')}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <DayBlock date={at.slice(0, 10)} below="UTC" />
              <View style={styles.words}>
                <Text style={styles.rowTitle}>{buddyServiceName(r.appointment.service)}</Text>
                <Words as="quiet">{r.appointment.market} · {at.slice(11)} UTC · Party of {r.appointment.party}</Words>
              </View>
              <ArrowRight size={22} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          );
        })}
      </View>}
      {!current && !loading && !error && !requests.length && (
        <View style={styles.empty}><EmptyState icon={CalendarClock} title="No appointments yet" description="No verified appointment requests are available for this market." /></View>
      )}
      {!current && (
        <SettingsButton
          tone="main"
          label="Request matching offers"
          onPress={() =>
            router.push({
              pathname: '/(rent-a-buddy)/request-appointment' as any,
              params: { market, tripId, bookingDate, service, party },
            })
          }
        />
      )}
      {!current && !loading && <SettingsButton label="Refresh offers" onPress={loadRequests} />}
      {!current && <SettingsButton label="My exact-slot alerts" onPress={()=>void loadAlerts()} />}
      {!current && watchPage && <View style={styles.later}>
        {!watchPage.watches.length && <Words>No active slot alerts.</Words>}
        {watchPage.watches.map(w=><View key={w.id} style={styles.watch}>
          <Text style={styles.rowTitle}>{dayTime(w.starts_at)}</Text>
          <Words as="quiet">{w.notified_at?'Alert issued':'Watching'}</Words>
          <View style={styles.sorts}>
            <SettingsButton small tone="ink" label="Check exact slot" onPress={()=>void resolveAlert(w.id)}/>
            <SettingsButton small tone="paper" label="Cancel alert" onPress={async()=>{
              const seq=++alertSeq.current;
              const r=await changeSlotAlert('cancel',w.buddy_id,w.digest);
              if(seq!==alertSeq.current)return;
              if(r.ok) await loadAlerts();
              else if(noReply(r)) {if(await loadAlerts())setAlertNotice('Rumazi did not answer. The alerts below were read again just now.');else setAlertNotice(REPEAT_IS_SAFE);}
              else setAlertNotice('Cancellation could not be confirmed.');
            }}/>
          </View>
        </View>)}
        {watchPage.next && <SettingsButton tone="paper" label="More alerts" onPress={()=>void loadAlerts(watchPage.next!)} />}
      </View>}
      {current && (
        <>
          {buddyId && <>
            <SettingsButton label="Alert me about this Buddy at the original time" onPress={async()=>{
              const seq=++alertSeq.current;
              const r=await changeSlotAlert('watch',buddyId,current.termsDigest,current.sourceVersion);
              if(seq===alertSeq.current) setAlertNotice(r.ok && r.data.watchId?'Slot alert saved. You will still need to review and request the offer.':noReply(r)?REPEAT_IS_SAFE:'The alert could not be saved. Refresh this appointment.');
            }}/>
            <LaterBuddyTimes key={buddyId + current.termsDigest + current.sourceVersion} original={current} buddyId={buddyId} tripId={tripId} />
            <Heading style={styles.all}>All eligible Buddies at the original time</Heading>
          </>}
          <View style={styles.sorts}>
            {(['compatibility', 'price_asc', 'price_desc'] as const).map((s, i) => (
              <Sort
                key={s}
                on={order === s}
                label={['Best match', 'Price low to high', 'Price high to low'][i]!}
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
                <Sort
                  key={k}
                  on={order === 'priority' && priority === k}
                  label={`Prioritize ${criterion.name(k)}`}
                  onPress={() => void rank(current, 'priority', k)}
                />
              ))}
          </View>
          {!loading && !error && !matches.length && <Words as="lead">No eligible Buddies at this time.</Words>}
          {matches.map((m) => {
            const a = current.appointment;
            const civil = appointmentCivilTime(a.start, m.timeZone);
            return (
              <View key={m.buddyId} style={styles.offer}>
                <View style={styles.offerTop}>
                  <Text style={styles.offerName}>{m.displayName ?? 'Buddy'}</Text>
                  <View style={styles.score}><Text style={styles.scoreText}>{(m.scoreBp / 100).toFixed(2)}% match</Text></View>
                </View>
                <View style={styles.facts}>
                  <Line icon={CalendarClock} words={styles.fact}>{appointmentWords(civil, m.timeZone)}</Line>
                  <Line icon={MapPin} words={styles.fact}>{m.meetingPlace}</Line>
                  <Line icon={m.arrivalKnown ? BadgeCheck : CircleHelp} words={styles.fact}>{m.arrivalKnown ? 'Arrival estimate verified' : 'Arrival estimate unavailable'}</Line>
                </View>
                <Big most={38} inset={4 * PAD} style={[styles.offerPrice, m.quoteMinor === null && styles.offerNoPrice]}>
                  {m.quoteMinor === null
                    ? 'Price unavailable'
                    : quoteWords(m.quoteMinor, m.currency)}
                </Big>
                <MatchExplanation match={m} />
                {a.currency === 'USD' && m.currency === a.currency && m.quoteMinor !== null && (
                  <SettingsButton
                    tone="main"
                    label="Review offer"
                    onPress={() => reviewOffer(current, m, tripId)}
                  />
                )}
              </View>
            );
          })}
          {!loading && !error && matches.length < total && (
            <SettingsButton label="More Buddies" onPress={() => void rank(current, order, priority, true)} />
          )}
        </>
      )}
    </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.88 },
  body: { paddingHorizontal: PAD, paddingTop: 10, gap: 14 },
  words: { flex: 1, gap: 5, alignItems: 'flex-start' },
  city: { color: brand.ink },
  notice: { gap: 14, borderRadius: corner.tile, padding: PAD, backgroundColor: brand.tint },
  loading: { gap: 14 },
  empty: { marginHorizontal: -24 },

  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 98, paddingVertical: 8 },
  rowTitle: { ...voice.card, color: brand.ink },

  pass: { borderRadius: corner.card, padding: 22, gap: 2, backgroundColor: brand.ink },
  passCity: { color: brand.paper },
  passFacts: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.accent },

  all: { marginTop: 22 },
  sorts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sort: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.soft },
  sortOn: { backgroundColor: brand.ink },
  sortText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  sortTextOn: { color: brand.paper },

  offer: { borderRadius: corner.card, padding: 22, gap: 14, backgroundColor: brand.soft },
  offerTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 8 },
  offerName: { ...voice.section, color: brand.ink, flexShrink: 1 },
  score: { borderRadius: 17, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: brand.ink },
  scoreText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.paper, fontVariant: ['tabular-nums'] },
  facts: { gap: 8 },
  fact: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3 },
  offerPrice: { color: brand.ink, fontVariant: ['tabular-nums'] },
  offerNoPrice: { ...voice.card },
  why: { gap: 10 },
  whyButton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  whyText: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, textDecorationLine: 'underline' },
  whyList: { gap: 7 },

  later: { gap: 14, borderRadius: corner.card, padding: PAD, backgroundColor: brand.soft },
  laterRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  laterPrice: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  watch: { gap: 6 },
});
