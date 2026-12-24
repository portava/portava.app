/**
 * TripDecisionsCard — §8 reaching a screen without becoming reassurance there.
 *
 * The engine returns three outcomes and the middle one is the fragile one:
 * INSUFFICIENT_BASIS says the question was not answerable on what was
 * available. The natural UI mistake is to render nothing for it, or a neutral
 * grey row, both of which read to a user as "no problem here". Every test
 * below is that mistake, in one of its forms.
 *
 * RNTL v14: always await render().
 */
import React from 'react'; import { shownText } from '../../i18n/testing/shownText.ts';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import { TripDecisionsCard } from '../../features/trips/planning/TripDecisionsCard.tsx';
import type { DecisionRead, DecisionBoard } from '../../features/trips/planning/tripDecisions.ts';

const TRIP_ID = 'trip-decisions-test';

function board(over: Partial<DecisionBoard> = {}): DecisionBoard {
  return {
    tripId: TRIP_ID,
    asOf: '2026-10-01T12:00:00.000Z',
    goals: [],
    decisionTasks: [{
      id: 't1', type: 'booking', deadlineAt: null,
      consequence: null, assignedUserId: null, status: 'pending',
    }],
    risks: [],
    proposals: [],
    tallyFailures: 0,
    recommendations: [],
    elementRisks: [],
    ...over,
  };
}

const loader = (read: DecisionRead) => jest.fn(async () => read);
const ok = (b: DecisionBoard): DecisionRead => ({ state: 'ok', board: b });

