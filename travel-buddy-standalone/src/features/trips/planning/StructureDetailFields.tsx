/**
 * The structure composer's optional time and §7.1 fields (census-trips TR13,
 * TR15, TR78, TR122–TR125, TR127):
 *
 *   StageBoundsFields        a stage's start and end, in the stage's zone.
 *   CommitmentDetailsFields  a commitment's start, the time to be there by,
 *                            how late is still fine, how long getting ready
 *                            takes, and how sure it is — in its stage's zone,
 *                            else the trip's, else this phone's once chosen.
 *
 * Every field is optional, as every column is. What a field means is said
 * before anything is sent, and a field that cannot be sent as typed keeps the
 * composer's submit disabled with the reason shown (structureDetailDrafts.ts).
 *
 * WHERE IS NOT ASKED FOR. `trip_commitments.place_id` names a `public.places`
 * row (tripFeasibility and the map read it so), and nothing this app can pick
 * returns one: the location registry's ids are cities, and a gateway venue is a
 * `discovery_places` id. Writing either into place_id would be a place nobody
 * can resolve, so the composer does not offer a place.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

import { Choice, Choices, Outcome, PlanButton, PlanField, planCard } from './planKit.tsx';
import { ZonedTimeField } from '../shared/ZonedTimeField.tsx';
import { CONFIDENCE_STEPS } from './tripStructureDetails.ts';
import { stageBoundsDraft, commitmentDetailsDraft, type StageBoundsValue, type CommitmentDetailsValue } from './structureDetailDrafts.ts';

const ZONE_NOTE: Record<string, string> = { stage: " (the stage's)", city: " (the city's)", trip: " (the trip's)", device: " (this device's)" };

export function StageBoundsFields({ value, onChange, zone, zoneFrom }: {
  value: StageBoundsValue; onChange: (v: StageBoundsValue) => void; zone: string | null; zoneFrom: string | null;
}) {
  const draft = stageBoundsDraft(value, zone);
  const note = zoneFrom ? ZONE_NOTE[zoneFrom] ?? '' : '';
  return (
    <View testID="stage-bounds-fields">
      <Text style={s.question}>Dates (optional)</Text>
      <ZonedTimeField onSoft label="Starts" zone={zone} zoneNote={note} value={value.starts} onChange={(starts) => onChange({ ...value, starts })} testID="stage-starts" />
      <ZonedTimeField onSoft label="Ends" zone={zone} zoneNote={note} value={value.ends} onChange={(ends) => onChange({ ...value, ends })} testID="stage-ends" />
      {draft.where === 'group' ? (
        <Outcome testID="stage-bounds-problem">{draft.problem}</Outcome>
      ) : null}
    </View>
  );
}

const CONFIDENCE_LABEL: Record<number, string> = { 0.25: 'Unlikely (25%)', 0.5: 'Maybe (50%)', 0.75: 'Likely (75%)', 1: 'Certain (100%)' };

function MinutesField({ label, value, onChange, testID }: { label: string; value: string; onChange: (v: string) => void; testID: string }) {
  return (
    <View style={s.minutes}>
      <PlanField
        value={value} onChangeText={onChange} keyboardType="number-pad" maxLength={5} placeholder="min"
        style={s.number} testID={testID} accessibilityLabel={`${label}, in minutes`}
      />
      <Text style={s.minutesText}>{label} (minutes)</Text>
    </View>
  );
}

export function CommitmentDetailsFields({ value, onChange, zone, zoneFrom, phoneZone, onUsePhoneZone }: {
  value: CommitmentDetailsValue; onChange: (v: CommitmentDetailsValue) => void;
  zone: string | null; zoneFrom: 'stage' | 'trip' | 'device' | null;
  /** This phone's zone, offered only when no stage or trip zone is known; used only on a tap. */
  phoneZone: string | null; onUsePhoneZone: () => void;
}) {
  const draft = commitmentDetailsDraft(value, zone);
  const note = zoneFrom ? ZONE_NOTE[zoneFrom] ?? '' : '';
  return (
    <View testID="commitment-details-fields">
      <Text style={s.question}>Timing (optional)</Text>
      {zone === null ? (
        <View testID="commitment-zone-missing">
          <Outcome>No time zone is known for this trip or stage, so times can&apos;t be set yet.</Outcome>
          {phoneZone ? (
            <PlanButton label={`Use this device's: ${phoneZone}`} onPress={onUsePhoneZone} testID="commitment-zone-device" accessibilityLabel={`Use this device's time zone, ${phoneZone}`} style={s.phoneZone} />
          ) : null}
        </View>
      ) : null}
      <ZonedTimeField onSoft label="Starts" zone={zone} zoneNote={note} value={value.starts} onChange={(starts) => onChange({ ...value, starts })} testID="commitment-starts" />
      <ZonedTimeField onSoft label="Be there by" zone={zone} zoneNote={note} value={value.arriveBy} onChange={(arriveBy) => onChange({ ...value, arriveBy })} testID="commitment-arrive-by" />
      <MinutesField label="Still fine if late by" value={value.lateness} onChange={(lateness) => onChange({ ...value, lateness })} testID="commitment-lateness" />
      <MinutesField label="Time needed to get ready" value={value.prep} onChange={(prep) => onChange({ ...value, prep })} testID="commitment-prep" />
      {draft.where === 'group' ? <Outcome testID="commitment-details-problem">{draft.problem}</Outcome> : null}
      <Text style={s.question}>How sure is it?</Text>
      <Choices>
        <Choice label="Not stated" accessibilityLabel="Not stated" on={value.confidence === null} onPress={() => onChange({ ...value, confidence: null })} testID="commitment-confidence-none" />
        {CONFIDENCE_STEPS.map((c) => (
          <Choice key={c} label={CONFIDENCE_LABEL[c]} accessibilityLabel={CONFIDENCE_LABEL[c]} on={value.confidence === c} onPress={() => onChange({ ...value, confidence: c })} testID={`commitment-confidence-${c}`} />
        ))}
      </Choices>
    </View>
  );
}

const s = StyleSheet.create({
  question: planCard.question,
  minutes: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
  number: { width: 84, marginTop: 0, textAlign: 'center', fontWeight: '700' },
  minutesText: { ...planCard.body, flex: 1 },
  phoneZone: { marginTop: 12 },
});
