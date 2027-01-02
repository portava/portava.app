/**
 * TripTransportPolicyCard — §7.4's transport-mode policy on screen (TRIP-F16, WP-10).
 *
 * The owner says which ways of getting around this trip does NOT use; the
 * feasibility check then asks each hop only by the allowed modes. The current
 * policy is read from the feasibility response it governs. When that response
 * carries no policy the operational gate is off and the policy can be neither
 * read nor set here — the card says so rather than showing every mode as
 * allowed. Crew members see the policy; only the owner edits it (the route's
 * canEditTrip refuses anyone else by name).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Check, Route, X } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting } from '../shared/tripLook.tsx'; import { Outcome, PanelLead, PlanButton, PlanOutage, planCard } from './planKit.tsx';
import { fetchTripFeasibility, type FeasibilityRead } from './tripFeasibility.ts';
import {
  POLICY_MODES, MODE_LABEL, policyFromReport, toggleMode, setTransportPolicy,
  type PolicyMode, type TransportPolicy,
} from './tripTransportPolicy.ts';
import { writeFailureText, type ApiWrite } from '../shared/tripApi.ts';

interface Props {
  tripId: string;
  isOwner: boolean;
  /** Test seams. */
  load?: typeof fetchTripFeasibility;
  save?: typeof setTransportPolicy;
}

export function TripTransportPolicyCard({ tripId, isOwner, load = fetchTripFeasibility, save = setTransportPolicy }: Props) {
  const [read, setRead] = useState<FeasibilityRead | undefined>(undefined);
  const [draft, setDraft] = useState<PolicyMode[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ApiWrite<TransportPolicy> | null>(null);

  const run = useCallback(async () => {
    setRead(undefined);
    setDraft(null);
    try { setRead(await load(tripId)); }
    catch (e: any) { setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [tripId, load]);
  useEffect(() => { void run(); }, [run]);

  if (read === undefined) return <CardWaiting testID="trip-transport-loading" />;
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <PlanOutage testID="trip-transport-unavailable" title="Transport rules unavailable" detail="We couldn't read how this trip gets around."
        onRetry={() => void run()} retryTestID="trip-transport-retry" />
    );
  }

  const current = policyFromReport(read.report as unknown as { transportPolicy?: unknown });
  if (!current) {
    return (
      <View style={planCard.panel} testID="trip-transport-not-here">
        <PanelLead icon={Route} title="Transport rules" />
        <Text style={s.detail}>Transport rules can&apos;t be set yet. The way between two plans is checked for every kind of transport.</Text>
      </View>
    );
  }

  const disallowed = draft ?? current.disallowedModes;
  const dirty = draft !== null && [...draft].sort().join() !== [...current.disallowedModes].sort().join();

  async function onSave() {
    if (!draft) return;
    setSaving(true);
    setResult(null);
    const w = await save(tripId, draft, current?.note ?? null);
    setSaving(false);
    setResult(w);
    if (w.state === 'done') { setDraft(null); void run(); }
  }

  return (
    <View style={planCard.panel} testID="trip-transport-card">
      <PanelLead icon={Route} title="How this trip gets around" />
      <Text style={s.detail}>
        {disallowed.length === 0 ? 'Every mode is allowed.' : `Not used: ${disallowed.map((m) => MODE_LABEL[m]).join(', ')}.`}
      </Text>
      <View style={s.modes}>
        {POLICY_MODES.map((m) => {
          const allowed = !disallowed.includes(m), Mark = allowed ? Check : X;
          return (
            <Pressable
              key={m}
              disabled={!isOwner || saving}
              onPress={() => setDraft(toggleMode(disallowed, m))}
              style={({ pressed }) => [s.mode, allowed && s.modeOn, (!isOwner || saving) && s.modeOff, pressed && s.pressed]}
              testID={`trip-transport-mode-${m}`}
              accessibilityRole="switch"
              accessibilityLabel={`Allow ${MODE_LABEL[m]}`}
              accessibilityState={{ checked: allowed, disabled: !isOwner || saving, busy: saving }} aria-checked={allowed}
            >
              <Mark size={18} strokeWidth={2.6} color={allowed ? brand.accent : brand.secondary} />
              <Text style={[s.modeText, allowed && s.modeTextOn]}>{MODE_LABEL[m]}</Text>
            </Pressable>
          );
        })}
      </View>
      {!isOwner ? <Text style={s.detail}>Only the trip owner can change these.</Text> : null}
      {isOwner && dirty ? (
        <PlanButton tone="ink" wide label="Save transport rules" accessibilityLabel="Save transport rules" busy={saving} disabled={saving} onPress={() => void onSave()} testID="trip-transport-save" style={s.save} />
      ) : null}
      {result?.state === 'done' ? (
        <View testID="trip-transport-saved"><Outcome kept>Saved. The schedule check now uses these rules.</Outcome></View>
      ) : result ? (
        <Outcome alert testID="trip-transport-not-saved">{writeFailureText(result)}</Outcome>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  detail: { ...planCard.detail, marginTop: 8 },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  mode: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, borderRadius: 24, paddingLeft: 14, paddingRight: 18, paddingVertical: 12, backgroundColor: brand.paper },
  modeOn: { backgroundColor: brand.ink },
  modeOff: { opacity: 0.7 },
  modeText: { ...voice.button, color: brand.ink },
  modeTextOn: { color: brand.paper },
  pressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },
  save: { marginTop: 16 },
});
