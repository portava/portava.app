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

import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { LayoverOverview } from '../../services/layover.ts';
import type { CachedLayoverPlan } from '../../lib/layoverPlanCache.ts';
import { airportHour, flightNews, linkedAgain, type FlightLink, type FlightNews } from '../../features/trips/layover/tripLayoverConnections.ts';
import { NEW_TIME, type LayoverJourneyState } from '../../features/trips/layover/useLayoverJourney.ts'; import { joinSentences, tr } from '../../i18n/index.ts';

function announce(text: string): void {
  // A browser says what appears with the role "alert" by itself.
  if (Platform.OS === 'web') return;
  // Queued, so that it does not cut off what is being read.
  try { AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true }); } catch { /* not available */ }
}

/** What the old time still stands for on the page below. */
function belowWords(news: FlightNews, counts: { departureTime: string | null }, zone: string | null, countdown: boolean, kept: boolean): string | null {
  if (news.later && !news.lands) return null; // it says both times itself, and neither is the old one
  if (kept) return tr('layover.returnTimeBelowFromBefore');
  if (news.cancelled || news.missed) return tr(countdown ? 'layover.countdownBelowStillRunsTo' : 'layover.pageStillCountsTo', { time: airportHour(counts.departureTime, zone) });
  return tr(countdown && news.leaves && !news.later ? 'layover.countdownBelowUsesOldTime' : 'layover.pageUsesOldTime');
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
  const news = j && counts && running && theirs ? flightNews({ arrival: j.arrivalFlight, departure: journey.telling ? null : j.departureFlight }, counts, zone, nowMs, journey.untold) : null;
  // The server takes a flight's time over for an active layover, and not from a flight that has left.
  const link = j && news && !news.cancelled && !news.gone && !news.missed && status !== 'returning' ? linkedAgain(j) : null;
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
  const below = news && counts && (!failure || kept.returnTime) ? belowWords(news, counts, zone, status === 'active', failure !== null) : null;
  const words = news ? joinSentences(news.said, below) : null;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (key === null || words === null || told.current === key) return;
    told.current = key;
    announce(words);
  }, [key, words]);
  const thanked = useRef<object | null>(null);
  const runs = shown && counts ? tr('layover.layoverNowRunsFromTo', { from: airportHour(counts.arrivalTime, zone), to: airportHour(counts.departureTime, zone) }) : null;
  useEffect(() => {
    if (!mine?.saved || key !== null || runs === null || thanked.current === mine) return;
    thanked.current = mine;
    const done = runs;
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
  const text = news.urgent ? styles.onUrgent : styles.onCalm;
  return (
    <View style={[styles.card, news.urgent ? styles.urgent : styles.calm]} testID={news.urgent ? 'layover-flight-warning-urgent' : 'layover-flight-warning-calm'}>
      <View style={styles.row}>
        <AlertTriangle size={20} color={news.urgent ? color.onInk : '#B07000'} />
        <View style={styles.words}>
          <Text style={[styles.said, text]} accessibilityRole={alert ? 'alert' : undefined}>{news.said}</Text>
          {below ? <Text style={[styles.below, text]}>{below}</Text> : null}
        </View>
      </View>
      {link ? (
        <Pressable
          accessibilityRole="button" accessibilityState={{ disabled: sending !== null, busy: sending === NEW_TIME }} testID="layover-flight-warning-use"
          style={[styles.btn, news.urgent ? styles.btnUrgent : styles.btnCalm]} disabled={sending !== null} onPress={() => onUse(link)}
        >
          {sending === NEW_TIME ? <ActivityIndicator size="small" color={news.urgent ? color.ink : color.onInk} /> : <Text style={news.urgent ? styles.btnUrgentText : styles.btnCalmText}>{news.use}</Text>}
        </Pressable>
      ) : saved ? (
        <View style={styles.row} testID="layover-flight-warning-saved">
          <ActivityIndicator size="small" color={news.urgent ? color.onInk : color.deep} />
          <Text style={[styles.below, styles.words, text]}>{tr('layover.savedReadingNewTimes')}</Text>
        </View>
      ) : null}
      {problem ? <Text style={[styles.below, text]} accessibilityRole="alert" testID="layover-flight-warning-problem">{problem}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:          { borderRadius: radius.lg, padding: space.lg, gap: space.md, alignSelf: 'stretch' },
  urgent:        { backgroundColor: color.signalStrong },
  calm:          { backgroundColor: '#FFF4E5', borderWidth: 1, borderColor: color.warn },
  row:           { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  words:         { flex: 1 },
  said:          { ...t.bodyStrong },
  below:         { ...t.small, marginTop: 2 },
  onUrgent:      { color: color.onInk },
  onCalm:        { color: color.ink },
  btn:           { alignSelf: 'flex-start', minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.lg },
  btnUrgent:     { backgroundColor: color.paperRaised },
  btnUrgentText: { ...t.bodyStrong, color: color.ink },
  btnCalm:       { backgroundColor: color.deep },
  btnCalmText:   { ...t.bodyStrong, color: color.onInk },
});
