/**
 * LayoverFlightWarning: the warning at the very top of a layover's page. The next flight now leaves at another time than
 * the page counts with, or is cancelled, or the arriving one has another time. Somebody else on the trip can change a
 * flight, and that never moves this layover: until its traveller takes the new time over, the countdown, "back by" and
 * "you have time" below are all about the old one.
 *
 * It measures against the times the page itself shows, not against what was saved. So after "Use the new time" it goes
 * only when the countdown below is the new one, and it also stands on the page that could not be loaded and shows the
 * return time it kept.
 *
 * It can come late, when the page is already being read. On a page that nobody has scrolled it takes its place at the top.
 * On a scrolled page, or with a screen reader, it lies over the top of the page and moves nothing; it takes its place when
 * the page is back at its top. It is announced once for each piece of news.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';

import { brand, corner } from '../../theme/brand.ts';
import { lay, press } from './layoverKit.tsx';
import type { LayoverOverview } from '../../services/layover.ts';
import type { CachedLayoverPlan } from '../../lib/layoverPlanCache.ts';
import { airportHour, flightNews, linkedAgain, type FlightLink, type FlightNews, type TripFlight } from '../../features/trips/layover/tripLayoverConnections.ts';
import { NEW_TIME, type LayoverJourneyState } from '../../features/trips/layover/useLayoverJourney.ts'; import { overviewDisruptionOf } from './layoverDisruptionView.ts'; import { tripHasOldFlight } from './layoverNewFlight.ts';

function announce(text: string): void {
  // A browser says what appears with the role "alert" by itself.
  if (Platform.OS === 'web') return;
  // Queued, so that it does not cut off what is being read.
  try { AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true }); } catch { /* not available */ }
}

/** What the old time still stands for on the page below. */
function belowWords(news: FlightNews, counts: { departureTime: string | null }, zone: string | null, countdown: boolean, kept: boolean, /** The time below is that of the new flight, and the trip still has the old one. */ rebooked: boolean): string | null {
  if (rebooked && news.leaves && !news.lands && !kept) return 'Your trip still has the time of your old flight.';
  if (news.later && !news.lands) return null; // it says both times itself, and neither is the old one
  if (kept) return 'The return time below is still from before that.';
  if (rebooked && news.cancelled) return `A new flight is recorded here. ${countdown ? 'The countdown below runs' : 'This page counts'} to ${airportHour(counts.departureTime, zone)}.`;
  if (news.cancelled || news.missed) return `${countdown ? 'The countdown below still runs' : 'This page still counts'} to ${airportHour(counts.departureTime, zone)}.`;
  return `${countdown && news.leaves && !news.later ? 'The countdown below' : 'This page'} still uses the old time.`;
}

interface Page {
  journey: LayoverJourneyState;
  overview: LayoverOverview | null;
  /** The page could not be loaded, and shows what it kept: a return time, when there is one. */
  failure: { reason: string; accessDenied?: boolean } | null;
  kept: { returnTime: boolean; plan: CachedLayoverPlan | null };
  nowMs: number;
  /** Says in passing that the page counts with the new time now. */
  say: (text: string) => void;
}

