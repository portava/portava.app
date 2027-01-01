/**
 * TripDecisionComposer — the product's writer for §8's decision tasks and risks.
 *
 * TripDecisionsCard draws what a trip is waiting on (GET /trips/:tripId/decisions);
 * until this control, nothing in the app could ADD to it, so `trip_decision_tasks`
 * and `trip_risks` stayed empty on every real trip (census-trips TR85, TR86, TR21,
 * TR22, and the lead's ruling that a table row is correct only when the product
 * can populate it). This is the smallest honest writer: a decision task by its
 * 2762 type with an optional consequence, and a risk by likelihood and impact
 * with an optional note. Both go through the kernel (tripDecisionEntries.ts).
 *
 * WHAT IT DOES NOT DO
 * ===================
 * It does not claim a write it has not seen. "Added" is shown only on the
 * kernel's word; a refusal is shown with its reason; an unreachable kernel is
 * "nothing was added" with a retry of THE SAME tap (same key), so a retry can
 * never add the entry twice. `onAdded` lets the screen re-read the board.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ListPlus } from 'lucide-react-native';

import { Choice, Choices, Outcome, PanelLead, PlanButton, PlanField, planCard } from './planKit.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  addDecisionTask, addRisk, entryKey, DECISION_TASK_TYPES, RISK_LEVELS, ENTRY_TEXT_MAX,
  type DecisionTaskType, type RiskLevel, type EntryResult,
} from './tripDecisionEntries.ts';

interface Props {
  tripId: string;
  onAdded?: () => void;
  /** Test seams. */
  addTask?: typeof addDecisionTask;
  addRiskEntry?: typeof addRisk;
}

const TYPE_LABEL: Record<DecisionTaskType, string> = {
  booking: 'Booking', transport: 'Transport', lodging: 'Lodging', document: 'Document',
  payment: 'Payment', logistics: 'Logistics', other: 'Other',
};
const LEVEL_LABEL: Record<RiskLevel, string> = { low: 'Low', medium: 'Medium', high: 'High' };

type Mode = 'task' | 'risk';
type Attempt = { mode: Mode; key: string; result: EntryResult | 'pending' };

export function TripDecisionComposer({ tripId, onAdded, addTask = addDecisionTask, addRiskEntry = addRisk }: Props) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [taskType, setTaskType] = useState<DecisionTaskType | null>(null);
  const [consequence, setConsequence] = useState('');
  const [likelihood, setLikelihood] = useState<RiskLevel | null>(null);
  const [impact, setImpact] = useState<RiskLevel | null>(null);
  const [note, setNote] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  const send = useCallback(async (m: Mode, key: string) => {
    setAttempt({ mode: m, key, result: 'pending' });
    const result = m === 'task'
      ? await addTask(tripId, { type: taskType ?? '', consequence }, key)
      : await addRiskEntry(tripId, { likelihood: likelihood ?? '', impact: impact ?? '', note }, key);
    setAttempt({ mode: m, key, result });
    if (result.state === 'recorded') {
      if (m === 'task') { setTaskType(null); setConsequence(''); } else { setLikelihood(null); setImpact(null); setNote(''); }
      onAdded?.();
    }
  }, [tripId, taskType, consequence, likelihood, impact, note, addTask, addRiskEntry, onAdded]);

  const busy = attempt?.result === 'pending';
  const res = attempt && attempt.result !== 'pending' ? attempt.result : null;
  const ready = mode === 'task' ? taskType !== null : mode === 'risk' ? likelihood !== null && impact !== null : false;

  return (
    <View style={planCard.panel} testID="trip-decision-composer">
      <PanelLead icon={ListPlus} title="Add to what this trip is waiting on" />
      <Choices>
        <Choice label="Something to decide" on={mode === 'task'} onPress={() => { setMode('task'); setAttempt(null); }} testID="decision-compose-task" />
        <Choice label="A risk" on={mode === 'risk'} onPress={() => { setMode('risk'); setAttempt(null); }} testID="decision-compose-risk" />
      </Choices>

      {mode === 'task' ? (
        <View testID="decision-compose-task-form">
          <Text style={planCard.question}>What kind of decision?</Text>
          <Choices>
            {DECISION_TASK_TYPES.map((type) => (
              <Choice key={type} label={TYPE_LABEL[type]} on={taskType === type} onPress={() => setTaskType(type)} testID={`decision-type-${type}`} />
            ))}
          </Choices>
          <PlanField
            value={consequence} onChangeText={setConsequence} maxLength={ENTRY_TEXT_MAX}
            placeholder="If nothing is decided… (optional)"
            testID="decision-consequence" accessibilityLabel="What happens if nothing is decided"
          />
        </View>
      ) : null}

      {mode === 'risk' ? (
        <View testID="decision-compose-risk-form">
          <Text style={planCard.question}>How likely?</Text>
          <Choices>
            {RISK_LEVELS.map((level) => (
              <Choice key={level} label={LEVEL_LABEL[level]} on={likelihood === level} onPress={() => setLikelihood(level)} testID={`risk-likelihood-${level}`} />
            ))}
          </Choices>
          <Text style={planCard.question}>How much would it hurt?</Text>
          <Choices>
            {RISK_LEVELS.map((level) => (
              <Choice key={level} label={LEVEL_LABEL[level]} on={impact === level} onPress={() => setImpact(level)} testID={`risk-impact-${level}`} />
            ))}
          </Choices>
          <PlanField
            value={note} onChangeText={setNote} maxLength={ENTRY_TEXT_MAX}
            placeholder="What would set it off? (optional)"
            testID="risk-note" accessibilityLabel="What would set this risk off"
          />
        </View>
      ) : null}

      {mode ? (
        <PlanButton tone="ink" wide label={mode === 'task' ? 'Add decision' : 'Flag risk'} disabled={!ready || busy} busy={busy || undefined}
          onPress={() => void send(mode, entryKey(mode))} testID="decision-compose-submit" style={s.send} />
      ) : null}

      {res?.state === 'recorded' ? (
        <View testID="decision-compose-recorded">
          <Outcome kept>Added{res.duplicate ? ' (already was)' : ''}</Outcome>
        </View>
      ) : res?.state === 'refused' ? (
        <Outcome alert testID="decision-compose-refused">Not added: {res.detail}</Outcome>
      ) : res?.state === 'unavailable' ? (
        <View testID="decision-compose-unavailable">
          <Outcome alert>We could not confirm this. Trying again is safe: nothing is added twice. {errorCopy(res.detail, '')}</Outcome>
          <PlanButton label="Try again" onPress={() => attempt && void send(attempt.mode, attempt.key)} testID="decision-compose-retry" style={s.again} />
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  send: { marginTop: 16 },
  again: { marginTop: 12 },
});