describe('TripDecisionsCard', () => {
  it('renders INSUFFICIENT_BASIS in words, and shows its reason', async () => {
    // The whole point. Not a blank, not a grey nothing.
    const { findByText } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          recommendations: [{
            decisionTaskId: 't1', kind: 'INSUFFICIENT_BASIS', proposalId: null,
            reasons: ['TIED_ON_AVAILABLE_EVIDENCE'], options: [],
          }],
        })))}
      />,
    );
    expect(await findByText(/Not enough to go on yet/)).toBeTruthy();
    expect(await findByText(/tied on what we know/)).toBeTruthy();
  });

  it('DO_NOT_RECOMMEND is not softened into a shrug', async () => {
    const { findByText } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          recommendations: [{
            decisionTaskId: 't1', kind: 'DO_NOT_RECOMMEND', proposalId: null,
            reasons: ['ALL_OPTIONS_DISQUALIFIED'], options: [],
          }],
        })))}
      />,
    );
    expect(await findByText(/None of these work/)).toBeTruthy();
    expect(await findByText(/every option was ruled out/)).toBeTruthy();
  });

  it("a recommendation shows its GROUNDS, not just its verdict", async () => {
    // Advice whose reasons are hidden is an instruction.
    const { findByText } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          recommendations: [{
            decisionTaskId: 't1', kind: 'RECOMMEND', proposalId: 'p1',
            reasons: ['SERVES_GOAL'], options: [],
          }],
          proposals: [{
            id: 'p1', type: 'add_plan', status: 'pending', decisionRule: 'majority',
            proposedBy: 'u1', expiresAt: null, payload: {}, myVote: 'yes',
            tally: { found: true, majority_met: true, electorate: 3, yes: 2, no: 0, abstain: 0, cast: 2 },
          }],
        })))}
      />,
    );
    expect(await findByText(/Recommended/)).toBeTruthy();
    expect(await findByText(/serves a goal you set/)).toBeTruthy();
    expect(await findByText(/ready to accept/)).toBeTruthy();
  });

  it("a missing vote tally says 'we couldn't check', never 'not yet agreed'", async () => {
    // NULL is not false. Those are different things to tell someone who is
    // holding a decision open.
    const { findByText } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          recommendations: [{
            decisionTaskId: 't1', kind: 'RECOMMEND', proposalId: 'p1',
            reasons: ['SERVES_GOAL'], options: [],
          }],
          proposals: [{
            id: 'p1', type: 'add_plan', status: 'pending', decisionRule: 'majority',
            proposedBy: 'u1', expiresAt: null, payload: {}, myVote: null, tally: null,
          }],
          tallyFailures: 1,
        })))}
      />,
    );
    expect(await findByText(/couldn't check the vote/)).toBeTruthy();
    // And the absence is stated at card level too, so it is not something a
    // reader has to infer from one row.
    expect(await findByText(/vote count could not be read/)).toBeTruthy();
  });

  it("shows the viewer's own ballot, and 'not voted' is not 'abstained'", async () => {
    const withVote = (myVote: 'yes' | 'no' | 'abstain' | null) => ok(board({
      recommendations: [{
        decisionTaskId: 't1', kind: 'RECOMMEND', proposalId: 'p1',
        reasons: ['SERVES_GOAL'], options: [],
      }],
      proposals: [{
        id: 'p1', type: 'add_plan', status: 'pending', decisionRule: 'host',
        proposedBy: 'u1', expiresAt: null, payload: {}, tally: null, myVote,
      }],
    }));

    const silent = await render(<TripDecisionsCard tripId={TRIP_ID} load={loader(withVote(null))} />);
    expect(await silent.findByText(/You have not voted/)).toBeTruthy();

    const abstained = await render(<TripDecisionsCard tripId={TRIP_ID} load={loader(withVote('abstain'))} />);
    expect(await abstained.findByText(/You abstained/)).toBeTruthy();

    const yes = await render(<TripDecisionsCard tripId={TRIP_ID} load={loader(withVote('yes'))} />);
    expect(await yes.findByText(/You voted yes/)).toBeTruthy();
  });

  it('§8.4: open risks and the plan elements they reach are both shown', async () => {
    const { findByText, findByTestId } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          risks: [
            { id: 'r1', likelihood: 'low', impact: 'high', status: 'open', trigger: {}, mitigation: {} },
            { id: 'r2', likelihood: 'high', impact: 'low', status: 'closed', trigger: {}, mitigation: {} },
          ],
          elementRisks: [{ elementId: 'e1', riskIds: ['r1'], worstImpact: 'high', worstLikelihood: 'low' }],
        })))}
      />,
    );
    expect(await findByTestId('trip-decisions-risks')).toBeTruthy();
    // Only the OPEN one is counted.
    expect(await findByText(/1 open risk/)).toBeTruthy();
    expect(await findByText(/1 plan element affected/)).toBeTruthy();
  });

  it('a risk register that names no element says so, rather than implying none exist', async () => {
    const { findByText } = await render(
      <TripDecisionsCard
        tripId={TRIP_ID}
        load={loader(ok(board({
          risks: [{ id: 'r1', likelihood: 'low', impact: 'high', status: 'open', trigger: {}, mitigation: {} }],
          elementRisks: [],
        })))}
      />,
    );
    expect(await findByText(/None of them names a plan element yet/)).toBeTruthy();
  });

  it("an unavailable read says so, and denies meaning 'nothing pending'", async () => {
    const { findByText, findByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader({ state: 'unavailable', detail: 'HTTP 503' })} />,
    );
    expect(await findByTestId('trip-decisions-unavailable')).toBeTruthy();
    expect(await findByText(/isn't the same as nothing/)).toBeTruthy();
  });

  it('an unexpected throw is unavailable, never off', async () => {
    const { findByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={(jest.fn(async () => { throw new Error('x'); })) as any} />,
    );
    expect(await findByTestId('trip-decisions-unavailable')).toBeTruthy();
  });

  it('renders nothing when the board was READ and is genuinely empty', async () => {
    // The one honest empty state: nothing is pending and no risk is open.
    // Distinct from `off` and from `unavailable`, both of which are also blank
    // — but only this one is a measurement.
    const { toJSON, queryByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader(ok(board()))} />,
    );
    await waitFor(() => expect(queryByTestId('trip-decisions-loading')).toBeNull());
    expect(toJSON()).toBeNull();
  });
});

