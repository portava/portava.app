/**
 * TripTodayCard — §11 Today on screen. census-trips TR193, TR317, TR319, TR172.
 *
 * THE ORDER IS THE POINT
 * ======================
 * §11.2 asks five questions in order — where am I now, what is next, who is
 * around, what can I do, what changed — and the projection answers them in
 * that order, naming the field for each. The card renders them in that
 * order and nothing else above them. When the §17.2 switch is not NORMAL the
 * banner comes first, because "safety / official help / location
 * coordination" IS the answer to every question, and discovery is not shown
 * at all while the server says it is suppressed.
 *
 * WHAT A FAILED READ LOOKS LIKE
 * =============================
 * A Today that could not be read, or that §19.1 refused as stale or of
 * another schema, renders as "unavailable" with the reason. It never renders
 * as a quiet day: an empty card and a clean card look the same.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLatestRead } from '../shared/latestRead.ts'; import { router } from 'expo-router'; import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { AlertTriangle, CloudOff, Navigation, Plane } from 'lucide-react-native';

import { brand, corner, displayText } from '../../../theme/brand.ts';
import { dot } from '../../../theme/tokens.ts';
import { CardWaiting, tripCard, tripCardInk } from '../shared/tripLook.tsx';
import {
  fetchTripToday, todayHeadline, todayWhy, todayAnswers, attentionBanner, openThings, unreadPlansLine, type TodayCurrentPlan, type TodayRead,
} from './tripToday.ts';
import { startNavigation, resolveNavigationReturn } from '../crew/tripNavigationHandoff.ts';
import { phaseView } from './tripPhase.ts'; import { tripZoneNote } from '../shared/tripWords.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

interface Props {
  tripId: string;
  /** Test seam — the real fetcher by default. */
  load?: typeof fetchTripToday;
  /** The §17.2 mode after each read (null when Today could not be read), so the screen can mount §17.3's rescue entry under it. */
  onAttention?: (mode: string | null) => void;
  /** Goes to the card with the emergency numbers, further down the page. The warning has a button for it. */
  onHelp?: () => void;
  /** §10.3 test seams — the real navigation handoff and its callback by default. */
  startNav?: typeof startNavigation;
  resolveNav?: typeof resolveNavigationReturn;
}

