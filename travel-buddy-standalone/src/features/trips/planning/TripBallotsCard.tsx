/**
 * TripBallotsCard — §9.3 ballots on screen (TRIP-F15, WP-10).
 *
 * The decisions card says what the trip is waiting on; this card is where the
 * crew answers. Each open proposal shows its rule, the tally exactly as the
 * server computed it, and the viewer's own ballot in three states (voted,
 * abstained, not voted). A vote is VOTE_ON_PROPOSAL through the kernel;
 * Accept / Reject are ACCEPT_PROPOSAL / REJECT_PROPOSAL, which the kernel
 * applies under the proposal's own rule. Nothing is marked as voted until the
 * kernel says so, and a vote the kernel could not be reached for is offered
 * again with the SAME key, so the retry cannot count twice.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useLatestRead } from '../shared/latestRead.ts';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Check } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting } from '../shared/tripLook.tsx'; import { Outcome, PlanButton, PlanOutage, planCard } from './planKit.tsx';
import { fetchTripDecisions, myVoteLabel, type DecisionRead } from './tripDecisions.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  castBallot, decideProposal, ballotKey, openBallots, canOfferDecision, proposalTitle, tallyLine, BALLOTS,
  type Ballot, type BallotResult, type BoardProposal,
} from './tripBallots.ts'; import { TripProposalComposer } from './TripProposalComposer.tsx'; import type { createProposal } from './tripProposals.ts'; // census-trips TR154: proposals are made here, beside the votes

interface Props {
  tripId: string;
  isOwner: boolean;
  /** Test seams. */
  load?: typeof fetchTripDecisions;
  cast?: typeof castBallot;
  decide?: typeof decideProposal; propose?: typeof createProposal;
}

type Intent = { kind: Ballot | 'accept' | 'reject'; key: string };
type Outcome = { intent: Intent; result: BallotResult | 'pending' };

const BALLOT_LABEL: Record<Ballot, string> = { yes: 'Yes', no: 'No', abstain: 'Abstain' };
const RULE_LABEL: Record<string, string> = { host: 'the host decides', majority: 'majority of the crew', unanimous: 'everyone must agree', anyone: 'anyone may decide' };

