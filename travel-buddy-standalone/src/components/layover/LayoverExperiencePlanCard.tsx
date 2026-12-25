import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import type { PlanStop } from '../../services/layover.ts';
import { getExperiencePlan, changeExperiencePlan, experienceRequestId, experienceRefusalMessage, type ExperiencePlan } from '../../services/layoverExperiencePlans.ts';
import { fmtClock } from './layoverFormat.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { prepareExperienceOffline } from '../../lib/layoverExperienceCache.ts';
import { LayoverExperienceGeometry } from './LayoverExperienceGeometry.tsx'; import { errorCopy } from '../../lib/errorCopy.ts'; import { tr, joinSentences } from '../../i18n/index.ts';

export interface ExperienceStartReadiness { ok: boolean; reason?: string }
interface Props {
  sessionId: string; stops: PlanStop[]; timezone: string | null; canStart: boolean; refreshKey?: number;
  onChanged: () => void; beforeStart?: (plan: ExperiencePlan) => Promise<ExperienceStartReadiness>;
}
export function LayoverExperiencePlanCard(props: Props) {
  return <SessionExperiencePlanCard key={`${props.sessionId}:${props.stops.map(s => `${s.id}:${s.stopOrder}:${s.durationMin}:${s.travelMin}`).join('|')}`} {...props} />;
}
function SessionExperiencePlanCard({ sessionId, stops, timezone, canStart, refreshKey, onChanged, beforeStart }: Props) {
  const [plan, setPlan] = useState<ExperiencePlan | null>(null), [usable, setUsable] = useState(false);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null), [available, setAvailable] = useState(true);
  const mounted = useRef(true), busyRef = useRef(false), request = useRef<{ operation: 'select' | 'start'; id: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    void getExperiencePlan(sessionId).then(r => {
      if (!current) return;
      if (!r.ok) { setAvailable(r.reason !== 'feature_disabled'); setUsable(false); setMessage(experienceRefusalMessage(r.reason)); return; }
      setPlan(r.plan); setUsable(r.usable); if (r.reason) setMessage(experienceRefusalMessage(r.reason));
    });
    return () => { current = false; };
  }, [sessionId, refreshKey]);
  const act = async (operation: 'select' | 'start') => {
    if (busyRef.current || !canStart || !available) return;
    if (operation === 'start' && (!plan || !usable || Date.parse(plan.contract.expiresAt) <= Date.now())) { setMessage(tr('layover.thisPlanCheckExpiredReviewNewTimed')); return; }
    busyRef.current = true; setBusy(true); setMessage(null);
    try {
      let offlineMessage: string | undefined;
      if (operation === 'start' && plan) {
        const ready = beforeStart ? await beforeStart(plan) : await prepareExperienceOffline(sessionId, plan);
        if (!mounted.current) return;
        if (!ready.ok) { setMessage(errorCopy(ready.reason, tr('layover.theReturnPlanCouldNotSavedOffline'))); return; }
        offlineMessage = errorCopy(ready.reason, '') || undefined;
      }
      if (request.current?.operation !== operation) request.current = { operation, id: experienceRequestId() };
      const result = await changeExperiencePlan(sessionId, operation, { requestId: request.current.id, expectedStopIds: stops.map(s => s.id), ...(operation === 'start' && plan ? { selectedPlanId: plan.id } : {}) });
      if (!mounted.current) return;
      if (!result.ok) { setMessage(experienceRefusalMessage(result.reason)); if (!result.uncertain) { setUsable(false); request.current = null; } return; }
      if (operation === 'start') {
        const saved = await prepareExperienceOffline(sessionId, result.plan);
        if (!mounted.current) return;
        offlineMessage = saved.ok ? saved.reason : tr('layover.theUpdatedTimetableCouldNotSavedOffline');
      }
      request.current = null; setPlan(result.plan); setUsable(true); setMessage(operation === 'start' ? joinSentences(tr('layover.experienceStartedKeepReturnDeadline'), offlineMessage) : tr('layover.reviewCheckedTimetableBeforeStarting')); onChanged();
    } catch { if (mounted.current) setMessage(tr('layover.couldNotConfirmResultRetrySameAction')); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  const saveOffline = async () => {
    if (!plan || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const saved = await prepareExperienceOffline(sessionId, plan);
      if (mounted.current) setMessage(saved.reason ?? tr('layover.theTimetableCouldNotSavedOffline'));
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  if (!available || stops.length === 0 && !plan) return null;
  const expired = !!plan && Date.parse(plan.contract.expiresAt) <= Date.now();
  return <View testID="experience-plan-card" style={{ padding: space.lg, gap: space.sm, backgroundColor: color.paperRaised, borderRadius: radius.md }}>
    <Text style={{ ...t.bodyStrong, color: color.ink }}>{tr('layover.yourTimedExperience2')}</Text>
    <Text style={{ ...t.small, color: color.mute }}>{tr('layover.checkSavedRecommendationChoicesTogether')}</Text>
    {plan ? <View testID="experience-plan-review" style={{ gap: space.xs }}>
      <Text style={{ ...t.bodyStrong, color: color.ink }}>{plan.phase === 'executing' ? tr('layover.inProgress') : tr('layover.readyToReview')}</Text>
      {plan.contract.itinerary.map((step, i) => <Text key={i} style={{ ...t.small, color: color.ink }}>{fmtClock(step.startsAt, timezone)}–{fmtClock(step.endsAt, timezone)} · {step.kind === 'experience' ? tr('layover.experience') : step.kind === 'return' ? tr('layover.returnToAirport') : tr('layover.travelToNextStop')}</Text>)}
      <Text style={{ ...t.bodyStrong, color: color.ink }}>{tr('layover.backBy2', { clock: fmtClock(plan.contract.hardReturnBy, timezone) })}</Text>
      <LayoverExperienceGeometry sessionId={sessionId} plan={plan} usable={usable&&!expired}/>
      <Text style={{ ...t.small, color: color.mute }}>{plan.contract.insideAirport ? tr('layover.ifPlanBecomesUnavailableRemainInside') : tr('layover.ifPlanBecomesUnavailableReturnAirport')}</Text>
      {!usable || expired && plan.phase === 'selected' ? <Text accessibilityRole="alert" style={{ ...t.small, color: color.warn }}>{tr('layover.thisPlanNeedsFreshCheckBeforeStarting')}</Text> : null}
    </View> : null}
    {message ? <Text testID="experience-plan-message" accessibilityRole="alert" style={{ ...t.small, color: color.mute }}>{message}</Text> : null}
    {busy ? <ActivityIndicator /> : null}
    {canStart && plan?.phase !== 'executing' ? <Pressable disabled={busy || stops.length < 1 || stops.length > 6} accessibilityRole="button" onPress={() => { void act('select'); }}><Text style={{ ...t.bodyStrong, color: color.deep }}>{tr('layover.reviewTimedExperience')}</Text></Pressable> : null}
    {canStart && plan?.phase === 'selected' ? <Pressable disabled={busy || !usable || expired} accessibilityRole="button" onPress={() => { void act('start'); }}><Text style={{ ...t.bodyStrong, color: color.deep }}>{tr('layover.startExperience')}</Text></Pressable> : null}
    {plan?.phase === 'executing' ? <Pressable disabled={busy} accessibilityRole="button" onPress={() => { void saveOffline(); }}><Text style={{ ...t.bodyStrong, color: color.deep }}>{tr('layover.saveTimetableOffline')}</Text></Pressable> : null}
  </View>;
}