export function TripTodayCard({ tripId, load = fetchTripToday, onAttention, onHelp, startNav = startNavigation, resolveNav = resolveNavigationReturn }: Props) {
  const [read, setRead] = useState<TodayRead | undefined>(undefined);
  const [navNote, setNavNote] = useState<string | null>(null);

  // Latest read wins: a slower answer for a previous trip id or an earlier
  // read must not be drawn — nor steer §17.2's switch — over a newer one (§79).
  const begin = useLatestRead();
  const run = useCallback(async (quietly = false) => {
    const current = begin();
    if (!quietly) setRead(undefined); // quietly: what is shown stays until there is an answer
    try {
      const r = await load(tripId);
      if (!current() || (quietly && (r.state === 'off' || (r.state === 'unavailable' && !r.reason)))) return; // the server was not reached, or not asked: a login that ran out is not renewed without a connection
      setRead(r);
      onAttention?.(r.state === 'ok' ? r.today.attention.mode : null);
    } catch (e: any) {
      if (!current() || quietly) return;
      setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') });
      onAttention?.(null);
    }
  }, [tripId, load, onAttention, begin]);

  useEffect(() => { void run(); }, [run]); const again = useCallback((quietly: boolean) => { void run(quietly); }, [run]);

  // §10.3's navigation CALLBACK. Reaching Today is the traveller coming back
  // to the app, which is the only return signal this path has; a journey that
  // was never started resolves to nothing and writes nothing.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await resolveNav(tripId);
        if (!live) return;
        if (r.state === 'arrived') setNavNote('Marked you as arrived, from the navigation you started here.');
        else if (r.state === 'still_transiting') setNavNote('You are still on the way.');
      } catch { /* the callback is a courtesy; a failure must not take Today down */ }
    })();
    return () => { live = false; };
  }, [tripId, resolveNav]);

  const navigate = useCallback(async () => {
    if (read?.state !== 'ok') return;
    const plan = read.today.currentPlan;
    if (!plan) return;
    const r = await startNav(tripId, {
      planItemId: plan.id, title: plan.title, locationName: plan.locationName, startsAt: plan.startsAt,
    });
    setNavNote(r.state === 'started' ? 'Opened directions, and told your crew you are on the way.' : r.detail);
  }, [read, tripId, startNav]);

  if (read === undefined) {
    return <CardWaiting testID="trip-today-loading" />;
  }
  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <View style={tripCard.wrap} testID="trip-today-unavailable">
        <View style={tripCard.row}>
          <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1 }}>
            <Text style={tripCard.title}>Today unavailable</Text>
            <Text style={tripCard.detail}>
              This is not a quiet day; it could not be read. {errorCopy(read.detail, '')}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const today = read.today;
  const banner = attentionBanner(today);
  const answers = todayAnswers(today);
  const alarm = banner !== null || today.health === 'DISRUPTED' || today.health === 'AT_RISK';

  return (
    <View style={s.wrap} testID="trip-today-card">
      {banner ? (
        <View style={s.banner} testID="trip-today-attention">
          <AlertTriangle size={24} strokeWidth={2.2} color={brand.strong} />
          <View style={{ flex: 1 }}>
            <Text style={tripCard.title}>{banner.title}</Text>
            <Text style={[tripCard.body, s.bannerText]}>{banner.detail}</Text>
            {onHelp ? (
              <Pressable onPress={onHelp} accessibilityRole="button" testID="trip-today-help" style={({ pressed }) => [s.help, pressed && s.pressed]}>
                <Text style={s.helpText}>Get help</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={s.lead}>
        {/* The state of the day in a colour too, beside the words that say it. */}
        <View style={[s.state, alarm && s.stateAlarm]} />
        <Text style={s.headline} testID="trip-today-headline">{todayHeadline(today)}</Text>
      </View>
      {todayWhy(today) ? <Text style={s.why} testID="trip-today-why">{todayWhy(today)}</Text> : null}
      {(() => {
        // §3.2: the phase decides what this card LEADS with, and in two phases
        // what it withholds. The five answers below are unchanged and still in
        // §11.2's order — a phase reorders the lead, it does not replace them.
        const pv = phaseView(today);
        if (!pv.phase || (pv.sections.length === 0 && pv.withheld.length === 0)) return null;
        return (
          <View style={s.phase} testID="trip-today-phase">
            {pv.sections.map((sec) => (
              <View key={sec.key} style={s.answerRow} testID={`trip-today-phase-${sec.key}`}>
                <Text style={s.question}>{sec.label}</Text>
                <Text style={s.answer}>{sec.detail}</Text>
              </View>
            ))}
            {pv.withheld.map((w) => (
              <Text key={w.key} style={tripCardInk.detail} testID={`trip-today-phase-withheld-${w.key}`}>{w.reason}</Text>
            ))}
          </View>
        );
      })()}
      {unreadPlansLine(today) ? <Text style={[s.detail, s.zone]} testID="trip-today-unread-plans">{unreadPlansLine(today)}</Text> : null}<View style={s.answers}>
        {answers.map((a, i) => (
          <View key={a.key} style={s.answerRow} testID={`trip-today-answer-${i}-${a.key}`}>
            <Text style={s.question}>{a.question}</Text>
            <Text style={s.answer}>{a.answer}</Text>
          </View>
        ))}
      </View>
      {today.unresolvedActions.length > 0 ? (
        <View style={s.actions} testID="trip-today-actions">
          {openThings(today).map((u) => (
            <View key={u.text} style={s.open}>
              <View style={[s.openDot, u.urgent && s.stateAlarm]} />
              <Text style={[s.openText, u.urgent && s.urgent]}>{u.text}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {today.currentPlan?.layoverSessionId ? <RunningLayover key={today.currentPlan.layoverSessionId} plan={today.currentPlan} again={again} /> : today.currentPlan && (today.currentPlan.locationName ?? '').trim().length > 0 ? (
        <Pressable onPress={() => void navigate()} style={({ pressed }) => [s.navButton, pressed && s.pressed]} testID="trip-today-navigate" accessibilityRole="button"
          accessibilityLabel={`Navigate to ${today.currentPlan.locationName}`}>
          <Navigation size={19} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.navText}>Navigate to {today.currentPlan.locationName}</Text>
        </Pressable>
      ) : null}
      {navNote ? <Text style={[s.detail, s.zone]} testID="trip-today-nav-note">{navNote}</Text> : null}
      {tripZoneNote(today.timezone) ? <Text style={s.zone} testID="trip-today-zone">{tripZoneNote(today.timezone)}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCardInk.wrap, paddingVertical: 22 },
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginHorizontal: 10, marginTop: -12, marginBottom: 20, padding: 18, borderRadius: corner.tile, backgroundColor: brand.tint },
  bannerText: { marginTop: 3 },
  help: { alignSelf: 'flex-start', minHeight: 48, justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 10, borderRadius: 24, marginTop: 14, backgroundColor: brand.ink },
  helpText: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: brand.paper },
  lead: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 22 },
  state: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: brand.paper, marginTop: 11 },
  stateAlarm: { backgroundColor: brand.orange },
  headline: { ...displayText(32), color: brand.paper, flex: 1 },
  why: { ...tripCardInk.body, color: brand.onInk, paddingHorizontal: 22, marginTop: 8 },
  detail: { ...tripCardInk.detail, paddingHorizontal: 22 },
  phase: { paddingHorizontal: 22, marginTop: 18, gap: 14 },
  answers: { paddingHorizontal: 22, marginTop: 18, gap: 14 },
  answerRow: { flexDirection: 'column' },
  question: { fontSize: 14.5, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk },
  answer: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper, marginTop: 1 },
  layover: { paddingHorizontal: 22, marginTop: 18 },
  actions: { paddingHorizontal: 22, marginTop: 18, gap: 8 },
  open: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  openDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.onInk, marginTop: 7 },
  openText: { ...tripCardInk.body, flex: 1 },
  urgent: { fontWeight: '700' },
  navButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, marginHorizontal: 22, marginTop: 20,
    paddingHorizontal: 20, paddingVertical: 14, borderRadius: 27, backgroundColor: brand.orange,
  },
  navText: { ...tripCard.title, flexShrink: 1, textAlign: 'center' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  zone: { marginTop: 14, fontSize: 14, lineHeight: 19, color: brand.onInk, paddingHorizontal: 22 },
});

/**
 * The layover this person is in (census-trips TR425). The trip hands over to it while it runs, so the card leads into it
 * and offers no directions: those would also tell the crew that this person is on the way. Its flights and its end are in
 * its own card on this page (layover/TripRunningLayover.tsx).
 *
 * Whether it still runs is the server's to say. It is asked again when the person comes back to the page, from the layover
 * or from another app, and at the end of the layover while the page is in front. Before the end, what is shown stays until
 * there is an answer. After it nothing here holds any more, so Today is read as if it were opened anew.
 */
function RunningLayover({ plan, again }: { plan: TodayCurrentPlan; again: (quietly: boolean) => void }) {
  const away = useRef(false);
  const opened = useRef(false); // a ref: the second tap of a double tap comes before the next render
  const ends = useRef(Infinity);
  useEffect(() => {
    ends.current = plan.endsAt ? Date.parse(plan.endsAt) : Infinity;
    const left = ends.current - Date.now();
    if (!(left > 0 && left < 2e9)) return; // over by the clock of this phone only, or nobody knows when; a timer of more than 24 days would go off at once
    const timer = setTimeout(() => { if (!away.current) again(false); }, left + 5_000); // a little later: over by the server's clock too
    return () => clearTimeout(timer);
  }, [plan.endsAt, again]);
  usePrivateFocusEffect(useCallback(() => {
    if (away.current) { away.current = opened.current = false; again(Date.now() < ends.current); }
    return () => { away.current = true; };
  }, [again]));

  const open = () => {
    if (opened.current) return;
    opened.current = true;
    router.push(`/layover/${plan.layoverSessionId}` as any);
  };
  return (
    <View testID="trip-today-layover">
      <Text style={[s.answer, s.layover]}>You are in this layover now</Text>
      <Pressable onPress={open} style={({ pressed }) => [s.navButton, pressed && s.pressed]} testID="trip-today-open-layover" accessibilityRole="button"
        accessibilityLabel={plan.title ? `Open layover: ${plan.title}` : 'Open layover'}>
        <Plane size={19} strokeWidth={2.3} color={brand.ink} />
        <Text style={s.navText}>Open layover</Text>
      </Pressable>
    </View>
  );
}