export function TripBallotsCard({ tripId, isOwner, load = fetchTripDecisions, cast = castBallot, decide = decideProposal, propose }: Props) {
  const [read, setRead] = useState<DecisionRead | undefined>(undefined);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});

  // Latest read wins: two votes' re-reads can answer out of order (§79).
  const begin = useLatestRead();
  const run = useCallback(async () => {
    const current = begin();
    setRead(undefined);
    try { const r = await load(tripId); if (current()) setRead(r); }
    catch (e: any) { if (current()) setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [tripId, load, begin]);
  useEffect(() => { void run(); }, [run]);

  const send = useCallback(async (p: BoardProposal, intent: Intent) => {
    setOutcomes((o) => ({ ...o, [p.id]: { intent, result: 'pending' } }));
    const result = intent.kind === 'accept' || intent.kind === 'reject'
      ? await decide(tripId, p.id, intent.kind, intent.key)
      : await cast(tripId, p.id, intent.kind, intent.key);
    setOutcomes((o) => ({ ...o, [p.id]: { intent, result } }));
    // The tally and the viewer's ballot are the server's: read them again.
    if (result.state === 'recorded') {
      const current = begin();
      try { const next = await load(tripId); if (current() && next.state === 'ok') setRead(next); } catch { /* the recorded line stays */ }
    }
  }, [tripId, cast, decide, load, begin]); const rereadAfterProposal = useCallback(async () => { const current = begin(); try { const next = await load(tripId); if (current() && next.state === 'ok') setRead(next); } catch { /* the proposal line stays */ } }, [tripId, load, begin]);

  if (read === undefined) return <CardWaiting testID="trip-ballots-loading" />;
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <PlanOutage testID="trip-ballots-unavailable" title="Votes unavailable" onRetry={() => void run()} retryTestID="trip-ballots-retry"
        detail="We couldn't read this trip's open votes. That isn't the same as there being none." />
    );
  }

  const composer = <TripProposalComposer key="proposal-composer" tripId={tripId} propose={propose} onProposed={() => void rereadAfterProposal()} />;
  const open = openBallots(read.board);
  if (open.length === 0) {
    return (
      <View style={s.group} testID="trip-ballots-empty">
        <Text style={s.none}>No open votes on this trip.</Text>
        {composer}
      </View>
    );
  }

  return (
    <View style={s.group} testID="trip-ballots-card">
      <Text accessibilityRole="header" style={planCard.group}>Open votes</Text>
      {open.map((p) => {
        const o = outcomes[p.id];
        const busy = o?.result === 'pending';
        const res = o && o.result !== 'pending' ? o.result : null;
        // Counts stand beside an answer only where the server counted them. "Could not count" is said in the line below.
        const tally = p.tally?.found === true ? p.tally : null;
        const room = Math.max(1, tally?.electorate ?? tally?.cast ?? 1);
        return (
          <View key={p.id} style={planCard.panel} testID={`ballot-${p.id}`}>
            <Text accessibilityRole="header" style={planCard.lead}>{proposalTitle(p)}</Text>
            {/* §9.3 (census-trips TR153): why it was proposed and what it changes, as the server states them. */}
            {p.rationale && p.rationale.trim() && p.rationale.trim() !== proposalTitle(p) ? <Text style={s.reason} testID={`ballot-why-${p.id}`}>Why: {p.rationale.trim()}</Text> : null}
            {p.impactSummary && p.impactSummary.trim() ? <Text style={s.reason} testID={`ballot-impact-${p.id}`}>Impact: {p.impactSummary.trim()}</Text> : null}
            <Text style={s.rule}>Rule: {RULE_LABEL[p.decisionRule] ?? p.decisionRule}</Text>
            <View style={s.ballots}>
              {BALLOTS.map((b) => {
                const mine = p.myVote === b, count = tally ? tally[b] ?? 0 : null;
                return (
                  <Pressable
                    key={b}
                    disabled={busy}
                    onPress={() => void send(p, { kind: b, key: ballotKey(p.id, b) })}
                    style={({ pressed }) => [s.ballot, mine && s.ballotOn, busy && s.busy, pressed && s.pressed]}
                    testID={`ballot-${p.id}-${b}`}
                    accessibilityRole="button"
                    accessibilityLabel={count === null ? BALLOT_LABEL[b] : `${BALLOT_LABEL[b]}, ${count}`}
                    accessibilityState={{ selected: mine }} aria-pressed={mine}
                  >
                    {count ? <View aria-hidden style={[s.share, mine && s.shareOn, { width: `${Math.min(100, (count / room) * 100)}%` }]} /> : null}
                    <Text style={[s.ballotText, mine && s.onInk]}>{BALLOT_LABEL[b]}</Text>
                    {mine ? <Check size={22} strokeWidth={2.8} color={brand.accent} /> : null}
                    {count === null ? null : <Text style={[s.count, mine && s.onInk]}>{count}</Text>}
                  </Pressable>
                );
              })}
            </View>
            <Text style={s.tally} testID={`ballot-tally-${p.id}`}>{tallyLine(p)}</Text>
            <Text style={planCard.detail} testID={`ballot-myvote-${p.id}`}>{myVoteLabel(p.myVote)}</Text>
            {canOfferDecision(p, isOwner) ? (
              <View style={s.decide}>
                {(['accept', 'reject'] as const).map((d) => (
                  <PlanButton
                    key={d}
                    label={d === 'accept' ? 'Accept' : 'Reject'}
                    tone={d === 'accept' ? 'ink' : 'paper'}
                    disabled={busy}
                    onPress={() => void send(p, { kind: d, key: ballotKey(p.id, d) })}
                    testID={`ballot-${p.id}-${d}`}
                    style={s.decision}
                  />
                ))}
              </View>
            ) : null}
            {busy ? <Text accessibilityRole="alert" style={planCard.detail}>Sending…</Text> : null}
            {res?.state === 'recorded' ? (
              <View testID={`ballot-recorded-${p.id}`}>
                <Outcome kept>{o!.intent.kind === 'accept' ? 'Accepted' : o!.intent.kind === 'reject' ? 'Rejected' : 'Vote recorded'}{res.duplicate ? ' (already was)' : ''}</Outcome>
              </View>
            ) : res?.state === 'refused' ? (
              <Outcome alert testID={`ballot-refused-${p.id}`}>Not recorded: {res.detail}</Outcome>
            ) : res?.state === 'unavailable' ? (
              <View testID={`ballot-unavailable-${p.id}`}>
                <Outcome alert>We could not confirm your vote. Trying again is safe: it is never counted twice. {errorCopy(res.detail, '')}</Outcome>
                <PlanButton label="Try again" onPress={() => void send(p, o!.intent)} testID={`ballot-retry-${p.id}`} style={s.again} />
              </View>
            ) : null}
          </View>
        );
      })}
      {composer}
    </View>
  );
}

const s = StyleSheet.create({
  group: { marginTop: 32 },
  none: { ...planCard.body, color: brand.secondary, paddingHorizontal: 20 },
  reason: { ...planCard.body, marginTop: 8 },
  rule: { ...planCard.detail, marginTop: 8 },
  ballots: { gap: 8, marginTop: 16 },
  ballot: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 12, overflow: 'hidden', backgroundColor: brand.paper },
  ballotOn: { backgroundColor: brand.ink },
  // How much of the crew stands behind this answer.
  share: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: brand.line },
  shareOn: { backgroundColor: brand.inkLine },
  ballotText: { ...voice.card, flex: 1, color: brand.ink },
  count: { ...voice.card, fontWeight: '900', color: brand.ink, fontVariant: ['tabular-nums'] },
  onInk: { color: brand.paper },
  busy: { opacity: 0.5 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
  tally: { ...planCard.detail, marginTop: 14, color: brand.ink },
  decide: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  decision: { flexGrow: 1 },
  again: { marginTop: 12 },
});
