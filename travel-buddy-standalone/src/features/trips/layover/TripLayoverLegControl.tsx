/**
 * Which leg of the trip a connection, or a flight that is in none, belongs to: said in one line, and chosen from the
 * trip's own legs. Anybody on the trip may choose it.
 *
 * A leg belongs to a flight, so for a connection one choice writes both flights. When only one of the two is saved it says
 * which. Afterwards everything is read again: the line above always shows what the server holds, never what was tapped.
 */
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronDown, ChevronUp } from 'lucide-react-native';

import { brand } from '../../../theme/brand.ts';
import { Outcome } from '../planning/planKit.tsx';
import { intentKey, mayBeStored } from '../shared/tripApi.ts';
import {
  isChosen, legChoices, legSaveWords, placementWords, saveLeg, type LegChoice, type LegHolder, type LegSave, type Placement, type TripFlight, type TripLeg,
} from './tripLayoverConnections.ts';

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
  const Arrow = open ? ChevronUp : ChevronDown;
  const what = of.airport ? `the layover at ${of.airport}` : of.arrivalSegment.designator ?? 'this flight';
  return (
    <View testID={`trip-layover-leg-${key}`}>
      {line ? <Text style={s.detail} testID={`trip-layover-placement-${key}`}>{line}</Text> : null}
      {legs?.length ? (
        <Pressable
          onPress={() => setOpen((v) => !v)} style={({ pressed }) => [s.quiet, pressed && s.pressed]} testID={`trip-layover-leg-choose-${key}`}
          accessibilityRole="button" accessibilityLabel={`${placement.status === 'no_leg' ? 'Choose' : 'Change'} the leg for ${what}`} accessibilityState={{ expanded: open }}
        >
          <Text style={s.quietText}>{placement.status === 'no_leg' ? 'Choose a leg' : 'Change leg'}</Text>
          <Arrow size={19} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      ) : null}
      {open && legs?.length ? (
        <View style={s.choices} accessibilityRole="radiogroup" testID={`trip-layover-leg-choices-${key}`}>
          {legChoices(legs, of.departureSegment !== null).map((choice) => {
            const on = isChosen(choice, placement);
            return (
              <Pressable
                key={choice.key} onPress={() => void choose(choice, placement)} disabled={sending !== null}
                style={({ pressed }) => [s.button, on && s.on, sending !== null && sending !== choice.key && s.dim, pressed && s.pressed]} testID={`trip-layover-leg-${key}-${choice.key}`}
                accessibilityRole="radio" accessibilityLabel={choice.label} accessibilityState={{ checked: on, disabled: sending !== null, busy: sending === choice.key }}
              >
                {sending === choice.key ? <ActivityIndicator size="small" color={on ? brand.paper : brand.ink} /> : on ? <Check size={18} strokeWidth={2.6} color={brand.paper} style={s.mark} /> : null}
                <Text style={[s.buttonText, on && s.onText]}>{choice.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {result ? (
        <Outcome kept={result.state === 'saved'} alert testID={`trip-layover-leg-${result.state}-${key}`}>{legSaveWords(result, of)}</Outcome>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  choices: { gap: 8, marginTop: 4 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderRadius: 25, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: brand.paper },
  buttonText: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  // It is the least important thing on the card, like "Not part of this trip" on the layover's page.
  quiet: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 44 },
  quietText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },
  on: { backgroundColor: brand.ink },
  onText: { color: brand.paper },
  mark: { flexShrink: 0 },
  dim: { opacity: 0.5 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
});