export function useFlightWarning({ journey, overview, failure, kept, nowMs, say }: Page) {
  const { read, sending, result, attach } = journey;
  const j = read?.state === 'ok' ? read.data : null;
  const status = overview?.session.status;
  const zone = overview?.airport.timezone ?? kept.plan?.airport.timezone ?? null;
  const counts = failure
    ? { arrivalTime: null, departureTime: kept.plan?.schedule?.departureTime ?? overview?.session.departureTime ?? j?.agreement.departure?.layover ?? null }
    : overview ? { arrivalTime: overview.session.arrivalTime, departureTime: overview.session.departureTime } : null;
  const running = counts?.departureTime ? Date.parse(counts.departureTime) > nowMs : false;
  const theirs = failure?.reason !== 'gone' && !failure?.accessDenied && (status === undefined || status === 'active' || status === 'returning');
  // While the person's own word about the next flight is on its way to the trip, what the trip still says is no news.
  const rebooked = !!j && !!counts && tripHasOldFlight(overviewDisruptionOf(overview?.disruption), j.departureFlight) && Date.parse(counts.departureTime ?? '') !== Date.parse(j.departureFlight?.bestKnownDeparture.at ?? ''); // the person's own word is about another flight then, and the trip has nothing newer
  const saidWith = (departure: TripFlight | null) => (j && counts && running && theirs ? flightNews({ arrival: j.arrivalFlight, departure }, counts, zone, nowMs, rebooked ? counts.departureTime : journey.untold) : null);
  const first = saidWith(journey.telling ? null : j?.departureFlight ?? null), found = rebooked && first?.missed ? saidWith(null) : first; // the connection that was missed is the one to the old flight
  const news = found && rebooked && !found.missed ? { ...found, urgent: false } : found; // the numbers below are the new flight's already
  // The server takes a flight's time over for an active layover, and not from a flight that has left.
  const link = j && news && !news.cancelled && !news.gone && !news.missed && status !== 'returning' && !rebooked ? linkedAgain(j) : null; // it would bring back the hour of the old flight
  const mine = result?.by === NEW_TIME ? result : null;
  const saved = mine?.saved === true && link === null;

  // ── Where it may appear ──
  const key = news?.key ?? null;
  const [scrolled, setScrolled] = useState(false), [reading, setReading] = useState(false), [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<string | null>(null);
  const [spot, setSpot] = useState<'top' | 'over' | 'moved'>('top');
  if (key !== seen) {
    setSeen(key);
    if (seen === null) setSpot(scrolled || (reading && open) ? 'over' : 'top');
  }
  const away = useRef(false);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const now = e.nativeEvent.contentOffset.y > 8;
    if (now === away.current) return;
    away.current = now;
    setScrolled(now);
    if (!now) setSpot((s) => (s === 'over' ? 'moved' : s));
  }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return; // a browser does not tell
    let mounted = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => { if (mounted) setReading(on); }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener('screenReaderChanged', setReading);
    return () => { mounted = false; listener?.remove(); };
  }, []);
  const shown = overview !== null && !failure;
  useEffect(() => { if (shown && reading) setOpen(true); }, [shown, reading]);

  // ── What is said once ──
  const below = news && counts && (!failure || kept.returnTime) ? belowWords(news, counts, zone, status === 'active', failure !== null, rebooked) : null;
  const words = news ? [news.said, below].filter(Boolean).join(' ') : null;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (key === null || words === null || told.current === key) return;
    told.current = key;
    announce(words);
  }, [key, words]);
  const thanked = useRef<object | null>(null);
  const runs = shown && counts ? `from ${airportHour(counts.arrivalTime, zone)} to ${airportHour(counts.departureTime, zone)}` : null;
  useEffect(() => {
    if (!mine?.saved || key !== null || runs === null || thanked.current === mine) return;
    thanked.current = mine;
    const done = `Done. This layover now runs ${runs}.`;
    say(done);
    announce(done);
  }, [mine, key, runs, say]);

  return {
    /** It is on the page: nothing below needs to offer the same again. */
    stands: news !== null,
    over: news !== null && shown && spot === 'over',
    onScroll,
    card: news ? (
      <LayoverFlightWarning
        news={news} below={below} alert={spot !== 'moved'} link={link} sending={sending} saved={saved} problem={mine && !mine.saved ? mine.text : null}
        onUse={(l) => { void attach(NEW_TIME, l); }}
      />
    ) : null,
  };
}

interface Props {
  news: FlightNews;
  below: string | null;
  /** It has just appeared, and has not only changed its place. */
  alert: boolean;
  link: FlightLink | null;
  sending: string | null;
  /** The new time is stored, and the page is being read again. */
  saved: boolean;
  problem: string | null;
  onUse: (link: FlightLink) => void;
}

function LayoverFlightWarning({ news, below, alert, link, sending, saved, problem, onUse }: Props) {
  return (
    <View style={[styles.card, news.urgent ? styles.urgent : styles.calm]} testID={news.urgent ? 'layover-flight-warning-urgent' : 'layover-flight-warning-calm'}>
      <View style={styles.row}>
        <AlertTriangle size={28} strokeWidth={2.4} color={brand.ink} />
        <View style={styles.words}>
          <Text style={styles.said} accessibilityRole={alert ? 'alert' : undefined}>{news.said}</Text>
          {below ? <Text style={styles.below}>{below}</Text> : null}
        </View>
      </View>
      {link ? (
        <Pressable
          accessibilityRole="button" accessibilityLabel={news.use} accessibilityState={{ disabled: sending !== null, busy: sending === NEW_TIME }} testID="layover-flight-warning-use"
          style={press(lay.button)} disabled={sending !== null} onPress={() => onUse(link)}
        >
          {sending === NEW_TIME ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={lay.buttonText}>{news.use}</Text>}
        </Pressable>
      ) : saved ? (
        <View style={styles.row} testID="layover-flight-warning-saved">
          <ActivityIndicator size="small" color={brand.ink} />
          <Text style={[styles.below, styles.words]}>Saved. Reading the new times for this page.</Text>
        </View>
      ) : null}
      {problem ? <Text style={styles.below} accessibilityRole="alert" testID="layover-flight-warning-problem">{problem}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:   { borderRadius: corner.card, padding: 20, gap: 16, alignSelf: 'stretch' },
  urgent: { backgroundColor: brand.orange },
  calm:   { backgroundColor: brand.tint },
  row:    { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  words:  { flex: 1 },
  said:   { fontSize: 20, lineHeight: 25, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  below:  { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginTop: 4 },
});
