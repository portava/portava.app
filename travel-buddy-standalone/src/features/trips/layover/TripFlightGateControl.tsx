/**
 * census-layover L153 — the control a traveller uses to record the departure gate they see, on the Trips layover card.
 *
 * The offline bundle caches the onward flight's last RECORDED observation, with who recorded it and when, and badges
 * it stale from the observation instant (server: services/airport/LayoverDepartureFlight.ts). Until this control the
 * only producer a traveller could reach was the disruption report (status and times); a gate could be recorded only
 * by a feed. The route existed (POST /trips/:tripId/flight-segments/:segmentId/status); no screen called it.
 *
 * It shows the gate the server holds (or that none is recorded), takes what the traveller types, sends it, and on
 * success asks the card to re-read: the value shown is always the server's, never this field's.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { FieldInput, field } from '../../../components/ui/formKit.tsx';
import { Outcome, PlanButton } from '../planning/planKit.tsx';
import { errorCopy } from '../../../lib/errorCopy.ts';
import { writeFailureText, type ApiWrite } from '../shared/tripApi.ts';
import { gateEntryProblem, recordTripFlightGate, type TripFlight } from './tripLayoverConnections.ts';

interface Props {
  tripId: string;
  flight: Pick<TripFlight, 'id' | 'designator' | 'departureGate'>;
  /** Test seam. */
  record?: typeof recordTripFlightGate;
  /** Called after the server recorded the gate, so the card re-reads it. */
  onRecorded?: () => void;
}

export function TripFlightGateControl({ tripId, flight, record = recordTripFlightGate, onRecorded }: Props) {
  const [gate, setGate] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ApiWrite<unknown> | null>(null);
  const id = flight.id;
  const { fontScale } = useWindowDimensions();

  async function onSave() {
    const p = gateEntryProblem({ departureGate: gate });
    setProblem(p);
    if (p) return;
    setSaving(true);
    setResult(null);
    const w = await record(tripId, id, { departureGate: gate });
    setSaving(false);
    setResult(w);
    if (w.state === 'done') {
      if (!w.warning) setGate(''); // else it stays, to be sent again
      onRecorded?.();
    }
  }

  return (
    <View style={s.wrap} testID={`trip-flight-gate-${id}`}>
      {flight.departureGate ? (
        <Text style={s.held} testID={`trip-flight-gate-current-${id}`}>Gate <Text style={s.gate}>{flight.departureGate}</Text> (as last recorded)</Text>
      ) : <Text style={s.none} testID={`trip-flight-gate-current-${id}`}>Gate not recorded yet</Text>}
      <Text style={[field.label, s.label]}>Gate on the board</Text>
      <View style={s.row}>
        <FieldInput
          value={gate}
          onChangeText={setGate}
          placeholder="e.g. B4"
          autoCapitalize="characters"
          maxLength={40}
          wrong={problem !== null}
          style={[s.input, { flexBasis: 84 * Math.max(1, fontScale) }]}
          testID={`trip-flight-gate-input-${id}`}
          accessibilityLabel={`Departure gate for ${flight.designator ?? 'this flight'}`}
        />
        <PlanButton label={saving ? 'Saving…' : 'Save gate'} accessibilityLabel="Save gate" tone="soft" busy={saving} disabled={saving} onPress={() => void onSave()} style={s.save} testID={`trip-flight-gate-save-${id}`} />
      </View>
      {problem ? <Outcome alert testID={`trip-flight-gate-problem-${id}`}>{problem}</Outcome> : null}
      {result && result.state !== 'done' ? <Outcome alert testID={`trip-flight-gate-not-saved-${id}`}>{writeFailureText(result)}</Outcome> : null}
      {result && result.state === 'done' ? <Outcome kept testID={`trip-flight-gate-saved-${id}`}>Gate saved. Departure boards change: check it again before you head back.</Outcome> : null}
      {result && result.state === 'done' && result.warning ? <Outcome alert testID={`trip-flight-gate-warning-${id}`}>{errorCopy(result.warning, 'Your Safe Return timer could not be checked against this flight. Go by the return time of your layover.')}</Outcome> : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderRadius: 20, padding: 16, backgroundColor: brand.paper },
  held: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  gate: { ...voice.code, color: brand.ink },
  none: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  label: { marginTop: 14, marginBottom: 7 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  save: { minHeight: 54, borderRadius: 27 },
});
