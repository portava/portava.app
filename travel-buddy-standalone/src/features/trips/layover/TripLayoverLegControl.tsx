/**
 * Which leg of the trip a connection, or a flight that is in none, belongs to: said in one line, and chosen from the
 * trip's own legs. Anybody on the trip may choose it.
 *
 * A leg belongs to a flight, so for a connection one choice writes both flights. When only one of the two is saved it says
 * which. Afterwards everything is read again: the line above always shows what the server holds, never what was tapped.
 */
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { intentKey, mayBeStored } from '../shared/tripApi.ts';
import {
  isChosen, legChoices, legSaveWords, placementWords, saveLeg, type LegChoice, type LegHolder, type LegSave, type Placement, type TripFlight, type TripLeg,
} from './tripLayoverConnections.ts'; import { tr } from '../../../i18n/index.ts';

interface Props {
  tripId: string;
  of: LegHolder;
  /** The trip's legs. Null when they could not be read: then there is nothing to choose from. */
  legs: TripLeg[] | null;
  /** Something was, or may have been, saved: read again what shows it. */
  onSaved?: () => void;
  /** Test seam. */
  save?: typeof saveLeg;
}

export function TripLayoverLegControl({ tripId, of, legs, onSaved, save = saveLeg }: Props) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [result, setResult] = useState<LegSave | null>(null);
  // Set at once, so that the second of two quick taps finds it.
  const busy = useRef(false);
  // A choice of which it is not certain that both flights have it. Chosen again it is the same request, with the same key, as
  // long as the page has read nothing newer (`seen`). After that it is a new one: to the old key the server would only
  // repeat what it did then, whatever became of the leg since.
  const attempt = useRef<{ leg: string; key: string; seen: TripFlight } | null>(null);
  const { key, placement } = of;
  if (!placement) return null;

  async function choose(choice: LegChoice, now: Placement) {
    if (busy.current) return;
    // Until the last choice is settled, what the page shows as chosen can be from before it.
    if (attempt.current === null && isChosen(choice, now)) { setOpen(false); return; }
    busy.current = true;
    if (attempt.current?.leg !== choice.key || attempt.current.seen !== of.arrivalSegment) attempt.current = { leg: choice.key, key: intentKey('trip-layover-leg'), seen: of.arrivalSegment };
    setSending(choice.key);
    setResult(null);
    const saved = await save(tripId, of, choice, attempt.current.key);
    busy.current = false;
    setSending(null);
    setResult(saved);
    if (saved.state === 'saved') setOpen(false);
    const unchanged = saved.state === 'failed' && !mayBeStored(saved.failed);
    if (saved.state === 'saved' || unchanged) attempt.current = null;
    if (!unchanged) onSaved?.();
  }

  // With no legs to choose from the card says once how to add one, so "not part of a leg" would only repeat it.
  const line = legs?.length || placement.status !== 'no_leg' ? placementWords(placement) : null;
  const what = of.airport ? tr('layover.chooseLegForLayover', { airport: of.airport }) : of.arrivalSegment.designator ? tr('layover.chooseLegForFlight', { flight: of.arrivalSegment.designator }) : tr('layover.chooseLegForThisFlight');
  return (
    <View testID={`trip-layover-leg-${key}`}>
      {line ? <Text style={s.detail} testID={`trip-layover-placement-${key}`}>{line}</Text> : null}
      {legs?.length ? (
        <Pressable
          onPress={() => setOpen((v) => !v)} style={s.quiet} testID={`trip-layover-leg-choose-${key}`}
          accessibilityRole="button" accessibilityLabel={what} accessibilityState={{ expanded: open }}
        >
          <Text style={s.quietText}>{placement.status === 'no_leg' ? tr('layover.chooseALeg') : tr('layover.changeLeg')}</Text>
        </Pressable>
      ) : null}
      {open && legs?.length ? (
        <View style={s.choices} accessibilityRole="radiogroup" testID={`trip-layover-leg-choices-${key}`}>
          {legChoices(legs, of.departureSegment !== null).map((choice) => {
            const on = isChosen(choice, placement);
            return (
              <Pressable
                key={choice.key} onPress={() => void choose(choice, placement)} disabled={sending !== null}
                style={[s.button, on && s.on, sending !== null && sending !== choice.key && s.dim]} testID={`trip-layover-leg-${key}-${choice.key}`}
                accessibilityRole="radio" accessibilityLabel={choice.label} accessibilityState={{ checked: on, disabled: sending !== null, busy: sending === choice.key }}
              >
                {sending === choice.key ? <ActivityIndicator size="small" color={color.deep} /> : <Text style={[s.buttonText, on && s.onText]}>{choice.label}</Text>}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {result ? (
        <Text style={result.state === 'saved' ? s.detail : s.problem} accessibilityRole="alert" testID={`trip-layover-leg-${result.state}-${key}`}>
          {legSaveWords(result, of)}
        </Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  problem: { ...t.stamp, color: color.ink, marginTop: space.xs },
  choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xs },
  button: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  buttonText: { ...t.small, color: color.ink },
  // It is the least important thing on the card, like "Not part of this trip" on the layover's page.
  quiet: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  quietText: { ...t.small, color: color.mute, textDecorationLine: 'underline' },
  on: { backgroundColor: color.deep, borderColor: color.deep },
  onText: { color: '#fff' },
  dim: { opacity: 0.5 },
});
