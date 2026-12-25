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
import { View, Text, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { AlertTriangle, CloudOff, Compass, Navigation, Plane } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import {
  fetchTripToday, todayHeadline, todayAnswers, attentionBanner, sensingLine, unreadPlansLine, type TodayCurrentPlan, type TodayRead,
} from './tripToday.ts';
import { startNavigation, resolveNavigationReturn } from '../crew/tripNavigationHandoff.ts';
import { phaseView, PHASE_NAME, SECTION_NAME } from './tripPhase.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts'; import { failedRequestText } from '../../../lib/failedRequestText.ts'; import { shownName } from '../../../lib/location/shownPlace.ts';

interface Props {
  tripId: string; /** The trip's time zone: the hours on the card are the hours there. */ timezone?: string | null;
  /** Test seam — the real fetcher by default. */
  load?: typeof fetchTripToday;
  /** The §17.2 mode after each read (null when Today could not be read), so the screen can mount §17.3's rescue entry under it. */
  onAttention?: (mode: string | null) => void;
  /** §10.3 test seams — the real navigation handoff and its callback by default. */
  startNav?: typeof startNavigation;
  resolveNav?: typeof resolveNavigationReturn;
}

export function TripTodayCard({ tripId, timezone, load = fetchTripToday, onAttention, startNav = startNavigation, resolveNav = resolveNavigationReturn }: Props) {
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
      setRead({ state: 'unavailable', detail: failedRequestText(e) });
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
        if (r.state === 'arrived') setNavNote(tr('tripLive.markedArrivedFromNavigationStartedHere'));
        else if (r.state === 'still_transiting') setNavNote(tr('tripLive.stillWayNothingClaimedAboutArriving'));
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
    setNavNote(r.state === 'started' ? tr('tripLive.openedDirectionsToldCrewWay') : r.detail);
  }, [read, tripId, startNav]);

  if (read === undefined) {
    return (
      <View style={s.wrap} testID="trip-today-loading">
        <ActivityIndicator size="small" color={color.signal} style={{ margin: space.lg }} />
      </View>
    );
  }
  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-today-unavailable">
        <View style={s.row}>
          <CloudOff size={16} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{tr('tripLive.todayUnavailable')}</Text>
            <Text style={s.detail}>
              {tr('tripLive.thisNotQuietDayCouldNotRead', { detail: errorCopy(read.detail, '') })}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const today = read.today;
  const banner = attentionBanner(today);
  const answers = todayAnswers(today, timezone);
  const alarm = banner !== null || today.health === 'CRITICAL' || today.health === 'AT_RISK';

  return (
    <View style={[s.wrap, alarm && s.wrapAlarm]} testID="trip-today-card">
      {banner ? (
        <View style={[s.row, s.banner]} testID="trip-today-attention">
          <AlertTriangle size={16} color={color.signal} />
          <View style={{ flex: 1 }}>
            <Text style={[s.title, { color: color.signalStrong }]}>{banner.title}</Text>
            <Text style={s.detail}>{banner.detail}</Text>
          </View>
        </View>
      ) : null}
      <View style={s.row}>
        <Compass size={16} color={alarm ? color.signal : color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title} testID="trip-today-headline">{todayHeadline(today)}</Text>
          <Text style={s.detail}>{today.nowState.reason}</Text>
        </View>
      </View>
      {(() => {
        // §3.2: the phase decides what this card LEADS with, and in two phases
        // what it withholds. The five answers below are unchanged and still in
        // §11.2's order — a phase reorders the lead, it does not replace them.
        const pv = phaseView(today, timezone);
        if (!pv.phase) return null;
        return (
          <View style={s.phase} testID="trip-today-phase">
            <Text style={s.phaseTitle} testID="trip-today-phase-name">{PHASE_NAME[pv.phase]}</Text>
            {pv.focus ? <Text style={s.detail} testID="trip-today-phase-focus">{pv.focus}</Text> : null}
            {pv.sections.map((sec) => (
              <View key={sec.key} style={s.answerRow} testID={`trip-today-phase-${sec.key}`}>
                <Text style={s.question}>{sec.label}</Text>
                <Text style={s.answer}>{sec.detail}</Text>
              </View>
            ))}
            {pv.withheld.map((w) => (
              <Text key={w.key} style={s.detail} testID={`trip-today-phase-withheld-${w.key}`}>
                {tr('tripLive.withheld', { section: SECTION_NAME[w.key], reason: w.reason })}
              </Text>
            ))}
          </View>
        );
      })()}
      {unreadPlansLine(today) ? <Text style={[s.detail, s.sensing]} testID="trip-today-unread-plans">{unreadPlansLine(today)}</Text> : null}<View style={s.answers}>
        {answers.map((a, i) => (
          <View key={a.key} style={s.answerRow} testID={`trip-today-answer-${i}-${a.key}`}>
            <Text style={s.question}>{a.question}</Text>
            <Text style={s.answer}>{a.answer}</Text>
          </View>
        ))}
      </View>
      {today.unresolvedActions.length > 0 ? (
        <View style={s.actions} testID="trip-today-actions">
          {today.unresolvedActions.map((u, i) => (
            <Text key={`${u.kind}-${i}`} style={[s.detail, u.severity === 'critical' && { color: color.signalStrong }]}>
              • {u.detail}
            </Text>
          ))}
        </View>
      ) : null}
      {today.currentPlan?.layoverSessionId ? <RunningLayover key={today.currentPlan.layoverSessionId} plan={today.currentPlan} again={again} /> : today.currentPlan && (today.currentPlan.locationName ?? '').trim().length > 0 ? (
        <Pressable onPress={() => void navigate()} style={s.navButton} testID="trip-today-navigate" accessibilityRole="button"
          accessibilityLabel={tr('tripLive.navigateTo', { locationName: today.currentPlan.locationName ?? '' })}>
          <Navigation size={14} color={color.signal} />
          <Text style={s.navText}>{tr('tripLive.navigateTo', { locationName: today.currentPlan.locationName ?? '' })}</Text>
        </Pressable>
      ) : null}
      {navNote ? <Text style={s.detail} testID="trip-today-nav-note">{navNote}</Text> : null}
      <Text style={s.sensing} testID="trip-today-sensing">{sensingLine(today)}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  phase: { marginTop: space.sm, paddingTop: space.sm, paddingHorizontal: space.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze },
  phaseTitle: { ...t.stamp, color: color.signalStrong, fontWeight: '700', letterSpacing: 0.5 },
  navButton: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.sm },
  navText: { ...t.stamp, color: color.signalStrong, fontWeight: '600' },
  wrap: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    ...shadow.card,
    overflow: 'hidden',
  },
  wrapAlarm: { borderColor: color.signal },
  banner: { borderBottomWidth: 1, borderBottomColor: color.haze },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  answers: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.xs },
  answerRow: { flexDirection: 'column' }, touch: { minHeight: 44, alignSelf: 'flex-start' }, shrink: { flexShrink: 1 },
  question: { ...t.stamp, color: color.mute },
  answer: { ...t.small, color: color.ink },
  actions: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  sensing: { ...t.stamp, color: color.mute, paddingHorizontal: space.lg, paddingBottom: space.md },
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
    <View style={s.answers} testID="trip-today-layover">
      <Text style={s.answer}>{tr('tripLive.youAreInThisLayover')}</Text>
      <Pressable onPress={open} style={[s.navButton, s.touch]} testID="trip-today-open-layover" accessibilityRole="button"
        accessibilityLabel={plan.title ? tr('layover.openLayoverNamed', { title: shownName(plan.title) }) : tr('layover.openLayover')}>
        <Plane size={14} color={color.signal} />
        <Text style={[s.navText, s.shrink]}>{tr('layover.openLayover')}</Text>
      </Pressable>
    </View>
  );
}