// ── census-trips wave-5 follow-up: the card draws the board's goals ──
describe('TripDecisionsCard — the trip\'s goals', () => {
  const rec = {
    decisionTaskId: 't1', kind: 'RECOMMEND' as const, proposalId: null,
    reasons: ['SERVES_GOAL'], options: [],
  };
  const goal = (over: Partial<DecisionBoard['goals'][number]> = {}) => ({
    id: 'g1', type: 'rest', priority: 'high', status: 'open', evidence: {}, scope: 'shared', ...over,
  });

  it('draws each goal in words, beside the recommendation it explains', async () => {
    const { findByTestId, findByText } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader(ok(board({
        recommendations: [rec],
        goals: [goal(), goal({ id: 'g2', type: 'budget', priority: 'low', scope: 'personal' })],
      })))} />,
    );
    expect(await findByText(/serves a goal you set/)).toBeTruthy();
    expect((await findByTestId('trip-goal-g1')).props.children).toBe('Rest · high priority');
    expect((await findByTestId('trip-goal-g2')).props.children).toBe('Budget · low priority · just you');
  });

  it('a trip with goals and nothing pending still shows its goals, without claiming anything is waiting', async () => {
    const { findByTestId, queryByText } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader(ok(board({ goals: [goal({ status: 'met' })] })))} />,
    );
    expect((await findByTestId('trip-goal-g1')).props.children).toBe('Rest · high priority · met');
    expect(queryByText(/What this trip is waiting on/)).toBeNull();
  });

  it('an EMPTY list the board carried is "No goals set yet" when the card is drawn', async () => {
    const { findByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader(ok(board({ recommendations: [rec], goals: [] })))} />,
    );
    expect(await findByTestId('trip-goals-none')).toBeTruthy();
  });

  it('a list the board did NOT carry is unreadable, never "no goals", even with nothing else on the card', async () => {
    const b = board();
    delete (b as Partial<DecisionBoard>).goals;
    const { findByTestId, findByText, queryByTestId } = await render(<TripDecisionsCard tripId={TRIP_ID} load={loader(ok(b))} />);
    expect(await findByTestId('trip-goals-unreadable')).toBeTruthy();
    expect(await findByText(/isn't the same as having none/)).toBeTruthy();
    expect(queryByTestId('trip-goals-none')).toBeNull();
  });

  it('a goal row that cannot be read is counted, not dropped', async () => {
    const { findByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader(ok(board({ goals: [goal(), { id: 'bad' } as never] })))} />,
    );
    expect(await findByTestId('trip-goal-g1')).toBeTruthy();
    expect(shownText(await findByTestId('trip-goals-partly-unreadable'))).toBe("1 goal couldn't be read.");
  });

  it('an unavailable board draws no goal state of its own: the card-level sentence covers it', async () => {
    const { findByTestId, queryByTestId } = await render(
      <TripDecisionsCard tripId={TRIP_ID} load={loader({ state: 'unavailable', detail: 'HTTP 503' })} />,
    );
    expect(await findByTestId('trip-decisions-unavailable')).toBeTruthy();
    expect(queryByTestId('trip-goals')).toBeNull();
    expect(queryByTestId('trip-goals-none')).toBeNull();
  });
});

describe('incomplete decision boards', () => {
  it('announces missing vote counts even with no recommendations, goals or risks', async () => {
    const load = loader(ok(board({tallyFailures:2, decisionTasks:[]})));
    const view = await render(<TripDecisionsCard tripId={TRIP_ID} load={load}/>);
    const failure = await view.findByText(/2 proposals.*vote counts could not be read/);
    expect(failure.props.accessibilityRole).toBe('alert');
    expect(view.queryByText('What this trip is waiting on')).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unavailable', {state:'unavailable', detail:'HTTP 503'} as DecisionRead],
    ['partial', ok(board({tallyFailures:1}))],
    ['missing goals', ok(board({goals:undefined}))],
  ] as const)('rechecks a board (%s) on request and removes the warning when complete', async (_, first) => {
    const load = loader(ok(board())).mockResolvedValueOnce(first);
    const view = await render(<TripDecisionsCard tripId={TRIP_ID} load={load}/>);
    const retry = await view.findByRole('button', {name:'Retry trip decisions'});
    expect(load).toHaveBeenCalledTimes(1);
    await fireEvent.press(retry);
    await waitFor(() => expect(view.queryByRole('button', {name:'Retry trip decisions'})).toBeNull());
    expect(view.queryByTestId('trip-decisions-loading')).toBeNull();
    expect(view.queryByRole('alert')).toBeNull();
    expect(load.mock.calls).toHaveLength(2);
    expect(load).toHaveBeenLastCalledWith(TRIP_ID);
  });
});
