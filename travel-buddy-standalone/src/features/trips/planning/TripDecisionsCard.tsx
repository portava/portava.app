/**
 * TripDecisionsCard — §8 on screen.
 *
 * THE ONE THING THIS COMPONENT MUST NOT DO
 * ========================================
 * Make INSUFFICIENT_BASIS look like approval. It is the engine's way of saying
 * the question was not answerable on what was available, and the natural UI
 * mistake — showing nothing, or a neutral grey row, for a decision nobody could
 * advise on — reads to a user as "no problem here". So every recommendation
 * renders, its kind is named in words, and the reasons are shown rather than
 * summarised away.
 *
 * The second mistake, one layer down: a proposal whose vote tally could not be
 * computed showing as 0 votes. `acceptanceMet` returns NULL for that and this
 * card says "can't tell", never "not yet".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useLatestRead } from '../shared/latestRead.ts';
import { View, Text, StyleSheet } from 'react-native';
import { CheckCircle2, XCircle, HelpCircle, CloudOff, AlertTriangle, Flag } from 'lucide-react-native';

import { brand } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import { CardWaiting } from '../shared/tripLook.tsx'; import { PanelLead, PlanButton, PlanOutage, planCard } from './planKit.tsx';
import {
  fetchTripDecisions, recommendationHeadline, reasonText, acceptanceMet, myVoteLabel,
  type DecisionRead, type Recommendation, type DecisionBoard,
} from './tripDecisions.ts'; import { goalsOf, goalLine, type GoalsRead } from './tripGoals.ts';

interface Props {
  tripId: string;
  load?: typeof fetchTripDecisions;
}

function KindIcon({ kind }: { kind: Recommendation['kind'] }) {
  if (kind === 'RECOMMEND') return <CheckCircle2 size={24} strokeWidth={2.2} color={color.success} />;
  if (kind === 'DO_NOT_RECOMMEND') return <XCircle size={24} strokeWidth={2.2} color={brand.strong} />;
  return <HelpCircle size={24} strokeWidth={2.2} color={brand.ink} />;
}

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

function RecommendationRow({ rec, board }: { rec: Recommendation; board: DecisionBoard }) {
  const task = board.decisionTasks.find((d) => d.id === rec.decisionTaskId);
  const chosen = rec.proposalId ? board.proposals.find((p) => p.id === rec.proposalId) : null;
  const met = chosen ? acceptanceMet(chosen) : null;

  return (
    <View style={planCard.panel} testID={`decision-${rec.decisionTaskId}`}>
      {/* What it is about, then the verdict in words beside its sign: neither a colour nor a missing row may stand for it. */}
      <Text style={planCard.lead}>{task ? sentence(task.type) : 'Decision'}</Text>
      <View style={s.verdict}>
        <KindIcon kind={rec.kind} />
        <Text style={s.verdictText}>{recommendationHeadline(rec)}</Text>
      </View>
      {/* The reasons, not a summary of them. A recommendation whose grounds
          are hidden is an instruction, not advice. */}
      <Text style={s.detail}>
        {sentence(rec.reasons.map(reasonText).join('; '))}
      </Text>
      {chosen && (
        <Text style={s.detail}>
          Under its {chosen.decisionRule} rule:{' '}
          {met === true ? 'ready to accept'
            : met === false ? 'not yet agreed'
            // NULL is not `false`. "We could not work out whether it can be
            // accepted" is a different thing to tell someone holding a
            // decision, and the tally being unreadable is why.
            : chosen.tally === null ? "we couldn't check the vote"
            : 'decided by the host'}
        </Text>
      )}
      {chosen && (
        // The viewer's own ballot. "Not voted" and "abstained" are shown as
        // different sentences because they ARE different — an abstention
        // counts toward a unanimous rule being satisfied and a silence does
        // not.
        <Text style={s.detail} testID={`myvote-${chosen.id}`}>{myVoteLabel(chosen.myVote)}</Text>
      )}
      {task?.consequence && (
        <Text style={s.detail}>If nothing is decided: {task.consequence}</Text>
      )}
    </View>
  );
}

