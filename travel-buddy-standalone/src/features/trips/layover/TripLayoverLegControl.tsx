/**
 * Which leg of the trip a connection belongs to: said in one line, and chosen from the trip's own legs.
 *
 * A leg belongs to a flight, so one choice writes both flights. When only one of the two is saved it says which, and the
 * card reads the connections again: the line above always shows what the server holds, never what was tapped.
 */
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { intentKey, mayBeStored } from '../shared/tripApi.ts';
import {
  isChosen, legChoices, legSaveWords, placementWords, saveConnectionLeg, type LayoverConnection, type LegChoice, type LegSave, type TripLeg,
} from './tripLayoverConnections.ts';

interface Props {
  tripId: string;
  connection: LayoverConnection;
  /** The trip's legs. Null when they could not be read: then there is nothing to choose from. */
  legs: TripLeg[] | null;
  /** Something was, or may have been, saved: read the connections again. */
  onSaved?: () => void;
  /** Test seam. */
  save?: typeof saveConnectionLeg;
}

export function TripLayoverLegControl({ tripId, connection, legs, onSaved, save = saveConnectionLeg }: Props) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [result, setResult] = useState<LegSave | null>(null);
  // Set at once, so that the second of two quick taps finds it.
  const busy = useRef(false);
  // The same leg chosen again after a failure is the same request, with the same key.
  const attempt = useRef<{ leg: string; key: string } | null>(null);
  const { key, placement } = connection;
  if (!placement) return null;

  async function choose(choice: LegChoice, now: NonNullable<LayoverConnection['placement']>) {
    if (busy.current) return;
    if (isChosen(choice, now)) { setOpen(false); return; }
    busy.current = true;
    if (attempt.current?.leg !== choice.key) attempt.current = { leg: choice.key, key: intentKey('trip-layover-leg') };
    setSending(choice.key);
    setResult(null);
    const saved = await save(tripId, connection, choice, attempt.current.key);
    busy.current = false;
    setSending(null);
    setResult(saved);
    if (saved.state === 'saved') {
      attempt.current = null;
      setOpen(false);
    }
    if (saved.state !== 'failed' || mayBeStored(saved.failed)) onSaved?.();
  }

  // With no legs to choose from the card says once how to add one, so "not part of a leg" would only repeat it.
  const line = legs?.length || placement.status !== 'no_leg' ? placementWords(placement) : null;
  return (
    <View testID={`trip-layover-leg-${key}`}>
      {line ? <Text style={s.detail} testID={`trip-layover-placement-${key}`}>{line}</Text> : null}
      {legs?.length ? (
        <Pressable
          onPress={() => setOpen((v) => !v)} style={s.button} testID={`trip-layover-leg-choose-${key}`}
          accessibilityRole="button" accessibilityLabel={`Choose the leg for the layover at ${connection.airport}`} accessibilityState={{ expanded: open }}
        >
          <Text style={s.buttonText}>{placement.status === 'no_leg' ? 'Choose a leg' : 'Change leg'}</Text>
        </Pressable>
      ) : null}
      {open && legs?.length ? (
        <View style={s.choices} accessibilityRole="radiogroup" testID={`trip-layover-leg-choices-${key}`}>
          {legChoices(legs).map((choice) => {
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
          {legSaveWords(result, connection)}
        </Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  problem: { ...t.stamp, color: color.ink, marginTop: space.xs },
  choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xs },
  button: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  buttonText: { ...t.small, color: color.ink },
  on: { backgroundColor: color.deep, borderColor: color.deep },
  onText: { color: '#fff' },
  dim: { opacity: 0.5 },
});
