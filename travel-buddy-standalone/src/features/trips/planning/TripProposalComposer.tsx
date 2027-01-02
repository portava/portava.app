/**
 * TripProposalComposer — "propose a change" for the crew to decide, under a
 * rule the proposer picks (census-trips TR154; TR88's `trip_proposals` gets a
 * product writer). Mounted inside TripBallotsCard, so the proposal appears in
 * the open votes the moment the card reads it back.
 *
 * It asks for what is being proposed (the ballot's title), what kind of change
 * it is, how it is decided — the host decides, a majority of the crew,
 * everyone, or anyone — and optionally why and what it changes. The kernel's
 * own default rule, the host's, is shown selected rather than applied unseen.
 *
 * Accepting one of these records the crew's decision and changes nothing by
 * itself (tripProposalPayloads.ts says why only these types are offered), and
 * the composer says so.
 *
 * "Proposed" is shown only on the kernel's word; a refusal is shown with its
 * reason; an unreachable kernel is "nothing was proposed" with a retry of THE
 * SAME proposal and key.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { MessageSquarePlus } from 'lucide-react-native';

import { brand } from '../../../theme/brand.ts';
import { Choice, Choices, Outcome, PanelLead, PlanButton, PlanField, planCard } from './planKit.tsx';
import { OFFERED_PROPOSAL_TYPES, DECISION_RULES, PROPOSAL_TITLE_MAX, PROPOSAL_TEXT_MAX, type OfferedProposalType, type DecisionRule, type ProposalInput } from './tripProposalPayloads.ts';
import { createProposal, proposalKey, type ProposalResult } from './tripProposals.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

interface Props {
  tripId: string;
  onProposed?: () => void;
  /** Test seam. */
  propose?: typeof createProposal;
}

const TYPE_LABEL: Record<OfferedProposalType, string> = { stage_change: 'A stage change', add_commitment: 'A new commitment', other: 'Something else' };
const RULE_LABEL: Record<DecisionRule, string> = { host: 'The host decides', majority: 'Majority of the crew', unanimous: 'Everyone must agree', anyone: 'Anyone may decide' };

type Attempt = { input: ProposalInput; key: string; result: ProposalResult | 'pending' };

export function TripProposalComposer({ tripId, onProposed, propose = createProposal }: Props) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [proposalType, setProposalType] = useState<OfferedProposalType | null>(null);
  const [rule, setRule] = useState<DecisionRule>('host');
  const [rationale, setRationale] = useState('');
  const [impact, setImpact] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  const send = useCallback(async (input: ProposalInput, key: string) => {
    setAttempt({ input, key, result: 'pending' });
    const result = await propose(tripId, input, key);
    setAttempt({ input, key, result });
    if (result.state === 'recorded') {
      setTitle(''); setProposalType(null); setRule('host'); setRationale(''); setImpact('');
      onProposed?.();
    }
  }, [tripId, propose, onProposed]);

  const busy = attempt?.result === 'pending';
  const res = attempt && attempt.result !== 'pending' ? attempt.result : null;
  const ready = title.trim().length > 0 && proposalType !== null;

  return (
    <View style={open ? planCard.panel : s.closed} testID="proposal-composer">
      {!open ? (
        <PlanButton tone="ink" icon={MessageSquarePlus} label="Propose a change" onPress={() => { setOpen(true); setAttempt(null); }}
          testID="proposal-compose-open" accessibilityLabel="Propose a change for the crew to decide" />
      ) : (
        <View testID="proposal-compose-form">
          <PanelLead title="Propose a change" />
          <PlanField
            value={title} onChangeText={setTitle} maxLength={PROPOSAL_TITLE_MAX}
            placeholder="What are you proposing?"
            testID="proposal-title" accessibilityLabel="What you are proposing"
          />
          <Text style={planCard.question}>What kind of change?</Text>
          <Choices>
            {OFFERED_PROPOSAL_TYPES.map((v) => <Choice key={v} label={TYPE_LABEL[v]} accessibilityLabel={TYPE_LABEL[v]} on={proposalType === v} onPress={() => setProposalType(v)} testID={`proposal-type-${v}`} />)}
          </Choices>
          <Text style={planCard.question}>How is it decided?</Text>
          <Choices>
            {DECISION_RULES.map((v) => <Choice key={v} label={RULE_LABEL[v]} accessibilityLabel={RULE_LABEL[v]} on={rule === v} onPress={() => setRule(v)} testID={`proposal-rule-${v}`} />)}
          </Choices>
          <PlanField
            value={rationale} onChangeText={setRationale} maxLength={PROPOSAL_TEXT_MAX}
            placeholder="Why? (optional)" style={s.first}
            testID="proposal-rationale" accessibilityLabel="Why you are proposing it"
          />
          <PlanField
            value={impact} onChangeText={setImpact} maxLength={PROPOSAL_TEXT_MAX}
            placeholder="What would it change? (optional)"
            testID="proposal-impact" accessibilityLabel="What it would change"
          />
          <Text style={s.note} testID="proposal-effect-note">Accepting it records the crew&apos;s decision. It doesn&apos;t change the trip by itself.</Text>
          <PlanButton
            tone="ink" wide label="Propose" accessibilityLabel="Propose it" disabled={!ready || busy} style={s.send}
            onPress={() => { if (proposalType) void send({ proposalType, decisionRule: rule, title, rationale, impactSummary: impact }, proposalKey()); }}
            testID="proposal-compose-submit"
          />
          <PlanButton wide tone="soft" label="Close" onPress={() => { setOpen(false); setAttempt(null); }} testID="proposal-compose-close" accessibilityLabel="Close the proposal form" />
        </View>
      )}
      {busy ? <ActivityIndicator accessible size="small" color={brand.ink} style={s.busy} testID="proposal-compose-busy" accessibilityLabel="Proposing" /> : null}
      {res?.state === 'recorded' ? (
        <View testID="proposal-compose-recorded">
          <Outcome kept>Proposed{res.duplicate ? ' (already was)' : ''}. It&apos;s in the open votes.</Outcome>
        </View>
      ) : res?.state === 'refused' ? (
        <Outcome alert testID="proposal-compose-refused">Not proposed: {res.detail}</Outcome>
      ) : res?.state === 'unavailable' ? (
        <View testID="proposal-compose-unavailable">
          <Outcome alert>We could not confirm this. Trying again is safe: nothing is proposed twice. {errorCopy(res.detail, '')}</Outcome>
          <PlanButton label="Try again" onPress={() => attempt && void send(attempt.input, attempt.key)} testID="proposal-compose-retry" accessibilityLabel="Try proposing it again" style={s.again} />
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  closed: { paddingHorizontal: 20, marginTop: 14 },
  first: { marginTop: 22 },
  note: { ...planCard.detail, marginTop: 14 },
  send: { marginTop: 16 },
  busy: { alignSelf: 'flex-start', marginTop: 12 },
  again: { marginTop: 12 },
});
