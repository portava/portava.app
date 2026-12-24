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
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch'; import { codeText, formatDateTime, formatPercent, formatStoredDay, formatStoredClock, formatWithCode, isolate, tr } from '../../src/i18n/index.ts';

const factorLabels = {
  expertise: tr('buddyBooking.expertiseFit'),
  language: tr('buddyBooking.languageFit'),
  other: tr('buddyBooking.otherPreferenceFit'),
  arrival: tr('buddyBooking.arrivalMargin'),
  reliability: tr('buddyBooking.serviceReliabilityEstimate'),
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
        <Text style={styles.label}>{expanded ? tr('buddyBooking.hideMatchDetails') : tr('buddyBooking.whyThisMatch')}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.card}>
          {Object.entries(factorLabels).map(([key, label]) => {
            const points = match.features[key];
            if (points === undefined) return null;
            if (key === 'arrival' && !match.arrivalKnown)
              return <Text key={key}>{tr('buddyBooking.arrivalMarginUnknownScored', { percent: formatPercent((points / 100).toFixed(2)) })}</Text>;
            return (
              <Text key={key}>
                {label} · {formatPercent((points / 100).toFixed(2))}
              </Text>
            );
          })}
          <Text>{tr('buddyBooking.priceDoesNotAffectMatchScore')}</Text>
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
      setNotice(tr('buddyBooking.theseTimesNeedFreshAvailabilityCheck'));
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
      if (generation.current === current) setNotice(tr('buddyBooking.laterTimesCouldNotVerifiedRefreshOriginal'));
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }
  return <View style={styles.card}>
    <Button label={tr('buddyBooking.findLaterTimesBuddy')} onPress={() => void load()} />
    {loading && <Text>{tr('buddyBooking.checkingLaterTimes')}</Text>}
    {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
    {page && !page.options.length && <Text>{tr('buddyBooking.noVerifiedLaterTimeBuddyTheseRequests')}</Text>}
    {page?.options.map(({ request, match, validUntil }) => {
      const civil = appointmentCivilTime(request.appointment.start, match.timeZone);
      return <View key={request.termsDigest}>
        <Text>{isolate(match.displayName ?? tr('buddyBooking.buddy'))} · {formatStoredDay(civil.date)} {formatStoredClock(civil.time)} ({match.timeZone}) · {isolate(match.meetingPlace)}</Text>
        <Text>{match.quoteMinor === null ? tr('buddyBooking.priceUnavailable') : match.currency === 'USD' ? formatWithCode((match.quoteMinor / 100).toFixed(2), 'USD') : tr('buddyBooking.minorUnits', { quoteMinor: match.quoteMinor, currency: match.currency ?? '' })}</Text>
        {match.currency === 'USD' && match.quoteMinor !== null && <Button label={tr('buddyBooking.reviewLaterOffer')} onPress={() => {
          if (Date.now() < validUntil * 1000) reviewOffer(request, match, tripId);
          else void load();
        }} />}
      </View>;
    })}
    {page?.next && <Button label={tr('buddyBooking.checkMorePublishedTimes')} onPress={() => void load(page.next!)} />}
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
    else {if(!isTemporaryFailure(r))setWatchPage(undefined);setAlertNotice(tr('buddyBooking.slotAlertsCouldNotLoaded'));}
    return r.ok;
  }
  async function resolveAlert(id:string) {
    const seq=++alertSeq.current;
    const r=await openSlotAlert(id);
    if(seq!==alertSeq.current) return;
    if(r.ok && r.data.validUntil*1000>Date.now()){
      if(r.data.request.appointment.currency==='USD' && r.data.match.currency==='USD' && r.data.match.quoteMinor!==null)
        reviewOffer(r.data.request,r.data.match,tripId);
      else setAlertNotice(tr('buddyBooking.aVerifiedPriceUsdNeededOpenCheckout'));
    }
    else if(isTemporaryFailure(r)) setAlertNotice(tr('buddyBooking.thisSlotCouldNotCheckedPleaseTry'));
    else setAlertNotice(tr('buddyBooking.thisSlotNoLongerVerifiedCheckCurrent'));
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
        setError(tr('buddyBooking.yourAppointmentRequestsCouldNotLoaded'));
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
    if (!r.ok && more && isTemporaryFailure(r)) { setError(tr('buddyBooking.moreOffersCouldNotLoadedPleaseTry')); return; }
    if (!r.ok) {
      setMatches([]);
      setTotal(0);
      setError(tr('buddyBooking.availabilityChangedCouldNotReadRefresh'));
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
      <Button label={tr('common.back')} onPress={() => (current ? void loadRequests() : router.back())} />
      <Text style={styles.heading}>{tr('buddyBooking.fixedAppointments')}</Text>
      {!!alertNotice && <Text accessibilityRole="alert">{alertNotice}</Text>}
      {alertId && <Button label={tr('buddyBooking.reviewTheAlertedAppointment')} onPress={()=>void resolveAlert(alertId)} />}
      {!current && <Button label={tr('buddyBooking.myExactSlotAlerts')} onPress={()=>void loadAlerts()} />}
      {!current && watchPage && <View>
        {!watchPage.watches.length && <Text>{tr('buddyBooking.noActiveSlotAlerts')}</Text>}
        {watchPage.watches.map(w=><View key={w.id}>
          <Text>{formatDateTime(w.starts_at)} · {w.notified_at?tr('buddyBooking.alertIssued'):tr('buddyBooking.watching')}</Text>
          <Button label={tr('buddyBooking.checkExactSlot')} onPress={()=>void resolveAlert(w.id)}/>
          <Button label={tr('buddyBooking.cancelAlert')} onPress={async()=>{
            const seq=++alertSeq.current;
            const r=await changeSlotAlert('cancel',w.buddy_id,w.digest);
            if(seq!==alertSeq.current)return;
            if(r.ok) await loadAlerts();
            else if(noReply(r)) {if(await loadAlerts())setAlertNotice(tr('buddyBooking.portavaDidNotAnswerAlertsBelowWere'));else setAlertNotice(REPEAT_IS_SAFE);}
            else setAlertNotice(tr('buddyBooking.cancellationCouldNotConfirmed'));
          }}/>
        </View>)}
        {watchPage.next && <Button label={tr('buddyBooking.moreAlerts')} onPress={()=>void loadAlerts(watchPage.next!)} />}
      </View>}
      {!current && (
        <Button
          label={tr('buddyBooking.requestMatchingOffers')}
          onPress={() =>
            router.push({
              pathname: '/(rent-a-buddy)/request-appointment' as any,
              params: { market, tripId, bookingDate, service, party },
            })
          }
        />
      )}
      {requested === '1' && !current && (
        <Text>{occurrences ? tr('buddyBooking.publishedResultsRequestedStartsRefresh', { ready: requests.length, count: occurrences.split(',').length }) : tr('buddyBooking.requestRecordedVerifiedOffersWillAppear')}</Text>
      )}
      {error ? (
        <>
          <Text accessibilityRole="alert">{error}</Text>
          <Button label={tr('buddyBooking.refreshAppointments')} onPress={loadRequests} />
        </>
      ) : null}
      {loading && <Text>{tr('buddyBooking.checkingAvailability')}</Text>}
      {!current && !loading && <Button label={tr('buddyBooking.refreshOffers')} onPress={loadRequests} />}
      {!current &&
        requests.map((r) => (
          <Button
            key={r.termsDigest}
            label={tr('buddyBooking.utcPartyOf', { market: r.appointment.market, service: codeText(r.appointment.service), startInUtc: startInUtc(r.appointment.start), count: r.appointment.party })}
            onPress={() => void rank(r, 'compatibility')}
          />
        ))}
      {!current && !loading && !error && !requests.length && (
        <Text>{tr('buddyBooking.noVerifiedAppointmentRequestsAvailable')}</Text>
      )}
      {current && (
        <>
          <Text style={styles.label}>
            {tr('buddyBooking.partyOf', { market: current.appointment.market, service: codeText(current.appointment.service), count: current.appointment.party })
}
          </Text>
          {buddyId && <>
            <Button label={tr('buddyBooking.alertMeAboutBuddyOriginalTime')} onPress={async()=>{
              const seq=++alertSeq.current;
              const r=await changeSlotAlert('watch',buddyId,current.termsDigest,current.sourceVersion);
              if(seq===alertSeq.current) setAlertNotice(r.ok && r.data.watchId?tr('buddyBooking.slotAlertSavedWillStillNeedReview'):noReply(r)?REPEAT_IS_SAFE:tr('buddyBooking.theAlertCouldNotSavedRefreshAppointment'));
            }}/>
            <LaterBuddyTimes key={buddyId + current.termsDigest + current.sourceVersion} original={current} buddyId={buddyId} tripId={tripId} />
            <Text style={styles.label}>{tr('buddyBooking.allEligibleBuddiesOriginalTime')}</Text>
          </>}
          <View style={styles.sorts}>
            {(['compatibility', 'price_asc', 'price_desc'] as const).map((s, i) => (
              <Button
                key={s}
                label={[tr('buddyBooking.bestMatch'), tr('buddyBooking.priceLowToHigh'), tr('buddyBooking.priceHighToLow')][i]}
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
                  label={tr('buddyBooking.prioritize', { criterionLabel: codeText(criterionLabels[k] ?? k) })}
                  onPress={() => void rank(current, 'priority', k)}
                />
              ))}
          </View>
          {!loading && !error && !matches.length && <Text>{tr('buddyBooking.noEligibleBuddiesTime')}</Text>}
          {matches.map((m) => {
            const a = current.appointment;
            const civil = appointmentCivilTime(a.start, m.timeZone);
            return (
              <View key={m.buddyId} style={styles.card}>
                <Text style={styles.label}>
                  {tr('buddyBooking.match', { displayName: m.displayName ?? tr('buddyBooking.buddy'), percent: formatPercent((m.scoreBp / 100).toFixed(2)) })}
                </Text>
                <Text>
                  {isolate(m.meetingPlace)} · {formatStoredDay(civil.date)} {formatStoredClock(civil.time)} ({m.timeZone})
                </Text>
                <Text>{m.arrivalKnown ? tr('buddyBooking.arrivalEstimateVerified') : tr('buddyBooking.arrivalEstimateUnavailable')}</Text>
                <Text>
                  {m.quoteMinor === null
                    ? tr('buddyBooking.priceUnavailable')
                    : m.currency === 'USD'
                      ? formatWithCode((m.quoteMinor / 100).toFixed(2), 'USD')
                      : tr('buddyBooking.minorUnits', { quoteMinor: m.quoteMinor, currency: m.currency ?? tr('buddyBooking.currencyUnknown') })}
                </Text>
                <MatchExplanation match={m} />
                {a.currency === 'USD' && m.currency === a.currency && m.quoteMinor !== null && (
                  <Button
                    label={tr('buddyBooking.reviewOffer')}
                    onPress={() => reviewOffer(current, m, tripId)}
                  />
                )}
              </View>
            );
          })}
          {!loading && !error && matches.length < total && (
            <Button label={tr('buddyBooking.moreBuddies')} onPress={() => void rank(current, order, priority, true)} />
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

/** "2031-05-10 15:00", the start on the clock of UTC. */
function startInUtc(seconds: number): string {
  const iso = new Date(seconds * 1000).toISOString();
  return `${formatStoredDay(iso.slice(0, 10))} ${formatStoredClock(iso.slice(11, 16))}`;
}
