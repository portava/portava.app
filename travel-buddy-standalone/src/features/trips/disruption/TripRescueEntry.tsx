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

import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { EmergencyHelpSheet } from '../../../components/safeReturn/EmergencyHelpSheet.tsx';
import { endSafeReturnCheck } from '../../../components/safeReturn/useSafeReturnSetup.ts'; // iOS loses its form beside another sheet
import { closeThenRun } from '../../../lib/deferredNavigate.ts';
import { requestRescue, declaredLine, escalationLine, RESCUE_PROBLEMS, PROBLEM_LABEL, type RescueProblem, type RescueResult } from './tripRescue.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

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
    catch (e: any) { setResult({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [tripId, request]);

  if (!attentionMode || attentionMode === 'NORMAL') return null;

  const button = (label: string, onPress: () => void, testID: string, main = false) => (
    <Pressable onPress={onPress} style={({ pressed }) => [s.button, main && s.buttonMain, pressed && s.pressed]} testID={testID} accessibilityRole="button">
      <Text style={[s.buttonText, main && s.buttonMainText]}>{label}</Text>
    </Pressable>
  );
  const plan = result && result !== 'pending' && result.state === 'ok' ? result.response.plan : null;

  return (
    <View style={[s.wrap, s.wrapAlarm]} testID="trip-rescue-entry">
      <View style={s.row}>
        <LifeBuoy size={26} strokeWidth={2.2} color={brand.strong} />
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={s.title}>Need help right now?</Text>
          <Text style={s.detail}>Choose what happened and see what to do next.</Text>
        </View>
      </View>
      <View style={s.buttons}>
        {button('Emergency numbers', () => { endSafeReturnCheck(); setNumbersOpen(true); }, 'trip-rescue-numbers', true)}
        {onOpenChat ? button('Write to your crew', onOpenChat, 'trip-rescue-chat') : null}
        {onStartSafeReturn && (plan?.safeReturn === 'attach' || plan?.safeReturn === 'offer') ? button('Start Safe Return', onStartSafeReturn, 'trip-rescue-safe-return') : null}
      </View>
      {result === null ? (
        <View style={s.buttons}>
          {RESCUE_PROBLEMS.map((p) => (
            <Pressable key={p} onPress={() => void ask(p)} style={({ pressed }) => [s.button, pressed && s.pressed]} testID={`trip-rescue-problem-${p}`} accessibilityRole="button">
              <Text style={s.buttonText}>{PROBLEM_LABEL[p]}</Text>
            </Pressable>
          ))}
        </View>
      ) : result === 'pending' ? (
        <ActivityIndicator size="small" color={brand.ink} style={s.waiting} />
      ) : result.state === 'off' ? (
        <Text style={[s.detail, s.pad]} testID="trip-rescue-off">Advice for this is not available here. Use the emergency numbers if you are not safe.</Text>
      ) : result.state === 'unavailable' ? (
        <View style={[s.row]} testID="trip-rescue-unavailable">
          <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
          <Text style={s.detail}>We could not load the advice. If you are not safe, call the local emergency number. {errorCopy(result.detail, '')}</Text>
        </View>
      ) : (
        <View style={s.plan} testID="trip-rescue-plan">
          <Text style={s.planTitle}>{chosen ? PROBLEM_LABEL[chosen] : 'What to do'}</Text>
          {result.response.plan.steps.map((st) => (
            <View key={st.order}>
              <Text style={s.step}>{st.order}. {st.action}</Text>
              <Text style={s.who}>{st.detail}</Text>
            </View>
          ))}
          {result.response.plan.escalation.map((e, i) => (
            <Text key={`${e.to}-${i}`} style={s.step}>{escalationLine(e)}</Text>
          ))}
          <Text style={[s.detail, !result.response.declared.ok && s.notNoted]} testID="trip-rescue-declared">
            {declaredLine(result.response)}
          </Text>
        </View>
      )}
      {result !== null && result !== 'pending' ? (
        <View style={s.buttons}>
          {result.state === 'unavailable' && chosen ? button('Try again', () => void ask(chosen), 'trip-rescue-retry') : null}
          {button('Something else happened', () => { setChosen(null); setResult(null); }, 'trip-rescue-back')}
        </View>
      ) : null}
      <EmergencyHelpSheet visible={numbersOpen} onClose={() => setNumbersOpen(false)} tripId={tripId}
        onContactTripCrew={onOpenChat ? () => closeThenRun(() => setNumbersOpen(false), onOpenChat) : undefined} />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, marginTop: 14, paddingVertical: 14 },
  wrapAlarm: tripCard.wrapAlarm,
  row: tripCard.row,
  title: { ...voice.card, color: brand.ink },
  detail: { ...tripCard.body, marginTop: 3, flexShrink: 1 },
  notNoted: { color: brand.strong },
  pad: tripCard.pad,
  buttons: { ...tripCard.buttons, marginTop: 0, paddingHorizontal: 20, paddingVertical: 6 },
  button: { maxWidth: '100%', ...tripCard.button, minHeight: 48, borderRadius: 24 },
  buttonMain: { backgroundColor: brand.ink },
  buttonMainText: { color: brand.paper },
  buttonText: tripCard.buttonText,
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  waiting: { alignSelf: 'flex-start', marginHorizontal: 20, marginVertical: 14 },
  plan: { paddingHorizontal: 20, paddingVertical: 10, gap: 12 },
  planTitle: { ...voice.card, color: brand.ink },
  step: tripCard.title,
  who: { ...tripCard.body, marginTop: 2 },
});
