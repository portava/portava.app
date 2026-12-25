/**
 * TripRescueEntry — §17.3's entry point on screen, shown when §17.2's switch
 * is not NORMAL. census-trips TR318, TR320–TR328.
 *
 * The traveller names the problem in the server's vocabulary; the server
 * answers with a plan — steps, whom to contact and when — and says whether
 * the trip shows the problem to the crew. The card never claims that when the
 * server did not say so.
 *
 * The emergency numbers do not wait for that plan: their button is there
 * before a problem is chosen, while the plan loads and when none comes.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { LifeBuoy, CloudOff } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { EmergencyHelpSheet } from '../../../components/safeReturn/EmergencyHelpSheet.tsx';
import { endSafeReturnCheck } from '../../../components/safeReturn/useSafeReturnSetup.ts'; // iOS loses its form beside another sheet
import { closeThenRun } from '../../../lib/deferredNavigate.ts';
import { requestRescue, declaredLine, escalationLine, RESCUE_PROBLEMS, PROBLEM_LABEL, type RescueProblem, type RescueResult } from './tripRescue.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { joinSentences, tr } from '../../../i18n/index.ts';

interface Props {
  tripId: string;
  /** The §17.2 mode from the Today projection; the entry renders only when it is not NORMAL. */
  attentionMode: string | null;
  /** Opens the trip's chat. Without it the card has no button for it. */
  onOpenChat?: () => void;
  /** Opens the Safe Return form; absent while one is running, whose card is on this page. */
  onStartSafeReturn?: () => void;
  /** Test seam — the real requester by default. */
  request?: typeof requestRescue;
}

export function TripRescueEntry({ tripId, attentionMode, onOpenChat, onStartSafeReturn, request = requestRescue }: Props) {
  const [chosen, setChosen] = useState<RescueProblem | null>(null);
  const [result, setResult] = useState<RescueResult | 'pending' | null>(null);
  const [numbersOpen, setNumbersOpen] = useState(false);

  const ask = useCallback(async (p: RescueProblem) => {
    setChosen(p); setResult('pending');
    try { setResult(await request(tripId, p)); }
    catch (e: any) { setResult({ state: 'unavailable', detail: String(e?.message ?? tr('itinerary.unexpectedError')) }); }
  }, [tripId, request]);

  if (!attentionMode || attentionMode === 'NORMAL') return null;

  const button = (label: string, onPress: () => void, testID: string, main = false) => (
    <Pressable onPress={onPress} style={[s.button, main && s.buttonMain]} testID={testID} accessibilityRole="button">
      <Text style={[s.buttonText, main && s.buttonMainText]}>{label}</Text>
    </Pressable>
  );
  const plan = result && result !== 'pending' && result.state === 'ok' ? result.response.plan : null;

  return (
    <View style={[s.wrap, s.wrapAlarm]} testID="trip-rescue-entry">
      <View style={s.row}>
        <LifeBuoy size={16} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={[s.title, { color: color.signalStrong }]}>{tr('itinerary.needHelpRightNow')}</Text>
          <Text style={s.detail}>{tr('itinerary.nameProblemGetPlanWhoDoesWhat')}</Text>
        </View>
      </View>
      <View style={s.buttons}>
        {button(tr('itinerary.emergencyNumbers'), () => { endSafeReturnCheck(); setNumbersOpen(true); }, 'trip-rescue-numbers', true)}
        {onOpenChat ? button(tr('itinerary.writeToYourCrew'), onOpenChat, 'trip-rescue-chat') : null}
        {onStartSafeReturn && (plan?.safeReturn === 'attach' || plan?.safeReturn === 'offer') ? button(tr('safety.startSafeReturn'), onStartSafeReturn, 'trip-rescue-safe-return') : null}
      </View>
      {result === null ? (
        <View style={s.buttons}>
          {RESCUE_PROBLEMS.map((p) => (
            <Pressable key={p} onPress={() => void ask(p)} style={s.button} testID={`trip-rescue-problem-${p}`} accessibilityRole="button">
              <Text style={s.buttonText}>{PROBLEM_LABEL[p]}</Text>
            </Pressable>
          ))}
        </View>
      ) : result === 'pending' ? (
        <ActivityIndicator size="small" color={color.signal} style={{ margin: space.md }} />
      ) : result.state === 'off' ? (
        <Text style={[s.detail, s.pad]} testID="trip-rescue-off">{tr('itinerary.adviceNotAvailableUseNumbers')}</Text>
      ) : result.state === 'unavailable' ? (
        <View style={[s.row]} testID="trip-rescue-unavailable">
          <CloudOff size={14} color={color.mute} />
          <Text style={s.detail}>{joinSentences(tr('itinerary.couldNotLoadAdvice'), errorCopy(result.detail, ''))}</Text>
        </View>
      ) : (
        <View style={s.plan} testID="trip-rescue-plan">
          <Text style={s.planTitle}>{chosen ? PROBLEM_LABEL[chosen] : tr('itinerary.whatToDo')}</Text>
          {result.response.plan.steps.map((st) => (
            <View key={st.order}>
              <Text style={s.step}>{st.order}. {st.action}</Text>
              <Text style={s.who}>{st.detail}</Text>
            </View>
          ))}
          {result.response.plan.escalation.map((e, i) => (
            <Text key={`${e.to}-${i}`} style={s.step}>{escalationLine(e)}</Text>
          ))}
          <Text style={[s.detail, result.response.declared.ok ? { color: color.success } : { color: color.warn }]} testID="trip-rescue-declared">
            {declaredLine(result.response)}
          </Text>
        </View>
      )}
      {result !== null && result !== 'pending' ? (
        <View style={s.buttons}>
          {result.state === 'unavailable' && chosen ? button(tr('common.tryAgain'), () => void ask(chosen), 'trip-rescue-retry') : null}
          {button(tr('itinerary.somethingElseHappened'), () => { setChosen(null); setResult(null); }, 'trip-rescue-back')}
        </View>
      ) : null}
      <EmergencyHelpSheet visible={numbersOpen} onClose={() => setNumbersOpen(false)} tripId={tripId}
        onContactTripCrew={onOpenChat ? () => closeThenRun(() => setNumbersOpen(false), onOpenChat) : undefined} />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden' },
  wrapAlarm: { borderColor: color.signal },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2, flexShrink: 1 },
  pad: { paddingHorizontal: space.lg, paddingBottom: space.md },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  button: { paddingHorizontal: space.md, minHeight: 36, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal },
  buttonMain: { backgroundColor: color.signalStrong, borderColor: color.signalStrong },
  buttonMainText: { color: color.onInk, fontWeight: '600' },
  buttonText: { ...t.small, color: color.ink },
  plan: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.xs },
  planTitle: { ...t.small, fontWeight: '600', color: color.ink },
  step: { ...t.small, color: color.ink },
  who: { ...t.stamp, color: color.mute, marginStart: space.lg },
});
