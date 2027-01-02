/**
 * TripPlanAttendanceCard — "who's going" on each plan, and your own answer
 * (census-trips TR149 §9.1 attendance; populates TR83 `trip_plan_participants`).
 *
 * Each open plan of the trip (GET /trips/:tripId/plan) is listed with how many
 * are going — the server's `goingUserIds`, never a count of every answer,
 * because `interested` and `maybe` are not attendance — and the viewer's own
 * answer from GET /trips/:tripId/structure. The viewer can say Going, Maybe,
 * Can't go or Interested, or leave a plan they answered (tripAttendance.ts).
 * Neither read nor the command is behind a flag.
 *
 * WHAT IT DOES NOT DO
 * ===================
 * It shows an answer only once the kernel recorded it and the attendance is
 * read again; a refusal is shown with its reason; an unreachable kernel is
 * "nothing was changed" with a retry of THE SAME command and key. A plan list
 * or attendance read that failed is said, never drawn as a trip with no plans
 * or as nobody going. Finished, cancelled and skipped plans are not offered.
 *
 * A long trip shows the four answers only for the first plan still waiting for
 * one; every other plan is a line with "Answer" or "Change". A plan that was
 * answered here stays open, so nothing moves under the finger.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting } from '../shared/tripLook.tsx'; import { Outcome, PlanButton, PlanOutage, planCard } from '../planning/planKit.tsx';
import { useLatestRead } from '../shared/latestRead.ts';
import { fetchTripPlan, type TripPlanResult } from '../planning/tripPlan.ts';
import { fetchTripStructure, type StructureRead } from '../planning/tripDecisions.ts';
import { OFFERED_ATTENDANCE, myAttendance, goingCount, type AttendanceState, type OfferedAttendance } from './tripAttendancePayloads.ts';
import { setAttendance, attendanceKey, type AttendanceResult } from './tripAttendance.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

interface Props {
  tripId: string;
  currentUserId: string;
  /** Test seams. */
  loadPlans?: (tripId: string) => Promise<TripPlanResult>;
  loadStructure?: typeof fetchTripStructure;
  answer?: typeof setAttendance;
}

type PlansRead = { state: 'ok'; plans: Array<{ id: string; title: string }> } | { state: 'unavailable'; detail: string };
type Target = OfferedAttendance | 'leave';
type Attempt = { current: AttendanceState | null; target: Target; key: string; result: AttendanceResult | 'pending' };

const LABEL: Record<AttendanceState, string> = { going: 'Going', maybe: 'Maybe', cant_go: "Can't go", interested: 'Interested', left: 'Left' };
/** §3.3's terminal states: nothing left to attend. */
const CLOSED = new Set(['done', 'cancelled', 'skipped']);

async function readPlans(load: (tripId: string) => Promise<TripPlanResult>, tripId: string): Promise<PlansRead> {
  try {
    const r = await load(tripId);
    if (!r || !Array.isArray(r.items)) return { state: 'unavailable', detail: 'unreadable response' };
    return { state: 'ok', plans: r.items.filter((p) => p && typeof p.id === 'string' && !CLOSED.has(String(p.status))).map((p) => ({ id: p.id, title: p.title })) };
  } catch (e: unknown) {
    return { state: 'unavailable', detail: e instanceof Error ? e.message : 'network error' };
  }
}

export function TripPlanAttendanceCard(props: Props) {
  return <ViewerAttendance key={JSON.stringify([props.tripId, props.currentUserId])} {...props} />;
}