export function TripDecisionsCard({ tripId, load = fetchTripDecisions }: Props) {
  const [read, setRead] = useState<DecisionRead | undefined>(undefined);

  // Latest read wins: a slower answer for a previous trip id is not drawn (§79).
  const begin = useLatestRead();
  const run = useCallback(async () => {
    const current = begin();
    setRead(undefined);
    try {
      const r = await load(tripId);
      if (current()) setRead(r);
    } catch (e: any) {
      if (current()) setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') });
    }
  }, [tripId, load, begin]);

  useEffect(() => { void run(); }, [run]);

  if (read === undefined) return <CardWaiting testID="trip-decisions-loading" label="Checking trip decisions" />;

  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <PlanOutage alert testID="trip-decisions-unavailable" title="Decisions unavailable" onRetry={() => void run()} retryLabel="Retry trip decisions"
        detail="We couldn't work out what this trip is waiting on. That isn't the same as nothing." />
    );
  }

  const board = read.board;
  const openRisks = board.risks.filter((r) => r.status === 'open');
  const goals = goalsOf(board);
  const pending = board.recommendations.length > 0 || openRisks.length > 0;

  // A trip with nothing pending and no goals renders nothing rather than an
  // empty card — this is the ONE empty state that is honest, because the board
  // was read and it really is empty. Goals the board did not carry are NOT
  // that state: an unreadable list is drawn as unreadable below.
  const incomplete = board.tallyFailures > 0 || goals.state === 'unreadable' ||
    (goals.state === 'listed' && goals.unreadable > 0);
  if (!pending && !incomplete && goals.state === 'none') return null;

  return (
    <View style={s.group} testID="trip-decisions-card">
      {pending ? <Text accessibilityRole="header" style={planCard.group}>What this trip is waiting on</Text> : null}

      {board.recommendations.map((rec) => (
        <RecommendationRow key={rec.decisionTaskId} rec={rec} board={board} />
      ))}

      {openRisks.length > 0 && (
        <View style={[planCard.panel, openRisks.some((r) => r.impact === 'high') && planCard.wrapAlarm]} testID="trip-decisions-risks">
          <PanelLead icon={AlertTriangle} title={`${openRisks.length} open risk${openRisks.length === 1 ? '' : 's'}`} />
          {/* §8.4: which plan elements inherit them. A register nothing
              propagates from is a list, and this is the propagation. */}
          <Text style={s.detail}>
            {board.elementRisks.length === 0
              ? 'None of them names a plan element yet.'
              : `${board.elementRisks.length} plan element${board.elementRisks.length === 1 ? '' : 's'} affected.`}
          </Text>
        </View>
      )}

      <GoalsSection goals={goals} />

      {board.tallyFailures > 0 && (
        // Visible rather than inferred from a null: a reader has to know that
        // some governance state on this card is missing, not zero.
        <Text accessibilityRole="alert" style={[s.detail, s.aside]}>
          {board.tallyFailures} proposal{board.tallyFailures === 1 ? "'s" : "s'"} vote count
          {board.tallyFailures === 1 ? '' : 's'} could not be read.
        </Text>
      )}
      {incomplete && <PlanButton tone="soft" label="Retry trip decisions" onPress={() => void run()} style={s.retry} />}
    </View>
  );
}

/**
 * The trip's goals (census-trips wave-5 follow-up): the board always carried
 * them and this card never drew them. "No goals set yet" only for a list the
 * board actually carried empty; a list it did not carry is unreadable, and a
 * row that cannot be read is counted rather than dropped.
 */
function GoalsSection({ goals }: { goals: GoalsRead }) {
  if (goals.state === 'unreadable') {
    return (
      <View style={planCard.panel} testID="trip-goals-unreadable">
        <PanelLead icon={CloudOff} title="Goals" />
        <Text accessibilityRole="alert" style={s.detail}>This trip&apos;s goals couldn&apos;t be read. That isn&apos;t the same as having none.</Text>
      </View>
    );
  }
  return (
    <View style={planCard.panel} testID="trip-goals">
      <PanelLead icon={Flag} title="Goals" />
      {goals.state === 'none' ? (
        <Text style={s.detail} testID="trip-goals-none">No goals set yet.</Text>
      ) : (
        <>
          {goals.goals.map((g) => (
            <Text key={g.id} style={s.goal} testID={`trip-goal-${g.id}`}>{goalLine(g)}</Text>
          ))}
          {goals.unreadable > 0 && (
            <Text accessibilityRole="alert" style={s.detail} testID="trip-goals-partly-unreadable">
              {goals.unreadable} goal{goals.unreadable === 1 ? '' : 's'} couldn&apos;t be read.
            </Text>
          )}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  group: { marginTop: 32 },
  verdict: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  verdictText: { ...planCard.title, flex: 1 },
  detail: { ...planCard.detail, marginTop: 8 },
  goal: { ...planCard.body, fontWeight: '600', marginTop: 10 },
  aside: { paddingHorizontal: 20 },
  retry: { marginTop: 12, marginHorizontal: 20 },
});