function ViewerAttendance({ tripId, currentUserId, loadPlans = fetchTripPlan, loadStructure = fetchTripStructure, answer = setAttendance }: Props) {
  const [plans, setPlans] = useState<PlansRead | undefined>(undefined);
  const [structure, setStructure] = useState<StructureRead | undefined>(undefined);
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  // A write can settle after this viewer has left. Do not start a new
  // structure read for the former viewer when that happens.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const beginPlans = useLatestRead();
  const beginStructure = useLatestRead();
  /** Both reads; each answer is applied only if it is still the latest. */
  const fetchBoth = useCallback(() => {
    const p = beginPlans(); const st = beginStructure();
    void Promise.all([
      readPlans(loadPlans, tripId),
      loadStructure(tripId).catch((e: unknown): StructureRead => ({ state: 'unavailable', detail: e instanceof Error ? e.message : 'unexpected error' })),
    ]).then(([pr, sr]) => { if (p()) setPlans(pr); if (st()) setStructure(sr); });
  }, [tripId, loadPlans, loadStructure, beginPlans, beginStructure]);
  useEffect(() => { fetchBoth(); }, [fetchBoth]);
  /** "Try again": back to the loading state, then both reads. */
  const readAll = useCallback(() => { setPlans(undefined); setStructure(undefined); fetchBoth(); }, [fetchBoth]);

  const rereadAttendance = useCallback(async () => {
    const st = beginStructure();
    try { const r = await loadStructure(tripId); if (st()) setStructure(r); }
    catch (e: unknown) { if (st()) setStructure({ state: 'unavailable', detail: e instanceof Error ? e.message : 'unexpected error' }); }
  }, [tripId, loadStructure, beginStructure]);

  const send = useCallback(async (planId: string, current: AttendanceState | null, target: Target, key: string) => {
    setAttempts((a) => ({ ...a, [planId]: { current, target, key, result: 'pending' } }));
    const result = await answer(tripId, planId, current, target, key);
    if (!mounted.current) return;
    setAttempts((a) => ({ ...a, [planId]: { current, target, key, result } }));
    // Recorded or refused, the answer drawn may not be the server's: read it again.
    if (result.state !== 'unavailable') void rereadAttendance();
  }, [tripId, answer, rereadAttendance]);

  if (plans === undefined || structure === undefined) {
    return <CardWaiting testID="plan-attendance-loading" label="Reading who's going" />;
  }
  if (structure.state === 'off') return null;
  if (plans.state !== 'ok' || structure.state !== 'ok') {
    const detail = plans.state !== 'ok' ? plans.detail : structure.state === 'unavailable' ? structure.detail : '';
    return (
      <PlanOutage testID="plan-attendance-read-failed" title="Who's going" onRetry={readAll} retryTestID="plan-attendance-reread" retryA11y="Read who's going again"
        detail={`Couldn't read this trip's plans and who's going. That isn't the same as nobody going. ${errorCopy(detail, '')}`.trim()} />
    );
  }
  // Both reads answered and the trip has no open plans: nothing to attend.
  if (plans.plans.length === 0) return null;

  const attendance = structure.structure.planAttendance;
  const waiting = plans.plans.find((p) => myAttendance(attendance, p.id, currentUserId) === null)?.id;
  return (
    <View style={planCard.panel} testID="plan-attendance-card">
      <Text accessibilityRole="header" style={planCard.lead}>Who&apos;s going</Text>
      {plans.plans.map((plan, i) => {
        const mine = myAttendance(attendance, plan.id, currentUserId);
        const going = goingCount(attendance, plan.id);
        const a = attempts[plan.id];
        const busy = a?.result === 'pending';
        const res = a && a.result !== 'pending' ? a.result : null;
        const open = plans.plans.length <= 2 || plan.id === waiting || !!a || !!opened[plan.id];
        return (
          <View key={plan.id} style={[s.plan, i > 0 && s.next]} testID={`plan-attendance-${plan.id}`}>
            <View style={s.head}>
              <View style={s.words}>
                <Text style={planCard.title}>{plan.title}</Text>
                <Text style={planCard.detail} testID={`plan-attendance-summary-${plan.id}`}>
                  {going === null ? 'No one has answered yet' : `${going} going`} · {mine ? `You: ${LABEL[mine]}` : "You haven't answered"}
                </Text>
              </View>
              {!open ? (
                <Pressable
                  onPress={() => setOpened((o) => ({ ...o, [plan.id]: true }))}
                  style={({ pressed }) => [s.open, pressed && s.pressed]} testID={`plan-attendance-${plan.id}-open`}
                  accessibilityRole="button" accessibilityLabel={`${mine === null ? 'Answer' : 'Change your answer'}: ${plan.title}`} accessibilityState={{ expanded: false }} aria-expanded={false}
                >
                  <Text style={s.answerText}>{mine === null ? 'Answer' : 'Change'}</Text>
                </Pressable>
              ) : mine !== null && mine !== 'left' ? (
                <Pressable
                  disabled={busy} onPress={() => void send(plan.id, mine, 'leave', attendanceKey(plan.id, 'leave'))}
                  style={({ pressed }) => [s.leave, busy && s.off, pressed && s.pressed]} testID={`plan-attendance-${plan.id}-leave`}
                  accessibilityRole="button" accessibilityLabel={`Leave: ${plan.title}`} accessibilityState={{ disabled: busy }}
                >
                  <Text style={s.leaveText}>Leave</Text>
                </Pressable>
              ) : null}
            </View>
            {open ? <View style={s.answers}>
              {OFFERED_ATTENDANCE.map((target) => (
                <Pressable
                  key={target} disabled={busy || mine === target}
                  onPress={() => void send(plan.id, mine, target, attendanceKey(plan.id, target))}
                  style={({ pressed }) => [s.answer, mine === target && s.answerOn, busy && s.off, pressed && s.pressed]} testID={`plan-attendance-${plan.id}-${target}`}
                  accessibilityRole="button" accessibilityLabel={`${LABEL[target]}: ${plan.title}`} accessibilityState={{ selected: mine === target, disabled: busy || mine === target }} aria-pressed={mine === target}
                >
                  <Text style={[s.answerText, mine === target && s.answerTextOn]}>{LABEL[target]}</Text>
                </Pressable>
              ))}
            </View> : null}
            {busy ? <ActivityIndicator accessible size="small" color={brand.ink} style={s.busy} testID={`plan-attendance-busy-${plan.id}`} accessibilityLabel="Saving your answer" /> : null}
            {res?.state === 'recorded' ? (
              <View testID={`plan-attendance-recorded-${plan.id}`}>
                <Outcome kept>{a!.target === 'leave' ? 'You left this plan' : 'Answer saved'}{res.duplicate ? ' (already was)' : ''}</Outcome>
              </View>
            ) : res?.state === 'refused' ? (
              <Outcome alert testID={`plan-attendance-refused-${plan.id}`}>Not changed: {res.detail}</Outcome>
            ) : res?.state === 'unavailable' ? (
              <View testID={`plan-attendance-unavailable-${plan.id}`}>
                <Outcome alert>We could not confirm this change. Trying again is safe: it is never made twice. {errorCopy(res.detail, '')}</Outcome>
                <PlanButton label="Try again" onPress={() => void send(plan.id, a!.current, a!.target, a!.key)} testID={`plan-attendance-retry-${plan.id}`} accessibilityLabel={`Try your answer on ${plan.title} again`} style={s.again} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  plan: { paddingTop: 14 },
  next: { ...planCard.rule, marginTop: 20, paddingTop: 20 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  words: { flex: 1 },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  answer: { flexGrow: 1, flexBasis: '46%', minHeight: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 12, backgroundColor: brand.paper },
  answerOn: { backgroundColor: brand.ink },
  answerText: { ...voice.button, color: brand.ink },
  answerTextOn: { color: brand.paper },
  open: { minHeight: 44, borderRadius: 22, justifyContent: 'center', paddingHorizontal: 18, backgroundColor: brand.paper },
  leave: { minHeight: 44, justifyContent: 'center', paddingLeft: 12 },
  leaveText: { ...voice.button, fontSize: 15, color: brand.ink, textDecorationLine: 'underline' },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },
  busy: { alignSelf: 'flex-start', marginTop: 12 },
  again: { marginTop: 12 },
});
